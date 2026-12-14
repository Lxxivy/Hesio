import { cpSync, existsSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const source = join(root, 'src', 'db', 'migrations');
const target = join(root, 'dist', 'db', 'migrations');

if (!existsSync(source)) {
  throw new Error(`migration directory not found: ${source}`);
}

mkdirSync(target, { recursive: true });
cpSync(source, target, { recursive: true });
console.log(`copied migrations -> ${target}`);
