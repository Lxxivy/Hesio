import { createHash, createHmac, randomBytes } from 'node:crypto';
import type { CookieSerializeOptions } from '@fastify/cookie';
import type { DB } from '../../db/database.js';
import type { AppConfig } from '../../config.js';
import type { UserPublic } from '../../types.js';
import { newId, nowIso } from '../../lib/ids.js';
import { toUserPublic, type UserRow } from '../../lib/serialize.js';

export const SESSION_COOKIE = 'hesio_session';

export interface SessionUser {
  sessionId: string;
  expiresAt: string;
  user: UserPublic;
}

interface SessionUserRow extends UserRow {
  session_id: string;
  expires_at: string;
}

/**
 * Session rows only ever store a keyed hash of the opaque cookie token.
 * A configured secret turns the digest into HMAC-SHA256; without one the
 * development fallback is plain SHA-256 over a 256-bit random token.
 */
export function hashToken(token: string, secret?: string | null): string {
  if (secret) return createHmac('sha256', secret).update(token).digest('hex');
  return createHash('sha256').update(token).digest('hex');
}

/** Create a server-side session and return the opaque cookie token. */
export function createSession(
  db: DB,
  userId: string,
  meta: { ttlDays: number; ip?: string | null; userAgent?: string | null },
  secret?: string | null,
): { token: string; sessionId: string; expiresAt: string } {
  const token = randomBytes(32).toString('base64url');
  const sessionId = newId('sess');
  const createdAt = new Date();
  const expiresAt = new Date(
    createdAt.getTime() + meta.ttlDays * 24 * 60 * 60 * 1000,
  ).toISOString();

  // Opportunistic cleanup so expired sessions do not accumulate.
  db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(createdAt.toISOString());

  db.prepare(
    `INSERT INTO sessions
       (id, user_id, token_hash, created_at, expires_at, last_seen_at, ip, user_agent)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    sessionId,
    userId,
    hashToken(token, secret),
    createdAt.toISOString(),
    expiresAt,
    createdAt.toISOString(),
    meta.ip ?? null,
    meta.userAgent ?? null,
  );

  return { token, sessionId, expiresAt };
}

/** Resolve a cookie token to its user; expired sessions are removed. */
export function getSessionUser(
  db: DB,
  token: string | undefined | null,
  secret?: string | null,
): SessionUser | null {
  if (!token) return null;

  const row = db
    .prepare(
      `SELECT s.id AS session_id, s.expires_at, u.*
         FROM sessions s
         JOIN users u ON u.id = s.user_id
        WHERE s.token_hash = ?`,
    )
    .get(hashToken(token, secret)) as SessionUserRow | undefined;

  if (!row) return null;

  if (Date.parse(row.expires_at) <= Date.now()) {
    db.prepare('DELETE FROM sessions WHERE id = ?').run(row.session_id);
    return null;
  }

  return {
    sessionId: row.session_id,
    expiresAt: row.expires_at,
    user: toUserPublic(row),
  };
}

export function deleteSessionByToken(
  db: DB,
  token: string | undefined | null,
  secret?: string | null,
): void {
  if (!token) return;
  db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(hashToken(token, secret));
}

export function sessionCookieOptions(config: AppConfig): CookieSerializeOptions {
  return {
    path: '/',
    httpOnly: true,
    sameSite: 'lax',
    secure: config.cookieSecure,
    maxAge: config.sessionTtlDays * 24 * 60 * 60,
  };
}
