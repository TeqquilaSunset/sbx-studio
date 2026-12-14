// Сборка TypeScript в out/: main и preload (CJS, preload работает в песочнице),
// страница состояния ядра (IIFE) и статика локальных страниц.
import { build } from 'esbuild';
import { cpSync, mkdirSync, rmSync } from 'node:fs';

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
