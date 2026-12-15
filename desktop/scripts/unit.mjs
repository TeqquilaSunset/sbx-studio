// Модульные тесты логики ядра оболочки (desktop/src/core.ts) без Electron.
// Сборка core.ts в отдельный CJS-файл esbuild'ом, запуск через node:test.
// Запуск: pnpm test
import { build } from 'esbuild';
import { mkdtempSync, rmSync } from 'node:fs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as os from 'node:os';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';

const outDir = mkdtempSync(path.join(os.tmpdir(), 'sbx-core-test-'));
const bundlePath = path.join(outDir, 'core.cjs');

await build({
  entryPoints: ['src/core.ts'],
  outfile: bundlePath,
  bundle: true,
  platform: 'node',
  format: 'cjs',
  external: ['electron'],
  logLevel: 'silent',
});

const core = await import(pathToFileURL(bundlePath).href);

test('splitCommandLine разбирает команду с кавычками', () => {
  assert.deepEqual(core.splitCommandLine('python -I "C:/Program Files/x.py" serve'), [
    'python',
    '-I',
    'C:/Program Files/x.py',
    'serve',
  ]);
  assert.deepEqual(core.splitCommandLine(''), []);
});

test('parseReadyLine принимает только валидную строку готовности', () => {
  const line = JSON.stringify({
    event: 'ready',
    version: '0.1.0',
    pid: 1,
    port: 52341,
    ticket: 't'.repeat(43),
    ticketTtlSec: 60,
    demo: false,
  });
  const ready = core.parseReadyLine(line);
  assert.equal(ready.port, 52341);
  assert.equal(ready.ticket, 't'.repeat(43));
  assert.equal(core.parseReadyLine('{"event":"other"}'), null);
  assert.equal(core.parseReadyLine('not json at all'), null);
  assert.equal(core.parseReadyLine('{"event":"ready","port":"x","ticket":"t"}'), null);
});

test('resolveCoreCommand: в собранном приложении переменная окружения игнорируется', () => {
  // До правки: SBX_STUDIO_CORE_CMD читался и в собранном приложении.
  const resolved = core.resolveCoreCommand({
    envCommand: 'python fake_core.py serve --port 1234',
    isPackaged: true,
    resourcesCoreExe: 'C:/app/resources/core/sbx-studio-core.exe',
  });
  assert.equal(resolved.command, 'C:/app/resources/core/sbx-studio-core.exe');
  assert.equal(resolved.includeServeArgs, true);
});

test('resolveCoreCommand: serve в команде разработки — свои serve-аргументы не добавляются', () => {
  // До правки: аргументы пользователя после serve молча отбрасывались.
  const resolved = core.resolveCoreCommand({
    envCommand: 'python fake_core.py serve --port 1234',
    isPackaged: false,
    devCommand: 'uv',
    devArgs: ['run', 'sbx-studio'],
    devCwd: 'core',
  });
  assert.equal(resolved.command, 'python');
  assert.deepEqual(resolved.args, ['fake_core.py', 'serve', '--port', '1234']);
  assert.equal(resolved.includeServeArgs, false);
});

test('resolveCoreCommand: команда без serve получает serve-аргументы оболочки', () => {
  const resolved = core.resolveCoreCommand({
    envCommand: 'python fake_core.py',
    isPackaged: false,
  });
  assert.deepEqual(resolved.args, ['fake_core.py']);
  assert.equal(resolved.includeServeArgs, true);
});

test('resolveCoreCommand: без переменной — uv и каталог core/', () => {
  const resolved = core.resolveCoreCommand({
    isPackaged: false,
    devCommand: 'uv',
    devArgs: ['run', 'sbx-studio'],
    devCwd: 'core',
  });
  assert.equal(resolved.command, 'uv');
  assert.deepEqual(resolved.args, ['run', 'sbx-studio']);
  assert.equal(resolved.cwd, 'core');
  assert.equal(resolved.includeServeArgs, true);
});

test('stripUrlFragment отрезает фрагмент с билетом', () => {
  // До правки: заблокированный переход логировал полный URL с #t=<билет>.
  assert.equal(core.stripUrlFragment('http://127.0.0.1:5055/#t=' + 't'.repeat(43)), 'http://127.0.0.1:5055/');
  assert.equal(core.stripUrlFragment('http://127.0.0.1:5055/'), 'http://127.0.0.1:5055/');
  assert.equal(core.stripUrlFragment('file:///C:/app/restarting.html#blocked'), 'file:///C:/app/restarting.html');
});

test('startCore сообщает об ошибке запуска, а не роняет процесс', async () => {
  // До правки: событие 'error' на child без обработчика завершало main.
  const handle = core.startCore({
    command: 'sbx-no-such-core-executable-review-test',
    args: [],
    bootstrapToken: 'token',
    parentPid: process.pid,
  });
  const error = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('spawn error was not reported')), 5000);
    handle.onError((err) => {
      clearTimeout(timer);
      resolve(err);
    });
  });
  assert.match(error.message, /sbx-no-such-core-executable/);
});

test('forceKillTree на завершившемся ядре возвращает true без ошибок', async () => {
  const handle = core.startCore({
    command: process.execPath,
    args: ['-e', 'process.exit(0)'],
    bootstrapToken: 'token',
    parentPid: process.pid,
  });
  await new Promise((resolve) => handle.onExit(resolve));
  assert.equal(await handle.forceKillTree(), true);
});

test('isProcessAlive различает живой и мёртвый pid', async () => {
  assert.equal(await core.isProcessAlive(process.pid), true);
  assert.equal(await core.isProcessAlive(999_999_999), false);
});

process.on('exit', () => {
  rmSync(outDir, { recursive: true, force: true });
});
