import { mkdirSync } from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';

export type DB = Database.Database;

/**
 * Open a SQLite database with the project-wide pragmas:
 * - WAL for concurrent readers (ignored for :memory:)
 * - foreign_keys ON so referential integrity is always enforced
 */
export function openDatabase(databasePath: string): DB {
  if (databasePath !== ':memory:') {
    mkdirSync(path.dirname(databasePath), { recursive: true });
  }

  const db = new Database(databasePath);
  if (databasePath !== ':memory:') {
    db.pragma('journal_mode = WAL');
  }
  db.pragma('foreign_keys = ON');
  db.pragma('busy_timeout = 5000');
  return db;
}

export function closeDatabase(db: DB): void {
  if (db.open) db.close();
}
