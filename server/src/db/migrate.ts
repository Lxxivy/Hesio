import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { loadConfig } from '../config.js';
import { closeDatabase, openDatabase } from './database.js';
import type { DB } from './database.js';

const defaultMigrationsDir = join(dirname(fileURLToPath(import.meta.url)), 'migrations');

export interface MigrationResult {
  applied: string[];
  skipped: string[];
}

/**
 * Apply all pending .sql migrations in lexical order, once each, inside a
 * transaction. Versions are tracked in schema_migrations.
 */
export function runMigrations(
  db: DB,
  migrationsDir: string = defaultMigrationsDir,
): MigrationResult {
  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version    TEXT PRIMARY KEY,
      applied_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
    );
  `);

  const alreadyApplied = new Set(
    (db.prepare('SELECT version FROM schema_migrations').all() as Array<{ version: string }>).map(
      (row) => row.version,
    ),
  );

  const files = readdirSync(migrationsDir)
    .filter((file) => file.endsWith('.sql'))
    .sort();

  const applied: string[] = [];
  const skipped: string[] = [];

  const record = db.prepare('INSERT INTO schema_migrations (version) VALUES (?)');

  for (const file of files) {
    if (alreadyApplied.has(file)) {
      skipped.push(file);
      continue;
    }

    const sql = readFileSync(join(migrationsDir, file), 'utf8');
    const migrate = db.transaction(() => {
      db.exec(sql);
      record.run(file);
    });
    migrate();
    applied.push(file);
  }

  return { applied, skipped };
}

function isMainModule(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  return pathToFileURL(resolve(entry)).href === import.meta.url;
}

if (isMainModule()) {
  const config = loadConfig();
  const db = openDatabase(config.databasePath);
  try {
    const result = runMigrations(db);
    if (result.applied.length === 0) {
      console.log(`database up to date (${config.databasePath})`);
    } else {
      console.log(`applied migrations on ${config.databasePath}:`);
      for (const file of result.applied) console.log(`  - ${file}`);
    }
  } finally {
    closeDatabase(db);
  }
}
