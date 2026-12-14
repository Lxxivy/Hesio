import { readFileSync } from 'node:fs';
import path from 'node:path';

export interface AppConfig {
  host: string;
  port: number;
  databasePath: string;
  /** Optional HMAC key for cookie-session token hashes (production). */
  sessionSecret: string | null;
  sessionTtlDays: number;
  cookieSecure: boolean;
  trustProxy: boolean;
  version: string;
}

function packageVersion(): string {
  try {
    const pkg = JSON.parse(
      readFileSync(new URL('../package.json', import.meta.url), 'utf8'),
    ) as { version?: string };
    return pkg.version ?? '0.0.0';
  } catch {
    return '0.0.0';
  }
}

function envInt(name: string, fallback: number): number {
  const raw = process.env[name];
  if (!raw) return fallback;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

export function loadConfig(overrides: Partial<AppConfig> = {}): AppConfig {
  return {
    host: process.env.HOST ?? '127.0.0.1',
    port: envInt('PORT', 3001),
    databasePath:
      process.env.DATABASE_PATH ??
      process.env.DB_PATH ??
      path.resolve(process.cwd(), 'data', 'hesio.db'),
    sessionSecret: process.env.SESSION_SECRET || null,
    sessionTtlDays: envInt('SESSION_TTL_DAYS', 7),
    cookieSecure: process.env.COOKIE_SECURE === 'true',
    trustProxy: process.env.TRUST_PROXY === 'true',
    version: packageVersion(),
    ...overrides,
  };
}
