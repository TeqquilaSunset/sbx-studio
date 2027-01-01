// Модульные тесты логики оболочки без Electron: ядро оболочки
// (desktop/src/core.ts), правило навигации (desktop/src/navigation.ts),
// аргументы и меню трея (desktop/src/shell-options.ts), сеанс главного
// процесса с ядром (desktop/src/core-session.ts) и мост системного диалога
// папки (desktop/src/dialog-bridge.ts).
// Сборка в отдельные CJS-файлы esbuild'ом, запуск через node:test.
// Запуск: pnpm test
import { build } from 'esbuild';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as http from 'node:http';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const outDir = mkdtempSync(path.join(os.tmpdir(), 'sbx-core-test-'));

await build({
  entryPoints: {
    core: 'src/core.ts',
    navigation: 'src/navigation.ts',
    'shell-options': 'src/shell-options.ts',
    'core-session': 'src/core-session.ts',
    'dialog-bridge': 'src/dialog-bridge.ts',
    i18n: 'src/i18n.ts',
    'shell-page': 'src/shell-page.ts',
    'shell-settings': 'src/shell-settings.ts',
    'history-keys': 'src/history-keys.ts',
    zoom: 'src/zoom.ts',
    'tray-icon': 'src/tray-icon.ts',
  },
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
const shellOptions = await import(pathToFileURL(path.join(outDir, 'shell-options.cjs')).href);
const coreSession = await import(pathToFileURL(path.join(outDir, 'core-session.cjs')).href);
const dialogBridge = await import(pathToFileURL(path.join(outDir, 'dialog-bridge.cjs')).href);
const i18n = await import(pathToFileURL(path.join(outDir, 'i18n.cjs')).href);
const shellPage = await import(pathToFileURL(path.join(outDir, 'shell-page.cjs')).href);
const shellSettings = await import(pathToFileURL(path.join(outDir, 'shell-settings.cjs')).href);
const historyKeys = await import(pathToFileURL(path.join(outDir, 'history-keys.cjs')).href);
const zoom = await import(pathToFileURL(path.join(outDir, 'zoom.cjs')).href);
const trayIcon = await import(pathToFileURL(path.join(outDir, 'tray-icon.cjs')).href);

test('i18n: словари ru и en полны и подставляют параметры', () => {
  const ruKeys = Object.keys(i18n.SHELL_MESSAGES.ru).sort();
  const enKeys = Object.keys(i18n.SHELL_MESSAGES.en).sort();
  assert.deepEqual(enKeys, ruKeys);
  assert.equal(
    i18n.t('en', 'launchError.message', { profile: 'Demo' }),
    'Profile “Demo” was not launched.',
  );
  assert.equal(i18n.t('ru', 'tray.open'), 'Открыть sbx-studio');
  assert.equal(i18n.t('en', 'tray.open'), 'Open sbx-studio');
  assert.equal(i18n.t('ru', 'unsaved.message'), 'Есть несохранённые изменения. Выйти без сохранения?');
});

test('launchErrorDetail: известные коды переводятся, сырой код и текст ошибки не показываются', () => {
  const codes = [
    'request.failed',
    'auth.required',
    'request.invalid',
    'request.not_found',
    'internal.error',
    'system.no_sbx',
  ];
  for (const code of codes) {
    for (const lang of ['ru', 'en']) {
      const detail = i18n.launchErrorDetail(lang, code);
      assert.ok(!detail.includes(code), `${lang} / ${code}: код в диалоге`);
      assert.match(detail, lang === 'ru' ? /журнале операций/ : /operations log/);
    }
  }
  assert.equal(
    i18n.launchErrorDetail('ru', 'auth.required').split('\n')[0],
    'Нужно войти в приложение заново.',
  );
  assert.equal(
    i18n.launchErrorDetail('en', 'system.no_sbx').split('\n')[0],
    'sbx was not found on this machine.',
  );
  const unknown = i18n.launchErrorDetail('ru', 'profile.not_found');
  assert.equal(unknown, i18n.launchErrorDetail('ru', null));
  assert.ok(!unknown.includes('profile.not_found'));
  const rawMessage = i18n.launchErrorDetail('ru', 'connect ECONNREFUSED 127.0.0.1:1');
  assert.equal(rawMessage, unknown);
  assert.ok(!rawMessage.includes('ECONNREFUSED'));
});

test('resolveShellLanguage: явный выбор побеждает язык ОС, auto и сбой — язык ОС', () => {
  assert.equal(i18n.resolveShellLanguage('ru', 'en-US'), 'ru');
  assert.equal(i18n.resolveShellLanguage('en', 'ru-RU'), 'en');
  assert.equal(i18n.resolveShellLanguage('auto', 'ru-RU'), 'ru');
  assert.equal(i18n.resolveShellLanguage('auto', 'en-US'), 'en');
  assert.equal(i18n.resolveShellLanguage(null, 'RU-ru'), 'ru');
  assert.equal(i18n.resolveShellLanguage('xx', 'de-DE'), 'en');
  assert.equal(i18n.parseAppLanguage('auto'), 'auto');
  assert.equal(i18n.parseAppLanguage('de'), null);
});

test('shell-page: текст состояния по языку и фрагменту адреса', () => {
  assert.deepEqual(shellPage.buildShellPageState('ru', 'starting'), {
    kind: 'starting',
    lang: 'ru',
    message: 'Запуск sbx-studio…',
    reasonLabel: null,
    reason: null,
    buttons: [],
  });
  assert.equal(shellPage.buildShellPageState('en', 'restart').message, 'The core is restarting');
  const stopped = shellPage.buildShellPageState('ru', 'stopped', 'line 1');
  assert.equal(stopped.message, 'Ядро остановлено');
  assert.equal(stopped.reasonLabel, 'Последние строки вывода ядра:');
  assert.equal(stopped.reason, 'line 1');
  assert.deepEqual(
    stopped.buttons.map((button) => [button.label, button.action, button.primary]),
    [
      ['Повторить', 'retry', true],
      ['Закрыть', 'close', false],
    ],
  );
  const blocked = shellPage.buildShellPageState('en', 'blocked');
  assert.equal(blocked.message, 'Navigation to a foreign address was blocked.');
  assert.deepEqual(
    blocked.buttons.map((button) => [button.label, button.action]),
    [['Open the application', 'open-app']],
  );
  assert.equal(shellPage.parseShellPageKind('restart'), 'restart');
  assert.equal(shellPage.parseShellPageKind('blocked'), 'blocked');
  assert.equal(shellPage.parseShellPageKind('other'), null);
});

test('shell-page: действие кнопки — только известные три', () => {
  assert.equal(shellPage.parseShellPageAction('retry'), 'retry');
  assert.equal(shellPage.parseShellPageAction('close'), 'close');
  assert.equal(shellPage.parseShellPageAction('open-app'), 'open-app');
  assert.equal(shellPage.parseShellPageAction('quit'), null);
  assert.equal(shellPage.parseShellPageAction(42), null);
});

test('shell-page: причина останова без билетов и cookie, с кодом выхода и таймаутом', () => {
  const lines = [
    'boot line',
    'line with #t=secret-ticket&x=1',
    'cookie sbx_studio_session=abc123; Path=/',
    '  ',
    'env SBX_STUDIO_BOOTSTRAP=secret-value',
  ];
  const clean = shellPage.sanitizeCoreStderrTail(lines);
  assert.deepEqual(clean, [
    'boot line',
    'line with #t=***',
    'cookie sbx_studio_session=***; Path=/',
    'env SBX_STUDIO_BOOTSTRAP=***',
  ]);
  assert.equal(
    shellPage.composeStoppedReason('ru', [], { timedOut: true, timeoutSeconds: 30 }),
    'Ядро не сообщило о готовности за 30 с.',
  );
  assert.equal(
    shellPage.composeStoppedReason('en', ['oops'], { exitCode: 7 }),
    'Core exit code: 7\noops',
  );
  assert.equal(shellPage.composeStoppedReason('ru', [], {}), null);
  const many = Array.from({ length: 12 }, (_, index) => `line ${index + 1}`);
  assert.equal(shellPage.sanitizeCoreStderrTail(many).length, 8);
  assert.equal(shellPage.sanitizeCoreStderrTail(many)[0], 'line 5');
});

test('shell-page: мост доступен только главному фрейму страницы оболочки', () => {
  const allowed = dialogBridge.isShellPageSenderAllowed;
  const shellDir = path.join(os.tmpdir(), 'sbx-shell-page-test', 'out');
  const page = pathToFileURL(path.join(shellDir, 'restarting.html')).href;
  const expected = { windowWebContentsIds: [7], shellDir };
  const sender = { webContentsId: 7, frameUrl: `${page}#stopped`, isMainFrame: true };
  assert.equal(allowed(sender, expected), true);
  assert.equal(allowed({ ...sender, webContentsId: 8 }, expected), false);
  assert.equal(allowed({ ...sender, isMainFrame: false }, expected), false);
  assert.equal(allowed({ ...sender, frameUrl: 'http://127.0.0.1:52341/' }, expected), false);
  assert.equal(allowed({ webContentsId: 7, frameUrl: null, isMainFrame: null }, expected), false);
});

test('restarting.html без пользовательских текстов в разметке', () => {
  const html = readFileSync(
    fileURLToPath(new URL('../src/restarting.html', import.meta.url)),
    'utf8',
  );
  assert.equal(/[А-Яа-яЁё]/.test(html), false);
  assert.match(html, /Content-Security-Policy/);
  assert.match(html, /id="reason"/);
  assert.match(html, /id="actions"/);
});

test('shell-settings: каталог данных повторяет правило ядра', () => {
  assert.equal(
    shellSettings.defaultDataDir({ LOCALAPPDATA: 'C:/Users/x/AppData/Local' }, 'C:/Users/x'),
    path.join('C:/Users/x/AppData/Local', 'sbx-studio'),
  );
  assert.equal(
    shellSettings.defaultDataDir({}, 'C:/Users/x'),
    path.join('C:/Users/x', '.local', 'share', 'sbx-studio'),
  );
  assert.equal(
    shellSettings.resolveDataDir(['app.exe', '--data-dir', 'C:/data'], {}, '/home/u'),
    'C:/data',
  );
  assert.equal(
    shellSettings.resolveDataDir(['app.exe', '--data-dir=C:/data2'], {}, '/home/u'),
    'C:/data2',
  );
});

test('shell-settings: язык читается из settings.json ядра, сбой — null', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'sbx-shell-lang-'));
  try {
    assert.equal(shellSettings.readCoreLanguage(dir), null);
    writeFileSync(path.join(dir, 'settings.json'), JSON.stringify({ language: 'en' }));
    assert.equal(shellSettings.readCoreLanguage(dir), 'en');
    writeFileSync(path.join(dir, 'settings.json'), '{not json');
    assert.equal(shellSettings.readCoreLanguage(dir), null);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('shell-settings: сворачивание в трей читается из settings.json ядра, сбой — null', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'sbx-shell-tray-'));
  try {
    assert.equal(shellSettings.readCoreCloseToTray(dir), null);
    writeFileSync(
      path.join(dir, 'settings.json'),
      JSON.stringify({ shell: { autostart: false, closeToTray: false } }),
    );
    assert.equal(shellSettings.readCoreCloseToTray(dir), false);
    writeFileSync(path.join(dir, 'settings.json'), JSON.stringify({ shell: { closeToTray: 'no' } }));
    assert.equal(shellSettings.readCoreCloseToTray(dir), null);
    writeFileSync(path.join(dir, 'settings.json'), '{not json');
    assert.equal(shellSettings.readCoreCloseToTray(dir), null);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// FR-APP-09: окно помнит размер, положение и масштаб; масштаб — клавишами и в меню трея.
test('shell-settings: масштаб и границы окна переживают запись и чтение', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'sbx-shell-settings-'));
  try {
    assert.deepEqual(shellSettings.readShellSettings(dir), { zoomLevel: 0, windowBounds: null });
    shellSettings.writeShellSettings(dir, {
      zoomLevel: 1.5,
      windowBounds: { x: 10, y: 20, width: 1000, height: 700 },
    });
    assert.deepEqual(shellSettings.readShellSettings(dir), {
      zoomLevel: 1.5,
      windowBounds: { x: 10, y: 20, width: 1000, height: 700 },
    });
    writeFileSync(path.join(dir, 'shell-settings.json'), '{broken');
    assert.deepEqual(shellSettings.readShellSettings(dir), { zoomLevel: 0, windowBounds: null });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('zoom: клавиши масштаба — Ctrl/Cmd + =, +, -, 0', () => {
  const key = (overrides) =>
    zoom.zoomActionFromInput({ type: 'keyDown', key: '=', control: true, ...overrides });
  assert.equal(key({}), 'in');
  assert.equal(key({ key: '+', shift: true }), 'in');
  assert.equal(key({ key: '+', control: false, meta: true }), 'in');
  assert.equal(key({ key: '-', control: true, meta: false }), 'out');
  assert.equal(key({ key: '0', control: true }), 'reset');
  assert.equal(key({ key: 'Add', code: 'NumpadAdd' }), 'in');
  assert.equal(key({ key: '0', code: 'Numpad0' }), 'reset');
  assert.equal(key({ control: false, meta: false }), null);
  assert.equal(key({ type: 'keyUp' }), null);
  assert.equal(key({ alt: true }), null);
  assert.equal(key({ key: 'x' }), null);
});

test('zoom: шаг 0,5 и пределы уровня −3…+3', () => {
  assert.equal(zoom.changeZoomLevel(0, 'in'), 0.5);
  assert.equal(zoom.changeZoomLevel(0, 'out'), -0.5);
  assert.equal(zoom.changeZoomLevel(2.5, 'in'), 3);
  assert.equal(zoom.changeZoomLevel(3, 'in'), 3);
  assert.equal(zoom.changeZoomLevel(-2.5, 'out'), -3);
  assert.equal(zoom.changeZoomLevel(-3, 'out'), -3);
  assert.equal(zoom.changeZoomLevel(1.5, 'reset'), 0);
  assert.equal(zoom.normalizeZoomLevel('1'), 0);
  assert.equal(zoom.normalizeZoomLevel(99), 3);
  assert.equal(zoom.zoomFactorForLevel(0), 1);
  assert.ok(zoom.zoomFactorForLevel(-3) < 1);
  assert.ok(zoom.zoomFactorForLevel(3) > 1);
});

// FR-NAV-02: окно приложения — Alt+←/→ и боковые кнопки мыши двигают историю.
test('history-keys: Alt+←/→ — назад и вперёд; с Ctrl, Shift или Meta не срабатывает', () => {
  const key = (overrides) =>
    historyKeys.historyActionFromInput({
      type: 'keyDown',
      key: 'ArrowLeft',
      alt: true,
      ...overrides,
    });
  assert.equal(key({}), 'back');
  assert.equal(key({ key: 'ArrowRight' }), 'forward');
  assert.equal(key({ alt: false }), null);
  assert.equal(key({ alt: false, key: 'ArrowLeft' }), null);
  assert.equal(key({ control: true }), null);
  assert.equal(key({ shift: true }), null);
  assert.equal(key({ meta: true }), null);
  assert.equal(key({ type: 'keyUp' }), null);
  assert.equal(key({ key: 'ArrowUp' }), null);
  assert.equal(key({ key: 'x' }), null);
  // Запасной путь не-Windows для боковых кнопок мыши — клавиши браузера
  assert.equal(key({ alt: false, key: 'BrowserBack' }), 'back');
  assert.equal(key({ alt: false, key: 'BrowserForward' }), 'forward');
  assert.equal(key({ type: 'keyUp', key: 'BrowserBack' }), null);
});

test('history-keys: app-command Windows — browser-backward/browser-forward', () => {
  assert.equal(historyKeys.historyActionFromAppCommand('browser-backward'), 'back');
  assert.equal(historyKeys.historyActionFromAppCommand('browser-forward'), 'forward');
  assert.equal(historyKeys.historyActionFromAppCommand('browser-refresh'), null);
  assert.equal(historyKeys.historyActionFromAppCommand(''), null);
});

test('оболочка: навигация окна приходит preload каналами, странице — window-событием', () => {
  const main = readFileSync(
    fileURLToPath(new URL('../src/main.ts', import.meta.url)),
    'utf8',
  );
  const preload = readFileSync(
    fileURLToPath(new URL('../src/preload.ts', import.meta.url)),
    'utf8',
  );
  const channels = readFileSync(
    fileURLToPath(new URL('../src/shell-channels.ts', import.meta.url)),
    'utf8',
  );
  assert.match(main, /historyActionFromInput\(input\)/);
  assert.match(main, /event\.preventDefault\(\)/);
  assert.match(main, /on\('app-command', \(_event, command\)/);
  assert.match(main, /historyActionFromAppCommand\(command\)/);
  assert.match(main, /NAVIGATE_BACK_CHANNEL/);
  assert.match(main, /NAVIGATE_FORWARD_CHANNEL/);
  assert.match(preload, /window\.dispatchEvent\(new Event\(channel\)\)/);
  assert.match(preload, /relayNavigationEvent\(NAVIGATE_BACK_CHANNEL\)/);
  assert.match(preload, /relayNavigationEvent\(NAVIGATE_FORWARD_CHANNEL\)/);
  assert.match(channels, /'sbx:navigate-back'/);
  assert.match(channels, /'sbx:navigate-forward'/);
});

// T-3.14.28, D-72, 10.83: разрешены только уведомления, остальное отклоняется.
test('оболочка: разрешено только notifications, AUMID совпадает с appId сборки', () => {
  const main = readFileSync(
    fileURLToPath(new URL('../src/main.ts', import.meta.url)),
    'utf8',
  );
  const builder = readFileSync(
    fileURLToPath(new URL('../electron-builder.yml', import.meta.url)),
    'utf8',
  );
  assert.match(main, /setPermissionRequestHandler\(\(_wc, permission, callback\)/);
  assert.match(main, /callback\(permission === 'notifications'\)/);
  assert.match(main, /setPermissionCheckHandler\(/);
  assert.match(main, /permission === 'notifications'/);
  assert.doesNotMatch(main, /callback\(true\)/);
  assert.match(main, /app\.setAppUserModelId\('sbx-studio'\)/);
  assert.match(builder, /^appId:\s*sbx-studio$/m);
});

test('resolveWindowBounds: сохранённые границы только если окно попадает в видимый экран', () => {
  const displays = [{ x: 0, y: 0, width: 1920, height: 1040 }];
  const saved = { x: 100, y: 80, width: 1280, height: 800 };
  assert.deepEqual(shellSettings.resolveWindowBounds(saved, displays), saved);
  const partial = { x: 1820, y: 980, width: 1280, height: 800 };
  assert.deepEqual(shellSettings.resolveWindowBounds(partial, displays), partial);
  assert.equal(
    shellSettings.resolveWindowBounds({ x: 5000, y: 5000, width: 1280, height: 800 }, displays),
    null,
  );
  assert.equal(
    shellSettings.resolveWindowBounds({ x: 0, y: 0, width: 200, height: 100 }, displays),
    null,
  );
  assert.equal(shellSettings.resolveWindowBounds(null, displays), null);
  assert.equal(shellSettings.resolveWindowBounds(saved, []), null);
  const twoDisplays = [
    { x: 0, y: 0, width: 1920, height: 1040 },
    { x: 1920, y: 0, width: 1920, height: 1040 },
  ];
  const second = { x: 2000, y: 100, width: 1000, height: 700 };
  assert.deepEqual(shellSettings.resolveWindowBounds(second, twoDisplays), second);
});

test('значок трея: PNG 16×16 и 32×32', () => {
  const dimensions = (encoded) => {
    const buffer = Buffer.from(encoded, 'base64');
    return [buffer.readUInt32BE(16), buffer.readUInt32BE(20)];
  };
  assert.deepEqual(dimensions(trayIcon.TRAY_ICON_16_PNG_BASE64), [16, 16]);
  assert.deepEqual(dimensions(trayIcon.TRAY_ICON_32_PNG_BASE64), [32, 32]);
});

test('мост отдаёт версию приложения: main передаёт --sbx-app-version, preload читает', () => {
  const preload = readFileSync(
    fileURLToPath(new URL('../src/preload.ts', import.meta.url)),
    'utf8',
  );
  const main = readFileSync(
    fileURLToPath(new URL('../src/main.ts', import.meta.url)),
    'utf8',
  );
  assert.match(preload, /findArg\('--sbx-app-version='\)/);
  assert.match(main, /additionalArguments:\s*\[`--sbx-app-version=\$\{app\.getVersion\(\)\}`\]/);
});

// Тело обработчика — от открывающей скобки до парной ей.
function handlerBody(source, openBraceIndex) {
  let depth = 0;
  for (let index = openBraceIndex; index < source.length; index += 1) {
    if (source[index] === '{') {
      depth += 1;
    } else if (source[index] === '}') {
      depth -= 1;
      if (depth === 0) {
        return source.slice(openBraceIndex, index);
      }
    }
  }
  throw new Error('нет парной закрывающей скобки');
}

test('закрытое окно не читается в обработчике closed: идентификатор страницы запоминается при создании', () => {
  const main = readFileSync(
    fileURLToPath(new URL('../src/main.ts', import.meta.url)),
    'utf8',
  );
  const openings = [...main.matchAll(/\.on\('closed', \(\) => \{/g)];
  assert.equal(openings.length, 2, 'обработчика closed два: главное окно и окно прогресса');
  for (const opening of openings) {
    const body = handlerBody(main, opening.index + opening[0].length - 1);
    assert.doesNotMatch(
      body,
      /webContents/,
      'после closed окно уничтожено: чтение window.webContents бросает «Object has been destroyed»',
    );
  }
});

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

test('isCorePageUrl: страница состояния запуска — не страница ядра, адрес ядра — страница', () => {
  const shellDir = path.join(os.tmpdir(), 'sbx-shell-test', 'out');
  const starting = navigation.shellPageUrl('restarting.html#starting', shellDir);
  assert.equal(navigation.isCorePageUrl(starting, shellDir), false);
  assert.equal(navigation.isCorePageUrl('http://127.0.0.1:52341/#t=abc', shellDir), true);
});

// Окно, закрытое на странице состояния запуска (до готовности ядра), уходило в
// трей вопреки выключенной настройке: значение известно только после запроса
// к ядру. Метки dom-ready и first-screen относились к странице запуска.
test('сворачивание в трей читается до первого окна; метки первого экрана — только страница ядра', () => {
  const main = readFileSync(
    fileURLToPath(new URL('../src/main.ts', import.meta.url)),
    'utf8',
  );
  const ready = main.indexOf('void app.whenReady()');
  const readTray = main.indexOf('closeToTray = readCoreCloseToTray(dataDir) ?? true;');
  const firstWindow = main.indexOf('mainWindow = createWindow(', ready);
  assert.ok(ready >= 0 && readTray > ready, 'настройка сворачивания читается при старте');
  assert.ok(readTray < firstWindow, 'настройка сворачивания читается до создания первого окна');
  for (const [event, mark] of [
    ['dom-ready', 'dom-ready'],
    ['did-finish-load', 'first-screen'],
  ]) {
    const openings = [...main.matchAll(new RegExp(`webContents\\.on\\('${event}', \\(\\) => \\{`, 'g'))];
    assert.equal(openings.length, 1, `обработчик ${event} один`);
    const body = handlerBody(main, openings[0].index + openings[0][0].length - 1);
    assert.match(
      body,
      new RegExp(`if \\(isCorePageUrl\\(.*\\)\\) \\{\\s*markStartup\\('${mark}'\\);`),
      `метка ${mark} ставится только на странице ядра`,
    );
  }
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

test('isSameDocumentUrl: тот же адрес с другим фрагментом — переход внутри документа', () => {
  assert.equal(
    navigation.isSameDocumentUrl('http://127.0.0.1:52341/', 'http://127.0.0.1:52341/#t=new'),
    true,
  );
  assert.equal(
    navigation.isSameDocumentUrl(
      'http://127.0.0.1:52341/images?image=demo',
      'http://127.0.0.1:52341/images?image=demo#t=new',
    ),
    true,
  );
  assert.equal(
    navigation.isSameDocumentUrl('http://127.0.0.1:52341/', 'http://127.0.0.1:52342/#t=new'),
    false,
  );
  assert.equal(
    navigation.isSameDocumentUrl('http://127.0.0.1:52341/', 'http://127.0.0.1:52341/operations/op-1#t=new'),
    false,
  );
  assert.equal(
    navigation.isSameDocumentUrl('file:///C:/app/out/restarting.html#stopped', 'http://127.0.0.1:52341/#t=new'),
    false,
  );
  assert.equal(navigation.isSameDocumentUrl('not a url', 'http://127.0.0.1:52341/#t=new'), false);
});

test('parseShellArgs разбирает --launch-profile и --hidden', () => {
  assert.deepEqual(shellOptions.parseShellArgs(['app.exe']), {
    launchProfile: null,
    hidden: false,
  });
  assert.deepEqual(
    shellOptions.parseShellArgs(['app.exe', '--launch-profile=demo', '--hidden']),
    { launchProfile: 'demo', hidden: true },
  );
  assert.deepEqual(
    shellOptions.parseShellArgs(['app.exe', '--launch-profile', 'demo']),
    { launchProfile: 'demo', hidden: false },
  );
  assert.deepEqual(
    shellOptions.parseShellArgs(['app.exe', '--launch-profile', 'first', '--launch-profile=second']),
    { launchProfile: 'second', hidden: false },
  );
  // Пустое значение и следующий флаг вместо идентификатора не принимаются.
  assert.deepEqual(shellOptions.parseShellArgs(['app.exe', '--launch-profile=']), {
    launchProfile: null,
    hidden: false,
  });
  assert.deepEqual(
    shellOptions.parseShellArgs(['app.exe', '--launch-profile', '--hidden']),
    { launchProfile: null, hidden: true },
  );
});

test('shouldCloseToTray учитывает настройку, трей и выход', () => {
  assert.equal(shellOptions.shouldCloseToTray(true, true, false), true);
  assert.equal(shellOptions.shouldCloseToTray(false, true, false), false);
  assert.equal(shellOptions.shouldCloseToTray(true, false, false), false);
  assert.equal(shellOptions.shouldCloseToTray(true, true, true), false);
});

test('shouldKeepAppInTray: без сворачивания или без трея приложение без окна не живёт', () => {
  // До правки: window-all-closed оставлял приложение в трее при наличии трея,
  // даже когда «сворачивать в трей» выключено — окно закрыто, mainWindow битый.
  assert.equal(shellOptions.shouldKeepAppInTray(true, true), true);
  assert.equal(shellOptions.shouldKeepAppInTray(false, true), false);
  assert.equal(shellOptions.shouldKeepAppInTray(true, false), false);
  assert.equal(shellOptions.shouldKeepAppInTray(false, false), false);
});

test('hasUnsavedMarker: «●» в начале заголовка — несохранённые изменения', () => {
  assert.equal(shellOptions.hasUnsavedMarker('● Окружение › Ключи — sbx-studio'), true);
  assert.equal(shellOptions.hasUnsavedMarker('● sbx-studio'), true);
  assert.equal(shellOptions.hasUnsavedMarker('  ● sbx-studio'), true);
  assert.equal(shellOptions.hasUnsavedMarker('Окружение › Ключи — sbx-studio'), false);
  assert.equal(shellOptions.hasUnsavedMarker('sbx-studio'), false);
  assert.equal(shellOptions.hasUnsavedMarker(''), false);
  assert.equal(shellOptions.hasUnsavedMarker('Текст ● в середине'), false);
});

test('trayMenuItems строит меню с масштабом и профилями между открытием и выходом', () => {
  assert.deepEqual(shellOptions.trayMenuItems([]), [
    { kind: 'open' },
    { kind: 'zoom' },
    { kind: 'separator' },
    { kind: 'quit' },
  ]);
  assert.deepEqual(
    shellOptions.trayMenuItems([
      { id: 'demo', title: 'Demo profile' },
      { id: 'other', title: '' },
    ]),
    [
      { kind: 'open' },
      { kind: 'zoom' },
      { kind: 'separator' },
      { kind: 'profile', id: 'demo', label: 'Demo profile' },
      { kind: 'profile', id: 'other', label: 'other' },
      { kind: 'separator' },
      { kind: 'quit' },
    ],
  );
});

test('launchStatusPath кодирует идентификаторы профиля и операции', () => {
  assert.equal(
    shellOptions.launchStatusPath('demo', 'op-1'),
    'launch-status?profile=demo&operation=op-1',
  );
  assert.equal(
    shellOptions.launchStatusPath('a b', 'x/y'),
    'launch-status?profile=a%20b&operation=x%2Fy',
  );
});

// Поддельное ядро на петле: выдача билета по пропуску, обмен на cookie,
// проверка сеанса и заголовка X-Sbx-Studio на остальных маршрутах.
function startFakeCore() {
  const state = {
    bootstrap: 'bootstrap-token',
    ticketSeq: 0,
    validTicket: null,
    cookieSeq: 0,
    validCookie: null,
    ticketsIssued: 0,
    exchanges: 0,
    forceForbidden: false,
    requests: [],
  };

  function sendJson(res, status, payload, headers = {}) {
    const text = JSON.stringify(payload);
    res.writeHead(status, { 'Content-Type': 'application/json', ...headers });
    res.end(text);
  }

  function handle(req, res, text) {
    const pathname = new URL(req.url, 'http://127.0.0.1').pathname;
    state.requests.push({
      method: req.method,
      path: pathname,
      headers: req.headers,
      body: text,
    });
    if (pathname === '/api/v1/auth/tickets' && req.method === 'POST') {
      if (req.headers['x-sbx-studio-bootstrap'] !== state.bootstrap) {
        sendJson(res, 401, { error: { code: 'auth.bootstrap_invalid' } });
        return;
      }
      state.ticketSeq += 1;
      state.ticketsIssued += 1;
      state.validTicket = `ticket-${state.ticketSeq}`;
      sendJson(res, 200, { ticket: state.validTicket, ticketTtlSec: 60 });
      return;
    }
    if (pathname === '/api/v1/auth/session' && req.method === 'POST') {
      let body;
      try {
        body = JSON.parse(text || '{}');
      } catch {
        body = {};
      }
      if (state.validTicket === null || body.ticket !== state.validTicket) {
        sendJson(res, 401, { error: { code: 'auth.ticket_invalid' } });
        return;
      }
      state.validTicket = null;
      state.cookieSeq += 1;
      state.exchanges += 1;
      state.validCookie = `sbx_studio_session=session-${state.cookieSeq}`;
      res.writeHead(204, {
        'Set-Cookie': `${state.validCookie}; HttpOnly; Path=/; SameSite=Strict`,
      });
      res.end();
      return;
    }
    if (
      req.headers['x-sbx-studio'] !== '1' ||
      state.validCookie === null ||
      req.headers['cookie'] !== state.validCookie
    ) {
      sendJson(res, 401, { error: { code: 'auth.required' } });
      return;
    }
    if (state.forceForbidden) {
      state.forceForbidden = false;
      sendJson(res, 403, { error: { code: 'auth.state_header_required' } });
      return;
    }
    if (pathname === '/api/v1/profiles' && req.method === 'GET') {
      sendJson(res, 200, [
        { profile: { id: 'demo', title: 'Demo' }, sandbox: null, address: null },
        { profile: { id: 'other', title: '' }, sandbox: null, address: null },
      ]);
      return;
    }
    if (pathname === '/api/v1/profiles/demo/launch' && req.method === 'POST') {
      sendJson(res, 202, { id: 'op-1', type: 'profile.launch', status: 'running' });
      return;
    }
    if (pathname === '/api/v1/profiles/missing/launch' && req.method === 'POST') {
      sendJson(res, 404, { error: { code: 'profile.not_found', params: { id: 'missing' } } });
      return;
    }
    if (pathname === '/api/v1/operations/op-1' && req.method === 'GET') {
      sendJson(res, 200, {
        id: 'op-1',
        status: state.launchStatus || 'running',
        error:
          state.launchStatus === 'failed'
            ? { code: 'launch.failed', params: {}, technical: '', details: [], hints: [], output: '' }
            : null,
      });
      return;
    }
    if (pathname === '/api/v1/settings' && req.method === 'GET') {
      sendJson(res, 200, { version: 1, shell: { autostart: true, closeToTray: false } });
      return;
    }
    sendJson(res, 404, { error: { code: 'request.not_found' } });
  }

  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      handle(req, res, Buffer.concat(chunks).toString('utf8'));
    });
  });

  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      resolve({ server, state, port: server.address().port });
    });
  });
}

async function withFakeCore(run) {
  const fake = await startFakeCore();
  try {
    await run(fake);
  } finally {
    await new Promise((resolve) => {
      fake.server.close(resolve);
      fake.server.closeAllConnections();
    });
  }
}

test('core-session: билет и cookie один раз, запросы с заголовком X-Sbx-Studio', async () => {
  await withFakeCore(async ({ state, port }) => {
    const session = coreSession.createCoreSession({ port, bootstrapToken: 'bootstrap-token' });

    const profiles = await session.listProfiles();
    assert.deepEqual(profiles, [
      { id: 'demo', title: 'Demo' },
      { id: 'other', title: 'other' },
    ]);
    assert.equal(state.ticketsIssued, 1);
    assert.equal(state.exchanges, 1);

    const ticketRequest = state.requests.find((r) => r.path === '/api/v1/auth/tickets');
    assert.equal(ticketRequest.headers['x-sbx-studio-bootstrap'], 'bootstrap-token');
    const profileRequest = state.requests.find(
      (r) => r.path === '/api/v1/profiles' && r.method === 'GET',
    );
    assert.equal(profileRequest.headers['x-sbx-studio'], '1');
    assert.equal(profileRequest.headers['cookie'], 'sbx_studio_session=session-1');

    // Повторный запрос не берёт новый билет.
    await session.listProfiles();
    assert.equal(state.ticketsIssued, 1);
    assert.equal(state.exchanges, 1);
  });
});

test('core-session: одновременные запросы получают один билет', async () => {
  await withFakeCore(async ({ state, port }) => {
    const session = coreSession.createCoreSession({ port, bootstrapToken: 'bootstrap-token' });
    const [profiles, settings] = await Promise.all([
      session.listProfiles(),
      session.readShellSettings(),
    ]);
    assert.equal(profiles.length, 2);
    assert.deepEqual(settings, { autostart: true, closeToTray: false });
    assert.equal(state.ticketsIssued, 1);
    assert.equal(state.exchanges, 1);
  });
});

test('core-session: 401 обновляет билет и повторяет запрос', async () => {
  await withFakeCore(async ({ state, port }) => {
    const session = coreSession.createCoreSession({ port, bootstrapToken: 'bootstrap-token' });
    await session.listProfiles();
    assert.equal(state.ticketsIssued, 1);

    // Сервер забыл cookie — старый сеанс отвечает 401.
    state.validCookie = 'sbx_studio_session=expired';
    const profiles = await session.listProfiles();
    assert.equal(profiles[0].id, 'demo');
    assert.equal(state.ticketsIssued, 2);
    assert.equal(state.exchanges, 2);
    const retried = state.requests
      .filter((r) => r.path === '/api/v1/profiles' && r.method === 'GET')
      .at(-1);
    assert.equal(retried.headers['cookie'], 'sbx_studio_session=session-2');
  });
});

test('core-session: 403 тоже обновляет билет и повторяет запрос', async () => {
  await withFakeCore(async ({ state, port }) => {
    const session = coreSession.createCoreSession({ port, bootstrapToken: 'bootstrap-token' });
    await session.listProfiles();
    state.forceForbidden = true;
    const profiles = await session.listProfiles();
    assert.equal(profiles.length, 2);
    assert.equal(state.ticketsIssued, 2);
    assert.equal(state.exchanges, 2);
  });
});

test('core-session: запуск профиля, операция, ошибка с кодом и настройки', async () => {
  await withFakeCore(async ({ state, port }) => {
    const session = coreSession.createCoreSession({ port, bootstrapToken: 'bootstrap-token' });

    assert.equal(await session.launchProfile('demo'), 'op-1');
    assert.deepEqual(await session.operation('op-1'), { status: 'running', error: null });
    state.launchStatus = 'failed';
    const failed = await session.operation('op-1');
    assert.equal(failed.status, 'failed');
    assert.equal(failed.error.code, 'launch.failed');

    await assert.rejects(
      () => session.launchProfile('missing'),
      (error) => {
        assert.ok(error instanceof coreSession.CoreRequestError);
        assert.equal(error.status, 404);
        assert.equal(error.code, 'profile.not_found');
        return true;
      },
    );

    const settings = await session.readShellSettings();
    assert.deepEqual(settings, { autostart: true, closeToTray: false });

    const response = await session.request('GET', '/api/v1/profiles');
    assert.equal(response.status, 200);
    assert.ok(Array.isArray(response.json));
    assert.ok(response.headers['content-type'].includes('application/json'));
  });
});

test('core-session: ошибка выдачи билета приходит кодом', async () => {
  await withFakeCore(async ({ port }) => {
    const session = coreSession.createCoreSession({ port, bootstrapToken: 'wrong-token' });
    await assert.rejects(
      () => session.listProfiles(),
      (error) => {
        assert.ok(error instanceof coreSession.CoreRequestError);
        assert.equal(error.code, 'auth.bootstrap_invalid');
        return true;
      },
    );
  });
});

test('core-session: issueTicket выдаёт новый одноразовый билет по пропуску', async () => {
  await withFakeCore(async ({ state, port }) => {
    const session = coreSession.createCoreSession({ port, bootstrapToken: 'bootstrap-token' });
    assert.equal(await session.issueTicket(), 'ticket-1');
    assert.equal(await session.issueTicket(), 'ticket-2');
    assert.equal(state.ticketsIssued, 2);
    assert.equal(state.exchanges, 0);
    // Обычный запрос берёт свой билет и обменивает его на cookie.
    const profiles = await session.listProfiles();
    assert.equal(profiles.length, 2);
    assert.equal(state.ticketsIssued, 3);
    assert.equal(state.exchanges, 1);
  });
});

test('dialog-bridge: параметры диалога — только известные строки, остальное отбрасывается', () => {
  const parse = dialogBridge.parseDirectoryDialogOptions;
  assert.deepEqual(parse(undefined), {});
  assert.deepEqual(parse(null), {});
  assert.deepEqual(parse('C:/folder'), {});
  assert.deepEqual(parse({ title: 'Папка', defaultPath: 'C:/work', properties: ['openFile'] }), {
    title: 'Папка',
    defaultPath: 'C:/work',
  });
  // Свойства диалога от интерфейса не проходят: только папка
  assert.deepEqual(parse({ title: 42, defaultPath: ['C:/a'], multiSelections: true }), {});
  assert.deepEqual(parse({ title: '' }), {});
  assert.equal(parse({ title: 'x'.repeat(500) }).title.length, 200);
  // Сетевой путь и сверхдлинный не передаются: диалог не ходит в сеть по пути
  // от интерфейса
  assert.deepEqual(parse({ defaultPath: '\\\\server\\share' }), {});
  assert.deepEqual(parse({ defaultPath: '//server/share' }), {});
  assert.deepEqual(parse({ defaultPath: 'C:/'.padEnd(1001, 'x') }), {});
  assert.equal(parse({ defaultPath: 'C:/'.padEnd(1000, 'x') }).defaultPath.length, 1000);
});

test('dialog-bridge: результат диалога — первый путь или null при отмене', () => {
  const selected = dialogBridge.selectedDirectory;
  assert.equal(selected(false, ['C:/chosen']), 'C:/chosen');
  assert.equal(selected(true, ['C:/chosen']), null);
  assert.equal(selected(false, []), null);
});

test('dialog-bridge: диалог доступен только главному фрейму главного окна на странице ядра', () => {
  const allowed = dialogBridge.isDialogSenderAllowed;
  const expected = { windowWebContentsId: 7, coreOrigin: 'http://127.0.0.1:52341/' };
  const mainFrameOnCore = {
    webContentsId: 7,
    frameUrl: 'http://127.0.0.1:52341/settings',
    isMainFrame: true,
  };
  assert.equal(allowed(mainFrameOnCore, expected), true);
  // Чужое webContents (второе окно, вебвью)
  assert.equal(allowed({ ...mainFrameOnCore, webContentsId: 8 }, expected), false);
  // Дочерний фрейм
  assert.equal(allowed({ ...mainFrameOnCore, isMainFrame: false }, expected), false);
  // Фрейм уничтожен
  assert.equal(
    allowed({ webContentsId: 7, frameUrl: null, isMainFrame: null }, expected),
    false,
  );
  // Страница состояния оболочки и адрес с тем же началом, но другой источник
  assert.equal(
    allowed({ ...mainFrameOnCore, frameUrl: 'file:///C:/app/out/restarting.html' }, expected),
    false,
  );
  assert.equal(
    allowed(
      { ...mainFrameOnCore, frameUrl: 'http://127.0.0.1:52341@evil.example/' },
      expected,
    ),
    false,
  );
  // Ядро ещё не готово
  assert.equal(allowed(mainFrameOnCore, { ...expected, coreOrigin: null }), false);
});

test('dialog-bridge: команды окну доступны главному фрейму доверенных окон на странице ядра', () => {
  const allowed = dialogBridge.isWindowCommandSenderAllowed;
  const expected = { windowWebContentsIds: [7, 9], coreOrigin: 'http://127.0.0.1:52341/' };
  const sender = {
    webContentsId: 9,
    frameUrl: 'http://127.0.0.1:52341/launch-status?profile=demo&operation=op-1',
    isMainFrame: true,
  };
  assert.equal(allowed(sender, expected), true);
  assert.equal(allowed({ ...sender, webContentsId: 8 }, expected), false);
  assert.equal(allowed({ ...sender, isMainFrame: false }, expected), false);
  assert.equal(allowed({ ...sender, frameUrl: 'file:///C:/app/out/restarting.html' }, expected), false);
  assert.equal(allowed(sender, { ...expected, coreOrigin: null }), false);
});

test('dialog-bridge: идентификатор операции — безопасное имя или null', () => {
  assert.equal(dialogBridge.parseOperationId('op-123'), 'op-123');
  assert.equal(dialogBridge.parseOperationId('profile.launch_1'), 'profile.launch_1');
  assert.equal(dialogBridge.parseOperationId(''), null);
  assert.equal(dialogBridge.parseOperationId('../x'), null);
  assert.equal(dialogBridge.parseOperationId('a/b'), null);
  assert.equal(dialogBridge.parseOperationId(42), null);
  assert.equal(dialogBridge.parseOperationId('x'.repeat(129)), null);
});

process.on('exit', () => {
  rmSync(outDir, { recursive: true, force: true });
});
