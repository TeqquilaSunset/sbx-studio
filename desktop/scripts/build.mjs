// Сборка TypeScript в out/: main и preload (CJS, preload работает в песочнице),
// страница состояния ядра (IIFE) и статика локальных страниц.
import { build } from 'esbuild';
import { cpSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import * as path from 'node:path';

const frozenCore = path.resolve('..', 'dist', 'core', 'sbx-studio-core', 'sbx-studio-core.exe');
if (!existsSync(frozenCore)) {
  console.error(`замороженное ядро не найдено: ${frozenCore}`);
  console.error(
    'соберите ресурсы из корня репозитория: uv run --no-project --python 3.12 python tools/ci_local.py build',
  );
  process.exit(1);
}

rmSync('out', { recursive: true, force: true });
mkdirSync('out', { recursive: true });
cpSync('src/restarting.html', 'out/restarting.html');
cpSync('src/pages.css', 'out/pages.css');

const shared = {
  bundle: true,
  sourcemap: true,
  logLevel: 'info',
  target: 'node24',
  external: ['electron'],
};

await Promise.all([
  build({
    ...shared,
    entryPoints: ['src/main.ts'],
    outfile: 'out/main.js',
    platform: 'node',
    format: 'cjs',
  }),
  build({
    ...shared,
    entryPoints: ['src/preload.ts'],
    outfile: 'out/preload.js',
    platform: 'node',
    format: 'cjs',
  }),
  build({
    entryPoints: ['src/restarting.ts'],
    outfile: 'out/restarting.js',
    platform: 'browser',
    format: 'iife',
    bundle: true,
    sourcemap: true,
    logLevel: 'info',
  }),
]);
