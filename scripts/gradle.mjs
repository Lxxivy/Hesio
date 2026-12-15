#!/usr/bin/env node
/**
 * 跨平台调用 server/ 下的 Gradle Wrapper：node scripts/gradle.mjs <tasks...>
 * 例：node scripts/gradle.mjs bootRun --console=plain
 */
import { spawnSync } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SERVER_DIR = resolve(ROOT, 'server');
const args = process.argv.slice(2);
const isWin = process.platform === 'win32';

const result = isWin
  ? spawnSync(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', `gradlew.bat ${args.join(' ')}`], {
      cwd: SERVER_DIR,
      stdio: 'inherit',
      windowsHide: true,
    })
  : spawnSync('./gradlew', args, { cwd: SERVER_DIR, stdio: 'inherit' });

process.exit(result.status ?? 1);
