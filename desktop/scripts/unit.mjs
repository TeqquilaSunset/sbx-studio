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

test('resolveCoreCommand: в собранном приложении ядро берётся из ресурсов, переменная окружения игнорируется', () => {
  // До правки: переменная окружения читалась и в собранном приложении.
  const resolved = core.resolveCoreCommand({
    envCore: 'C:/dev/sbx-studio-core.exe',
    isPackaged: true,
    resourcesCoreExe: 'C:/app/resources/core/sbx-studio-core.exe',
    repoCoreExe: 'C:/repo/dist/core/sbx-studio-core/sbx-studio-core.exe',
  });
  assert.equal(path.normalize(resolved.command), path.normalize('C:/app/resources/core/sbx-studio-core.exe'));
  assert.deepEqual(resolved.args, []);
  assert.equal(resolved.includeServeArgs, true);
});

test('resolveCoreCommand: SBX_STUDIO_CORE с путём к исполняемому файлу — из разработки', () => {
  const resolved = core.resolveCoreCommand({
    envCore: 'C:/dev/core/sbx-studio-core.exe',
    isPackaged: false,
    resourcesCoreExe: 'C:/app/resources/core/sbx-studio-core.exe',
    repoCoreExe: 'C:/repo/dist/core/sbx-studio-core/sbx-studio-core.exe',
  });
  assert.equal(path.normalize(resolved.command), path.normalize('C:/dev/core/sbx-studio-core.exe'));
  assert.deepEqual(resolved.args, []);
  assert.equal(resolved.includeServeArgs, true);
});

test('resolveCoreCommand: SBX_STUDIO_CORE с путём к каталогу раскрывается до файла ядра', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'sbx-core-dir-'));
  try {
    const exeName = process.platform === 'win32' ? 'sbx-studio-core.exe' : 'sbx-studio-core';
    const resolved = core.resolveCoreCommand({
      envCore: dir,
      isPackaged: false,
      resourcesCoreExe: 'C:/app/resources/core/sbx-studio-core.exe',
      repoCoreExe: 'C:/repo/dist/core/sbx-studio-core/sbx-studio-core.exe',
    });
    assert.equal(resolved.command, path.join(dir, exeName));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('resolveCoreCommand: без переменной в разработке — dist/core/sbx-studio-core', () => {
  const resolved = core.resolveCoreCommand({
    isPackaged: false,
    resourcesCoreExe: 'C:/app/resources/core/sbx-studio-core.exe',
    repoCoreExe: 'C:/repo/dist/core/sbx-studio-core/sbx-studio-core.exe',
  });
  assert.equal(path.normalize(resolved.command), path.normalize('C:/repo/dist/core/sbx-studio-core/sbx-studio-core.exe'));
  assert.deepEqual(resolved.args, []);
  assert.equal(resolved.includeServeArgs, true);
});

test('resolveCoreCommand: без собранного ядра в разработке — uv run sbx-studio из core/', () => {
  const devCommand = { command: 'uv', args: ['run', 'sbx-studio'], cwd: 'C:/repo/core' };
  const resolved = core.resolveCoreCommand({
    isPackaged: false,
    resourcesCoreExe: 'C:/app/resources/core/sbx-studio-core.exe',
    repoCoreExe: 'C:/no-such-dist/core/sbx-studio-core/sbx-studio-core.exe',
    devCommand,
  });
  assert.deepStrictEqual(resolved, { ...devCommand, includeServeArgs: true });
});

test('resolveCoreCommand: собранное ядро в dist предпочтительнее команды разработки', () => {
  // Путь к реально существующему файлу - сам этот сценарий.
  const self = new URL(import.meta.url).pathname.replace(/^\/(?:[A-Za-z]:)/, (m) => m.slice(1));
  const resolved = core.resolveCoreCommand({
    isPackaged: false,
    resourcesCoreExe: 'C:/app/resources/core/sbx-studio-core.exe',
    repoCoreExe: self,
    devCommand: { command: 'uv', args: ['run', 'sbx-studio'], cwd: 'C:/repo/core' },
  });
  assert.strictEqual(resolved.command, path.resolve(self));
  assert.deepStrictEqual(resolved.args, []);
});

test('parseCoreLaunchOptions: --demo, --data-dir в двух формах', () => {
  assert.deepEqual(core.parseCoreLaunchOptions(['electron', '.']), { demo: false });
  assert.deepEqual(core.parseCoreLaunchOptions(['app.exe', '--demo']), { demo: true });
  assert.deepEqual(core.parseCoreLaunchOptions(['app.exe', '--demo', '--data-dir', 'C:/tmp/data']), {
    demo: true,
    dataDir: 'C:/tmp/data',
  });
  assert.deepEqual(core.parseCoreLaunchOptions(['app.exe', '--data-dir=C:/tmp/data']), {
    demo: false,
    dataDir: 'C:/tmp/data',
  });
});

test('buildServeArgs: аргументы serve с демо и каталогом данных', () => {
  assert.deepEqual(core.buildServeArgs({ demo: false }), ['serve', '--host', '127.0.0.1', '--port', '0']);
  assert.deepEqual(core.buildServeArgs({ demo: true, dataDir: 'C:/tmp/data' }), [
    'serve',
    '--host',
    '127.0.0.1',
    '--port',
    '0',
    '--demo',
    '--data-dir',
    'C:/tmp/data',
  ]);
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
