#!/usr/bin/env node
/**
 * 本地开发用 MySQL 8 实例的保障脚本。
 *
 *   node scripts/dev-mysql.mjs
 *
 * 做三件事（全部幂等）：
 *   1. 若 127.0.0.1:3307 已在监听则直接返回；
 *   2. 否则用 MySQL 安装目录里的 mysqld.exe 在项目内 .runtime/mysql/data 启动一个独立实例
 *      （首次运行会 --initialize-insecure 建数据目录，不触碰系统里的 MySQL80 服务）；
 *   3. 用 root 免密连接创建 hesio / hesio_test 两个库与 hesio 账号（hesio_dev）。
 *
 * 可用环境变量覆盖：HESIO_MYSQL_HOME（MySQL 安装目录）、HESIO_MYSQL_PORT（默认 3307）。
 */
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, openSync } from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const IS_WIN = process.platform === 'win32';
const MYSQL_HOME = process.env.HESIO_MYSQL_HOME || 'C:\\Program Files\\MySQL\\MySQL Server 8.0';
const PORT = Number(process.env.HESIO_MYSQL_PORT || 3307);
const BIN = path.join(MYSQL_HOME, 'bin');
const MYSQLD = path.join(BIN, IS_WIN ? 'mysqld.exe' : 'mysqld');
const MYSQL = path.join(BIN, IS_WIN ? 'mysql.exe' : 'mysql');
const RUNTIME = path.join(ROOT, '.runtime', 'mysql');
const DATA_DIR = path.join(RUNTIME, 'data');

function portOpen(port, host = '127.0.0.1', timeout = 400) {
  return new Promise((resolve) => {
    const socket = net.connect({ port, host });
    const done = (ok) => {
      socket.destroy();
      resolve(ok);
    };
    socket.setTimeout(timeout, () => done(false));
    socket.once('connect', () => done(true));
    socket.once('error', () => done(false));
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  if (await portOpen(PORT)) {
    console.log(`[mysql] 已在 127.0.0.1:${PORT} 运行`);
    return;
  }
  if (!existsSync(MYSQLD)) {
    console.error(`[mysql] 找不到 ${MYSQLD}。请安装 MySQL 8，或用 HESIO_MYSQL_HOME 指定安装目录；也可以在 server/src/main/resources/application.yml 里把数据库指向已有实例。`);
    process.exit(1);
  }
  mkdirSync(RUNTIME, { recursive: true });
  if (!existsSync(path.join(DATA_DIR, 'mysql'))) {
    console.log(`[mysql] 首次初始化数据目录 ${DATA_DIR} …`);
    mkdirSync(DATA_DIR, { recursive: true });
    const r = spawnSync(MYSQLD, ['--no-defaults', '--initialize-insecure', `--basedir=${MYSQL_HOME}`, `--datadir=${DATA_DIR}`], {
      stdio: 'inherit',
      windowsHide: true,
    });
    if (r.status !== 0) {
      console.error('[mysql] 初始化失败，退出码 ' + r.status);
      process.exit(1);
    }
  }
  const log = openSync(path.join(RUNTIME, 'mysqld.log'), 'a');
  const child = spawn(MYSQLD, [
    '--no-defaults',
    `--basedir=${MYSQL_HOME}`,
    `--datadir=${DATA_DIR}`,
    `--port=${PORT}`,
    '--bind-address=127.0.0.1',
    '--mysqlx-port=33070',
    '--character-set-server=utf8mb4',
    '--collation-server=utf8mb4_0900_ai_ci',
    '--log-bin-trust-function-creators=1',
    '--console',
  ], { detached: true, stdio: ['ignore', log, log], windowsHide: true });
  child.unref();
  console.log(`[mysql] 正在启动 mysqld（pid ${child.pid}，端口 ${PORT}）…`);
  for (let i = 0; i < 60; i++) {
    await sleep(500);
    if (await portOpen(PORT)) break;
  }
  if (!(await portOpen(PORT))) {
    console.error(`[mysql] 启动超时，日志见 ${path.join(RUNTIME, 'mysqld.log')}`);
    process.exit(1);
  }
  const sql = [
    'CREATE DATABASE IF NOT EXISTS hesio CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci;',
    'CREATE DATABASE IF NOT EXISTS hesio_test CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci;',
    "CREATE USER IF NOT EXISTS 'hesio'@'%' IDENTIFIED BY 'hesio_dev';",
    "GRANT ALL PRIVILEGES ON hesio.* TO 'hesio'@'%';",
    "GRANT ALL PRIVILEGES ON hesio_test.* TO 'hesio'@'%';",
    'FLUSH PRIVILEGES;',
  ].join(' ');
  const boot = spawnSync(MYSQL, ['-h', '127.0.0.1', '-P', String(PORT), '-u', 'root', '--default-character-set=utf8mb4', '-e', sql], {
    encoding: 'utf8',
    windowsHide: true,
  });
  if (boot.status !== 0) {
    console.error('[mysql] 初始化库/账号失败：' + (boot.stderr || '').trim());
    process.exit(1);
  }
  console.log('[mysql] 就绪：库 hesio / hesio_test，账号 hesio');
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
