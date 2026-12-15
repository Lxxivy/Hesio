// E2E 直连 MySQL 的小工具（仅用于审计触发器负例与落库断言；其余检查全部走 HTTP）。
// 依赖本机 MySQL 8 的 mysql.exe 客户端：路径可用 HESIO_MYSQL_HOME 覆盖。
import { spawnSync } from 'node:child_process';
import path from 'node:path';

const IS_WIN = process.platform === 'win32';
const MYSQL_HOME = process.env.HESIO_MYSQL_HOME || 'C:\\Program Files\\MySQL\\MySQL Server 8.0';
const MYSQL = path.join(MYSQL_HOME, 'bin', IS_WIN ? 'mysql.exe' : 'mysql');
export const MYSQL_PORT = Number(process.env.HESIO_MYSQL_PORT || 3307);
export const E2E_DB = process.env.HESIO_E2E_DB || 'hesio_test';

export function sqlLit(value) {
  if (value === null || value === undefined) return 'NULL';
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : 'NULL';
  if (typeof value === 'boolean') return value ? '1' : '0';
  return `'${String(value).replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/\n/g, '\\n').replace(/\r/g, '\\r')}'`;
}

function bind(sql, params) {
  let i = 0;
  return sql.replace(/\?/g, () => sqlLit(params[i++]));
}

function run(sql, { db = '', skipColumnNames = true } = {}) {
  const args = ['-h', '127.0.0.1', '-P', String(MYSQL_PORT), '-u', 'root', '--default-character-set=utf8mb4', '--batch', '--raw'];
  if (skipColumnNames) args.push('--skip-column-names');
  if (db) args.push('-D', db);
  args.push('-e', sql);
  const r = spawnSync(MYSQL, args, { encoding: 'utf8', windowsHide: true, maxBuffer: 64 * 1024 * 1024 });
  return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '', error: r.error };
}

/** 执行任意 SQL（可含多条语句）；返回 { ok, output, error }。 */
export function mysqlExec(sql, opts = {}) {
  const r = run(sql, { db: opts.db ?? E2E_DB, skipColumnNames: true });
  const ok = r.status === 0;
  return { ok, output: (r.stdout || '').trim(), error: ok ? '' : (r.stderr || r.error?.message || 'mysql failed').trim() };
}

/** 查询并返回对象数组（列名 → 字符串值；NULL → null）。 */
export function mysqlQuery(sql, params = [], opts = {}) {
  const r = run(bind(sql, params), { db: opts.db ?? E2E_DB, skipColumnNames: false });
  if (r.status !== 0) throw new Error((r.stderr || r.error?.message || 'mysql query failed').trim());
  const lines = (r.stdout || '').replace(/\r\n/g, '\n').split('\n');
  if (!lines.length || !lines[0]) return [];
  const header = lines[0].split('\t');
  const rows = [];
  for (const line of lines.slice(1)) {
    if (line === '') continue;
    const cells = line.split('\t');
    const row = {};
    header.forEach((h, i) => {
      const v = cells[i];
      row[h] = v === undefined || v === 'NULL' ? null : v;
    });
    rows.push(row);
  }
  return rows;
}

/** 重建一次性 E2E 库：DROP + CREATE，保证每次运行从空库启动（服务端启动时自动建表 + seed）。 */
export function resetE2eDatabase() {
  const r = run(`DROP DATABASE IF EXISTS \`${E2E_DB}\`; CREATE DATABASE \`${E2E_DB}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci;`, { db: '', skipColumnNames: true });
  if (r.status !== 0) throw new Error((r.stderr || r.error?.message || 'reset database failed').trim());
}
