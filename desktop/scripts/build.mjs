// Сборка TypeScript в out/: main и preload (CJS, preload работает в песочнице),
// скрипт страницы-заглушки (IIFE) и статика страницы.
import { build } from 'esbuild';
import { cpSync, mkdirSync, rmSync } from 'node:fs';

rmSync('out', { recursive: true, force: true });
mkdirSync('out', { recursive: true });
cpSync('src/index.html', 'out/index.html');
cpSync('src/stub.css', 'out/stub.css');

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
    entryPoints: ['src/stub.ts'],
    outfile: 'out/stub.js',
    platform: 'browser',
    format: 'iife',
    bundle: true,
    sourcemap: true,
    logLevel: 'info',
  }),
]);
