import Fastify, { type FastifyInstance } from 'fastify';
import cookie from '@fastify/cookie';
import { loadConfig, type AppConfig } from './config.js';
import { openDatabase, type DB } from './db/database.js';
import { runMigrations } from './db/migrate.js';
import { AppError, errorBody } from './lib/errors.js';
import { registerAuth } from './plugins/auth.js';
import { agentRoutes } from './modules/agents/routes.js';
import { auditRoutes } from './modules/audit/routes.js';
import { authRoutes } from './modules/auth/routes.js';
import { changeRoutes } from './modules/changes/routes.js';
import { contributionRoutes } from './modules/contributions/routes.js';
import { discussionRoutes } from './modules/discussions/routes.js';
import { healthRoutes } from './modules/health/routes.js';
import { itemRoutes } from './modules/items/routes.js';
import { notificationRoutes } from './modules/notifications/routes.js';
import { projectRoutes } from './modules/projects/routes.js';
import { searchRoutes } from './modules/search/routes.js';

export interface BuildAppOptions {
  /** Override the database file (tests use a temp directory). */
  databasePath?: string;
  /** Reuse an already-open database connection (the app will not close it). */
  db?: DB;
  logger?: boolean;
  config?: Partial<AppConfig>;
  /** Set false to skip automatic migrations (the migrate CLI/startup already ran). */
  migrate?: boolean;
}

export async function buildApp(options: BuildAppOptions = {}): Promise<FastifyInstance> {
  const config = loadConfig({
    ...(options.databasePath ? { databasePath: options.databasePath } : {}),
    ...options.config,
  });

  const ownsDb = !options.db;
  const db = options.db ?? openDatabase(config.databasePath);
  if (options.migrate !== false) {
    runMigrations(db);
  }

  const app = Fastify({
    logger: options.logger ?? false,
    trustProxy: config.trustProxy,
    bodyLimit: 2 * 1024 * 1024,
  });

  app.decorate('config', config);
  await app.register(cookie);
  registerAuth(app, db);

  app.setErrorHandler((error, request, reply) => {
    if (error instanceof AppError) {
      return reply
        .code(error.statusCode)
        .send(errorBody(error.code, error.message, error.details));
    }

    const err = error as { statusCode?: number; message?: string; validation?: unknown };
    const statusCode =
      typeof err.statusCode === 'number' && err.statusCode >= 400
        ? err.statusCode
        : 500;

    if (statusCode >= 500) {
      request.log.error(error);
    }

    let code = 'internal_error';
    if (statusCode === 400) code = 'validation_error';
    else if (statusCode === 401) code = 'unauthorized';
    else if (statusCode === 403) code = 'forbidden';
    else if (statusCode === 404) code = 'not_found';
    else if (statusCode === 409) code = 'conflict';
    else if (statusCode === 413) code = 'payload_too_large';
    else if (statusCode === 429) code = 'rate_limited';

    const message =
      statusCode >= 500 ? '服务器内部错误' : err.message || '请求失败';

    return reply.code(statusCode).send(errorBody(code, message));
  });

  app.setNotFoundHandler((_request, reply) => {
    return reply.code(404).send(errorBody('not_found', '接口不存在'));
  });

  await app.register(healthRoutes, { prefix: '/api' });
  await app.register(authRoutes, { prefix: '/api' });
  await app.register(projectRoutes, { prefix: '/api' });
  await app.register(itemRoutes, { prefix: '/api' });
  await app.register(discussionRoutes, { prefix: '/api' });
  await app.register(changeRoutes, { prefix: '/api' });
  await app.register(contributionRoutes, { prefix: '/api' });
  await app.register(notificationRoutes, { prefix: '/api' });
  await app.register(searchRoutes, { prefix: '/api' });
  await app.register(auditRoutes, { prefix: '/api' });
  await app.register(agentRoutes, { prefix: '/api' });

  if (ownsDb) {
    app.addHook('onClose', async () => {
      if (db.open) db.close();
    });
  }

  return app;
}
