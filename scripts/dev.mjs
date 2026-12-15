#!/usr/bin/env node
/**
 * 本地开发 runner：
 *   0. 确保本地 MySQL 8（127.0.0.1:3307）在运行 —— scripts/dev-mysql.mjs；
 *   1. 启动 Spring Boot 服务端（Gradle bootRun，:3001）；
 *   2. 启动 Vite 前端（:5175，/api 代理到 3001）。
 * 转发两边的日志，Ctrl+C 或任一方退出时一起收尾。
 *
 * 用法：pnpm run dev
 */
import { spawn, spawnSync } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const IS_WINDOWS = process.platform === 'win32';
const PNPM = IS_WINDOWS ? 'pnpm.cmd' : 'pnpm';

const children = [];
let shuttingDown = false;
let exitCode = 0;

function killTree(child) {
  if (!child || child.exitCode !== null) return;
  if (IS_WINDOWS) {
    spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], {
      stdio: 'ignore',
      windowsHide: true,
    });
  } else {
    child.kill('SIGTERM');
  }
}

function shutdown(code) {
  if (shuttingDown) return;
  shuttingDown = true;
  exitCode = code;
  for (const { child } of children) killTree(child);
  setTimeout(() => process.exit(exitCode), 300);
}

function track(name, child) {
  children.push({ name, child });
  child.on('error', (error) => {
    console.error(`[dev] ${name} 启动失败: ${error.message}`);
    shutdown(1);
  });
  child.on('exit', (code, signal) => {
    if (shuttingDown) return;
    console.error(`[dev] ${name} 已退出（code=${code ?? 'null'}, signal=${signal ?? 'null'}）`);
    shutdown(code ?? 1);
  });
}

process.on('SIGINT', () => shutdown(0));
process.on('SIGTERM', () => shutdown(0));
process.on('uncaughtException', (error) => {
  console.error('[dev]', error);
  shutdown(1);
});

// 0) 本地 MySQL（已启动则秒过）
const mysql = spawnSync(process.execPath, [resolve(ROOT, 'scripts', 'dev-mysql.mjs')], {
  cwd: ROOT,
  stdio: 'inherit',
  windowsHide: true,
});
if (mysql.status !== 0) {
  console.error('[dev] MySQL 未能就绪，已中止。见上方 [mysql] 提示。');
  process.exit(1);
}

// 1) Spring Boot：gradlew bootRun
const server = IS_WINDOWS
  ? spawn(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', 'gradlew.bat bootRun --console=plain'], {
      cwd: resolve(ROOT, 'server'),
      env: { ...process.env, PORT: process.env.PORT || '3001' },
      stdio: 'inherit',
      windowsHide: false,
    })
  : spawn('./gradlew', ['bootRun', '--console=plain'], {
      cwd: resolve(ROOT, 'server'),
      env: { ...process.env, PORT: process.env.PORT || '3001' },
      stdio: 'inherit',
    });
track('server(Spring Boot)', server);

// 2) Vite
const web = spawn(PNPM, ['--dir', 'web', 'run', 'dev'], {
  cwd: ROOT,
  env: process.env,
  stdio: 'inherit',
  windowsHide: false,
  shell: IS_WINDOWS,
});
track('web(Vite)', web);

console.log('[dev] API  http://127.0.0.1:3001/api');
console.log('[dev] Web  http://127.0.0.1:5175');
console.log('[dev] 首次运行请先执行 pnpm run setup（安装前端依赖）；Ctrl+C 退出');
