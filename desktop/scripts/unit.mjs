// Модульные тесты логики оболочки без Electron: ядро оболочки
// (desktop/src/core.ts) и правило навигации (desktop/src/navigation.ts).
// Сборка в отдельные CJS-файлы esbuild'ом, запуск через node:test.
// Запуск: pnpm test
import { build } from 'esbuild';
import { mkdtempSync, rmSync } from 'node:fs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const outDir = mkdtempSync(path.join(os.tmpdir(), 'sbx-core-test-'));

await build({
  entryPoints: { core: 'src/core.ts', navigation: 'src/navigation.ts' },
  outdir: outDir,
  outExtension: { '.js': '.cjs' },
  bundle: true,
  platform: 'node',
  format: 'cjs',
  external: ['electron'],
  logLevel: 'silent',
});

const core = await import(pathToFileURL(path.join(outDir, 'core.cjs')).href);
const navigation = await import(pathToFileURL(path.join(outDir, 'navigation.cjs')).href);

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

test('isShellPageUrl: страницы каталога сборки разрешены, соседние и чужие file:// — нет', () => {
  // До правки: pathname адреса на Windows начинается с «/C:\», сравнение
  // строк с каталогом сборки было всегда ложно — страница останова
  // отклонялась перехватчиком как чужая.
  const shellDir = path.join(os.tmpdir(), 'sbx-shell-test', 'out');
  const page = pathToFileURL(path.join(shellDir, 'restarting.html')).href;
  assert.equal(navigation.isShellPageUrl(`${page}#stopped`, shellDir), true);
  assert.equal(navigation.isShellPageUrl(page, shellDir), true);
  assert.equal(
    navigation.isShellPageUrl(pathToFileURL(path.join(shellDir, 'pages.css')).href, shellDir),
    true,
  );
  // Соседний каталог с тем же началом имени и выход за каталог сборки
  const sibling = pathToFileURL(path.join(`${shellDir}-evil`, 'x.html')).href;
  const outside = pathToFileURL(path.join(shellDir, '..', 'outside.html')).href;
  assert.equal(navigation.isShellPageUrl(sibling, shellDir), false);
  assert.equal(navigation.isShellPageUrl(outside, shellDir), false);
  // Сетевой адрес общего доступа и адрес ядра
  assert.equal(navigation.isShellPageUrl('file://server/share/x.html', shellDir), false);
  assert.equal(navigation.isShellPageUrl('http://127.0.0.1:52341/', shellDir), false);
});

test('shellPageUrl: адрес страницы с фрагментом состояния и без', () => {
  const shellDir = path.join(os.tmpdir(), 'sbx-shell-test', 'out');
  const withFragment = new URL(navigation.shellPageUrl('restarting.html#stopped', shellDir));
  assert.equal(withFragment.protocol, 'file:');
  assert.equal(withFragment.hash, '#stopped');
  assert.equal(fileURLToPath(withFragment.href), path.join(shellDir, 'restarting.html'));
  assert.equal(new URL(navigation.shellPageUrl('restarting.html', shellDir)).hash, '');
  // Адрес собственной страницы проходит правило навигации
  assert.equal(navigation.isShellPageUrl(withFragment.href, shellDir), true);
});

test('isExternalUrl различает сетевые и локальные адреса', () => {
  assert.equal(navigation.isExternalUrl('https://example.invalid/'), true);
  assert.equal(navigation.isExternalUrl('http://127.0.0.1:52341/'), true);
  assert.equal(navigation.isExternalUrl('file:///C:/app/out/restarting.html'), false);
  assert.equal(navigation.isExternalUrl('about:blank'), false);
});

process.on('exit', () => {
  rmSync(outDir, { recursive: true, force: true });
});
