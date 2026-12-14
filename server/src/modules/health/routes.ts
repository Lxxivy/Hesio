import type { FastifyPluginAsync } from 'fastify';
import type { HealthResponse } from '../../types.js';

export const healthRoutes: FastifyPluginAsync = async (app) => {
  app.get('/health', async (): Promise<HealthResponse> => {
    return { ok: true, version: app.config.version };
  });
};
