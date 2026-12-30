#!/usr/bin/env node
// Build the recipient-facing offline Docker bundle from already-built images.
// Usage: node scripts/package-docker.mjs [--reuse-images]
import { createReadStream, createWriteStream } from 'node:fs';
import { copyFile, cp, mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { pipeline } from 'node:stream/promises';
import { createGzip } from 'node:zlib';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const VERSION = '1.0.0';
const IMAGES = ['mysql:8.0.43', 'hesio-server:1.0.0', 'hesio-web:1.0.0'];
const root = fileURLToPath(new URL('..', import.meta.url));
const releaseRoot = path.join(root, 'release');
const bundleName = `hesio-docker-${VERSION}`;
const stageDir = path.join(releaseRoot, bundleName);
const templateDir = path.join(root, 'docker', 'release');
const imageArchiveName = `hesio-images-${VERSION}.tar.gz`;
const imageArchive = path.join(stageDir, 'images', imageArchiveName);
const imageHashFile = `${imageArchive}.sha256`;
const zipPath = path.join(releaseRoot, `${bundleName}.zip`);
const zipHashFile = `${zipPath}.sha256`;
const tempTar = path.join(releaseRoot, `.hesio-images-${VERSION}.tar`);
const tempGzip = path.join(releaseRoot, `.hesio-images-${VERSION}.tar.gz`);
const reuseImages = process.argv.includes('--reuse-images');

function run(command, args, options = {}) {
  const result = spawnSync(command, args, { stdio: 'inherit', ...options });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${command} ${args[0]} exited with status ${result.status}`);
  return result;
}

async function exists(file) {
  try {
    await stat(file);
    return true;
  } catch (error) {
    if (error.code === 'ENOENT') return false;
    throw error;
  }
}

async function sha256(file) {
  const hash = createHash('sha256');
  await pipeline(createReadStream(file), hash);
  return hash.digest('hex');
}

function mib(bytes) {
  return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`;
}

await mkdir(releaseRoot, { recursive: true });

try {
  const inspection = spawnSync('docker', ['image', 'inspect', '--format', '{{.Os}}/{{.Architecture}}', ...IMAGES], { encoding: 'utf8' });
  if (inspection.status !== 0) {
    throw new Error(`Required images are missing. Build them first with "pnpm run build && docker compose build".\n${inspection.stderr || ''}`.trim());
  }
  const platforms = inspection.stdout.trim().split(/\r?\n/);
  if (platforms.length !== IMAGES.length || platforms.some((platform) => platform !== 'linux/amd64')) {
    throw new Error(`This release expects three linux/amd64 images, got: ${platforms.join(', ')}`);
  }
  console.log(`[package] Verified images: ${IMAGES.join(', ')} (linux/amd64)`);

  await rm(tempTar, { force: true });
  await rm(tempGzip, { force: true });
  if (reuseImages) {
    if (!(await exists(imageArchive))) throw new Error(`--reuse-images needs existing ${imageArchive}; package once without it first.`);
    console.log('[package] Reusing the previously exported image archive...');
    await copyFile(imageArchive, tempGzip);
  } else {
    console.log('[package] Exporting images with docker save (this takes a little while)...');
    run('docker', ['save', '--output', tempTar, ...IMAGES]);
    console.log('[package] Compressing image archive...');
    await pipeline(createReadStream(tempTar), createGzip(), createWriteStream(tempGzip));
  }

  await rm(stageDir, { recursive: true, force: true });
  await cp(templateDir, stageDir, { recursive: true });
  await mkdir(path.join(stageDir, 'images'), { recursive: true });
  await rename(tempGzip, imageArchive);
  await cp(path.join(root, '.env.example'), path.join(stageDir, '.env.example'));

  // Keep LF for POSIX shell scripts and CRLF for Windows batch files, regardless of git autocrlf.
  for (const [name, eol] of [['start.sh', '\n'], ['stop.sh', '\n'], ['start.bat', '\r\n'], ['stop.bat', '\r\n']]) {
    const file = path.join(stageDir, name);
    const text = (await readFile(file, 'utf8')).replace(/\r\n/g, '\n').replace(/\n/g, eol);
    await writeFile(file, text, 'utf8');
  }

  const imageHash = await sha256(imageArchive);
  await writeFile(imageHashFile, `${imageHash}  ${imageArchiveName}\n`, 'utf8');
  const imageStat = await stat(imageArchive);
  console.log(`[package] Image archive: ${mib(imageStat.size)} (${imageHash})`);

  await rm(zipPath, { force: true });
  await rm(zipHashFile, { force: true });
  console.log('[package] Creating distributable ZIP...');
  run('tar', ['-a', '-c', '-f', zipPath, '-C', releaseRoot, bundleName]);
  const zipHash = await sha256(zipPath);
  await writeFile(zipHashFile, `${zipHash}  ${bundleName}.zip\n`, 'utf8');
  const zipStat = await stat(zipPath);
  console.log(`[package] Ready: ${zipPath} (${mib(zipStat.size)})`);
  console.log(`[package] SHA-256: ${zipHash}`);
  console.log(`[package] Unpacked bundle: ${stageDir}`);
} finally {
  await rm(tempTar, { force: true });
  await rm(tempGzip, { force: true });
}
