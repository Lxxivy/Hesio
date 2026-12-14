import { randomUUID } from 'node:crypto';

/** Create a URL-safe, collision-resistant id with a domain prefix. */
export function newId(prefix: string): string {
  return `${prefix}_${randomUUID().replace(/-/g, '')}`;
}

export function nowIso(): string {
  return new Date().toISOString();
}
