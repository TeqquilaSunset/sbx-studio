// Точка входа оболочки: одиночный экземпляр, запуск ядра, окно, трей, выход без сирот.
import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  Menu,
  nativeImage,
  session,
  shell,
  Tray,
  type MenuItemConstructorOptions,
} from 'electron';
import * as crypto from 'node:crypto';
import { promises as fs } from 'node:fs';
import * as path from 'node:path';

import {
  buildServeArgs,
  parseCoreLaunchOptions,
  resolveCoreCommand as resolveCoreCommandFrom,
  startCore,
  stripUrlFragment,
  type CoreHandle,
  type CoreReady,
  type ResolvedCoreCommand,
} from './core';

import { CoreRequestError, createCoreSession, type CoreSession } from './core-session';

import {
  isDialogSenderAllowed,
  parseDirectoryDialogOptions,
  SELECT_DIRECTORY_CHANNEL,
  selectedDirectory,
} from './dialog-bridge';

import {
  isExternalUrl,
  isShellPageUrl,
  shellPageUrl,
} from './navigation';

import {
  parseShellArgs,
  shouldCloseToTray,
  shouldKeepAppInTray,
  trayMenuItems,
  type TrayMenuItem,
  type TrayProfile,
} from './shell-options';

import { TRAY_ICON_PNG_BASE64 } from './tray-icon';

const WINDOW_WIDTH = 1280;
const WINDOW_HEIGHT = 800;
const CORE_READY_TIMEOUT_MS = 30_000;
const CORE_EXIT_TIMEOUT_MS = 5_000;
// Опросы оболочки: настройки (автозапуск, трей), список профилей трея, операция запуска.
const SHELL_SETTINGS_POLL_MS = 10_000;
const PROFILES_POLL_MS = 15_000;
const LAUNCH_POLL_MS = 500;
const LAUNCH_MAX_WAIT_MS = 10 * 60 * 1000;

const startupArgs = parseShellArgs(process.argv);

let mainWindow: BrowserWindow | null = null;
let core: CoreHandle | null = null;
let coreReady: CoreReady | null = null;
let coreSession: CoreSession | null = null;
let coreToken = '';
let restarted = false;
let quitting = false;
let shutdownStarted = false;
let readyTimer: NodeJS.Timeout | null = null;
const emittedStartupMarks = new Set<string>();

// Оболочка: трей, настройка сворачивания, очередь запусков из ярлыка и трея.
let tray: Tray | null = null;
let trayProfiles: TrayProfile[] = [];
let closeToTray = true;
let lastAutostart: boolean | null = null;
let settingsTimer: NodeJS.Timeout | null = null;
let profilesTimer: NodeJS.Timeout | null = null;
let launchDraining = false;
let startHidden = startupArgs.hidden || startupArgs.launchProfile !== null;
const pendingLaunches: string[] =
  startupArgs.launchProfile === null ? [] : [startupArgs.launchProfile];

// Метки времени запуска для замера (tools/checks/app_start.py): строка в stderr.
function markStartup(name: string): void {
  if (emittedStartupMarks.has(name)) {
    return;
  }
  emittedStartupMarks.add(name);
  process.stderr.write(`SBX-STUDIO-TS ${name} ${Date.now()}\n`);
}

// Разрешены источник ядра и страницы каталога сборки оболочки.
function isAllowedUrl(url: string): boolean {
  const origin = coreOrigin();
  return (origin !== null && url.startsWith(origin)) || isShellPageUrl(url, __dirname);
}

function coreOrigin(): string | null {
  return coreReady === null ? null : `http://127.0.0.1:${coreReady.port}/`;
}

function coreUrl(): string {
  return `${coreOrigin()}#t=${coreReady?.ticket ?? ''}`;
}

// Адрес вне источника ядра и вне страниц оболочки: окно остаётся на
// странице состояния, адрес наружу не грузится. В журнале адрес без
// фрагмента: в `#t=<билет>` одноразовый билет.
function blockAndShowError(window: BrowserWindow, url: string, reason: string): void {
  console.error(`${reason}: ${stripUrlFragment(url)}`);
  void window.loadURL(shellPageUrl('restarting.html#blocked', __dirname));
}

// Разрешён только источник ядра и страницы каталога оболочки; остальное
// наружу — системным браузером (NFR-SEC-06, п. 3). loadURL молча следует
// HTTP-редиректам, и фрагмент #t=<билет> при редиректе наследуется —
// поэтому перехватываем will-redirect и did-navigate, не только will-navigate.
function denyExternalNavigation(window: BrowserWindow): void {
  window.webContents.setWindowOpenHandler(({ url }) => {
    if (isExternalUrl(url)) {
      void shell.openExternal(url);
    }
    return { action: 'deny' };
  });
  window.webContents.on('will-navigate', (event, url) => {
    if (isAllowedUrl(url)) {
      return;
    }
    event.preventDefault();
    if (isExternalUrl(url)) {
      void shell.openExternal(url);
    }
  });
  window.webContents.on('will-redirect', (event, url) => {
    if (isAllowedUrl(url)) {
      return;
    }
    // Редирект на чужой адрес унёс бы билет из фрагмента: отменяем и
    // показываем страницу ошибки.
    event.preventDefault();
    blockAndShowError(window, url, 'redirect to foreign origin blocked');
  });
  window.webContents.on('did-navigate', (_event, url) => {
    if (isAllowedUrl(url)) {
      return;
    }
    // Чужая страница всё же загрузилась (все перехватчики пройдены):
    // выгружаем её, заменяя страницей ошибки.
    blockAndShowError(window, url, 'foreign origin loaded, replaced');
  });
}

function createWindow(target: string, show = true): BrowserWindow {
  const window = new BrowserWindow({
    width: WINDOW_WIDTH,
    height: WINDOW_HEIGHT,
    show,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      webviewTag: false,
      additionalArguments: [`--sbx-app-version=${app.getVersion()}`],
    },
  });
  window.once('show', () => markStartup('window-shown'));
  if (window.isVisible()) {
    markStartup('window-shown');
  }
  window.webContents.once('dom-ready', () => markStartup('dom-ready'));
  window.webContents.once('did-finish-load', () => markStartup('first-screen'));
  // Сворачивание в трей (FR-PRF-10): закрытие окна при включённой настройке
  // и доступном трее скрывает окно, а не завершает приложение.
  window.on('close', (event) => {
    if (shouldCloseToTray(closeToTray, tray !== null, quitting)) {
      event.preventDefault();
      window.hide();
    }
  });
  // Уничтоженное окно нельзя показывать и загружать в него адрес: сбрасываем
  // ссылку, чтобы трей и перезапуск ядра создали окно заново.
  window.on('closed', () => {
    if (mainWindow === window) {
      mainWindow = null;
    }
  });
  denyExternalNavigation(window);
  void window.loadURL(target);
  return window;
}

// Живое окно или null: уничтоженное окно не годится для show/focus/loadURL.
function currentWindow(): BrowserWindow | null {
  const current = mainWindow;
  return current === null || current.isDestroyed() ? null : current;
}

function showPage(page: string): void {
  const target = shellPageUrl(page, __dirname);
  const current = currentWindow();
  if (current === null) {
    mainWindow = createWindow(target);
    return;
  }
  void current.loadURL(target);
}

function showMainWindow(): void {
  const current = currentWindow();
  if (current === null) {
    if (coreReady !== null) {
      mainWindow = createWindow(coreUrl());
      return;
    }
    showPage('restarting.html#restart');
    return;
  }
  if (current.isMinimized()) {
    current.restore();
  }
  current.show();
  current.focus();
}

// Показывает окно и открывает страницу операции (неудача или отмена запуска из ярлыка).
function showOperationPage(operationId: string): void {
  const origin = coreOrigin();
  if (origin === null) {
    showMainWindow();
    return;
  }
  const target = `${origin}operations/${encodeURIComponent(operationId)}`;
  const current = currentWindow();
  if (current === null) {
    mainWindow = createWindow(target);
    return;
  }
  if (current.isMinimized()) {
    current.restore();
  }
  current.show();
  current.focus();
  void current.loadURL(target);
}

// Все запросы разрешений отклоняются (NFR-SEC-06, п. 4).
function denyPermissions(): void {
  session.defaultSession.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
  session.defaultSession.setPermissionCheckHandler(() => false);
}

// Единственный вызов моста (10.61): системный диалог выбора папки. Отправитель
// проверяется — главное окно, главный фрейм, страница ядра; остальным null.
function installDialogBridge(): void {
  ipcMain.handle(SELECT_DIRECTORY_CHANNEL, async (event, value: unknown) => {
    const window = currentWindow();
    if (window === null) {
      return null;
    }
    const frame = event.senderFrame;
    const allowed = isDialogSenderAllowed(
      {
        webContentsId: event.sender.id,
        frameUrl: frame === null ? null : frame.url,
        isMainFrame: frame === null ? null : frame === event.sender.mainFrame,
      },
      { windowWebContentsId: window.webContents.id, coreOrigin: coreOrigin() },
    );
    if (!allowed) {
      console.error('directory dialog rejected: sender is not the core page of the main window');
      return null;
    }
    const options = parseDirectoryDialogOptions(value);
    const result = await dialog.showOpenDialog(window, {
      title: options.title,
      defaultPath: options.defaultPath,
      properties: ['openDirectory', 'createDirectory'],
    });
    return selectedDirectory(result.canceled, result.filePaths);
  });
}

/** Команда запуска ядра: SBX_STUDIO_CORE (разработка), ресурсы сборки, dist. */
function resolveCoreCommand(): ResolvedCoreCommand {
  const repoRoot = path.resolve(__dirname, '..', '..');
  return resolveCoreCommandFrom({
    envCore: process.env.SBX_STUDIO_CORE,
    isPackaged: app.isPackaged,
    resourcesCoreExe: path.join(process.resourcesPath, 'core', 'sbx-studio-core.exe'),
    repoCoreExe: path.join(repoRoot, 'dist', 'core', 'sbx-studio-core', 'sbx-studio-core.exe'),
    // Разработка без собранного ядра: ядро из соседнего каталога core/ через uv.
    devCommand: { command: 'uv', args: ['run', 'sbx-studio'], cwd: path.join(repoRoot, 'core') },
  });
}

// Окружение ядра для ярлыков профилей: исполняемый файл оболочки и args,
// с которыми ярлык его запускает (в сборке — сам exe, в разработке — electron <каталог>).
function desktopLaunchEnv(): { exe: string; args: string[] } {
  return {
    exe: process.execPath,
    args: app.isPackaged ? [] : [app.getAppPath()],
  };
}

function clearReadyTimer(): void {
  if (readyTimer !== null) {
    clearTimeout(readyTimer);
    readyTimer = null;
  }
}

function stopShellWatchers(): void {
  if (settingsTimer !== null) {
    clearInterval(settingsTimer);
    settingsTimer = null;
  }
  if (profilesTimer !== null) {
    clearInterval(profilesTimer);
    profilesTimer = null;
  }
}

function applyAutostart(enabled: boolean): void {
  if (!app.isPackaged) {
    console.log(`autostart (development, not applied): ${enabled ? 'on' : 'off'}`);
    return;
  }
  // Автозапуск с системой для текущего пользователя (FR-PRF-10): окно не
  // показывается, приложение стартует в трее.
  app.setLoginItemSettings({
    openAtLogin: enabled,
    path: process.execPath,
    args: ['--hidden'],
    enabled: true,
  });
  console.log(`autostart applied: ${enabled ? 'on' : 'off'}`);
}

async function refreshShellSettings(): Promise<void> {
  const current = coreSession;
  if (current === null) {
    return;
  }
  try {
    const settings = await current.readShellSettings();
    closeToTray = settings.closeToTray;
    if (lastAutostart !== settings.autostart) {
      lastAutostart = settings.autostart;
      applyAutostart(settings.autostart);
    }
  } catch (error) {
    console.error(
      `shell settings refresh failed: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

async function refreshTrayProfiles(): Promise<void> {
  const current = coreSession;
  if (current === null) {
    return;
  }
  try {
    trayProfiles = await current.listProfiles();
  } catch (error) {
    console.error(
      `profile list refresh failed: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

function buildTrayMenuTemplate(): MenuItemConstructorOptions[] {
  return trayMenuItems(trayProfiles).map((item: TrayMenuItem): MenuItemConstructorOptions => {
    switch (item.kind) {
      case 'open':
        return { label: 'Открыть sbx-studio', click: () => showMainWindow() };
      case 'profile':
        return { label: item.label, click: () => enqueueLaunch(item.id) };
      case 'separator':
        return { type: 'separator' };
      case 'quit':
        return {
          label: 'Выход',
          click: () => {
            app.quit();
          },
        };
    }
  });
}

function popupTrayMenu(): void {
  void (async () => {
    // Перечень профилей обновляется перед открытием меню (и по таймеру).
    await refreshTrayProfiles();
    if (tray === null) {
      return;
    }
    tray.popUpContextMenu(Menu.buildFromTemplate(buildTrayMenuTemplate()));
  })();
}

function createTray(): void {
  try {
    const image = nativeImage.createFromBuffer(Buffer.from(TRAY_ICON_PNG_BASE64, 'base64'));
    const created = new Tray(image);
    created.setToolTip('sbx-studio');
    created.on('click', () => showMainWindow());
    created.on('right-click', () => popupTrayMenu());
    tray = created;
  } catch (error) {
    tray = null;
    console.error(`tray unavailable: ${error instanceof Error ? error.message : String(error)}`);
  }
}

function startShellWatchers(): void {
  stopShellWatchers();
  void refreshShellSettings();
  settingsTimer = setInterval(() => {
    void refreshShellSettings();
  }, SHELL_SETTINGS_POLL_MS);
  void refreshTrayProfiles();
  profilesTimer = setInterval(() => {
    void refreshTrayProfiles();
  }, PROFILES_POLL_MS);
}

function showLaunchErrorDialog(code: string): void {
  const options = {
    type: 'error' as const,
    title: 'sbx-studio',
    message: 'Не удалось запустить профиль',
    detail: code,
  };
  const parent = currentWindow();
  if (parent !== null) {
    void dialog.showMessageBox(parent, options);
  } else {
    void dialog.showMessageBox(options);
  }
}

type LaunchOutcome = 'succeeded' | 'failed' | 'interrupted' | 'timeout';

async function waitForOperation(
  current: CoreSession,
  operationId: string,
): Promise<LaunchOutcome> {
  const deadline = Date.now() + LAUNCH_MAX_WAIT_MS;
  while (Date.now() < deadline) {
    if (quitting) {
      return 'interrupted';
    }
    const state = await current.operation(operationId);
    if (state.status === 'succeeded') {
      return 'succeeded';
    }
    if (state.status === 'failed') {
      return 'failed';
    }
    if (state.status === 'interrupted') {
      return 'interrupted';
    }
    await new Promise<void>((resolve) => setTimeout(resolve, LAUNCH_POLL_MS));
  }
  return 'timeout';
}

// Запуск профиля как из ярлыка: успех — окно остаётся скрытым (клиент открыло
// ядро), без трея — показывается; неудача или отмена — окно открывает
// страницу операции; ошибка запроса — окно и сообщение с кодом ошибки.
async function runLaunchProfile(current: CoreSession, profileId: string): Promise<void> {
  try {
    const operationId = await current.launchProfile(profileId);
    console.log(`profile launch started: ${profileId} -> ${operationId}`);
    const outcome = await waitForOperation(current, operationId);
    if (quitting) {
      return;
    }
    console.log(`profile launch finished: ${profileId} -> ${outcome}`);
    if (outcome === 'succeeded') {
      if (tray === null) {
        showMainWindow();
      }
      return;
    }
    showOperationPage(operationId);
  } catch (error) {
    if (quitting) {
      return;
    }
    showMainWindow();
    const code =
      error instanceof CoreRequestError
        ? error.code
        : error instanceof Error
          ? error.message
          : String(error);
    console.error(`profile launch failed: ${profileId}: ${code}`);
    showLaunchErrorDialog(code);
  }
}

function enqueueLaunch(profileId: string): void {
  pendingLaunches.push(profileId);
  if (coreSession !== null) {
    void drainLaunchQueue();
  }
}

async function drainLaunchQueue(): Promise<void> {
  if (launchDraining) {
    return;
  }
  launchDraining = true;
  try {
    while (pendingLaunches.length > 0) {
      const current = coreSession;
      if (current === null || quitting) {
        return;
      }
      const profileId = pendingLaunches.shift();
      if (profileId === undefined) {
        break;
      }
      await runLaunchProfile(current, profileId);
    }
  } finally {
    launchDraining = false;
  }
}

function launchCore(): void {
  coreToken = crypto.randomBytes(32).toString('base64url');
  const desktop = desktopLaunchEnv();
  process.env.SBX_STUDIO_DESKTOP_EXE = desktop.exe;
  process.env.SBX_STUDIO_DESKTOP_ARGS = JSON.stringify(desktop.args);
  const resolved = resolveCoreCommand();
  const launchOptions = parseCoreLaunchOptions(process.argv);
  const serveArgs = resolved.includeServeArgs ? buildServeArgs(launchOptions) : [];
  const coreInstance = startCore({
    command: resolved.command,
    args: [...resolved.args, ...serveArgs],
    cwd: resolved.cwd,
    bootstrapToken: coreToken,
    parentPid: process.pid,
  });
  core = coreInstance;

  // Нет исполняемого файла (uv не найден, битая команда): событие 'error'
  // в child — без этой записи падает весь процесс оболочки.
  coreInstance.onError((error) => {
    console.error(`failed to start core: ${error.message}`);
  });

  coreInstance.onReady((ready) => {
    clearReadyTimer();
    coreReady = ready;
    coreSession = createCoreSession({ port: ready.port, bootstrapToken: coreToken });
    console.log(`core ready: port=${ready.port} pid=${ready.pid} version=${ready.version}`);
    const showOnReady = !startHidden;
    startHidden = false;
    const current = currentWindow();
    if (current === null) {
      mainWindow = createWindow(coreUrl(), showOnReady);
    } else {
      void current.loadURL(coreUrl());
    }
    startShellWatchers();
    void drainLaunchQueue();
    // Автозапуск с --hidden без трея: окно показывается, чтобы приложение было доступно.
    if (!showOnReady && startupArgs.hidden && startupArgs.launchProfile === null && tray === null) {
      showMainWindow();
    }
  });

  coreInstance.onExit((code) => {
    clearReadyTimer();
    coreReady = null;
    coreSession = null;
    stopShellWatchers();
    if (quitting) {
      return;
    }
    // Падение ядра: перезапуск один раз и сообщение (NFR-REL-06).
    console.error(`core exited unexpectedly: code=${code}`);
    if (coreInstance.stderrTail().length > 0) {
      console.error('core stderr tail:', coreInstance.stderrTail().join('\n'));
    }
    if (!restarted) {
      restarted = true;
      try {
        showPage('restarting.html#restart');
      } finally {
        // Ядро запускается в любом случае: сбой показа страницы не должен
        // оставить приложение без перезапуска.
        launchCore();
      }
    } else {
      showPage('restarting.html#stopped');
    }
  });

  readyTimer = setTimeout(() => {
    if (coreReady === null) {
      console.error('core did not report ready in time');
      showPage('restarting.html#stopped');
    }
  }, CORE_READY_TIMEOUT_MS);
}

async function shutdown(code: number): Promise<void> {
  if (shutdownStarted) {
    return;
  }
  shutdownStarted = true;
  quitting = true;
  clearReadyTimer();
  stopShellWatchers();
  if (tray !== null) {
    tray.destroy();
    tray = null;
  }
  try {
    const instance = core;
    core = null;
    if (instance !== null) {
      const exited = await instance.stop(CORE_EXIT_TIMEOUT_MS);
      if (!exited) {
        const treeGone = await instance.forceKillTree();
        // Завершение дерева ядра: сирот быть не должно (NFR-REL-07).
        console.log(`core did not exit in time, killed tree; orphans left: ${treeGone ? 'no' : 'yes'}`);
      }
    }
  } finally {
    app.exit(code);
  }
}

// Аргумент --smoke-shot <путь>: снимок окна и выход с кодом 0.
function parseSmokeShotPath(): string | undefined {
  const argv = process.argv;
  for (const arg of argv) {
    if (arg.startsWith('--smoke-shot=')) {
      return arg.slice('--smoke-shot='.length);
    }
  }
  const index = argv.indexOf('--smoke-shot');
  if (index < 0) {
    return undefined;
  }
  if (index + 1 >= argv.length) {
    console.error('--smoke-shot requires a file path');
    app.exit(2);
    return undefined;
  }
  return argv[index + 1];
}

async function runSmokeShot(shotPath: string): Promise<void> {
  // Ждём появления окна (строка готовности ядра или страница ошибки).
  const started = Date.now();
  while (currentWindow() === null && Date.now() - started < CORE_READY_TIMEOUT_MS + 5000) {
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  const current = currentWindow();
  if (current === null) {
    console.error('smoke shot failed: no window');
    await shutdown(1);
    return;
  }
  // Через 2 секунды после окна контент отрисован — снимаем и завершаемся.
  await new Promise((resolve) => setTimeout(resolve, 2000));
  try {
    const image = await current.webContents.capturePage();
    await fs.writeFile(shotPath, image.toPNG());
    console.log(`smoke shot saved: ${shotPath}`);
    await shutdown(0);
  } catch (error) {
    console.error('smoke shot failed:', error);
    await shutdown(1);
  }
}

const hasLock = app.requestSingleInstanceLock();

if (!hasLock) {
  app.quit();
} else {
  app.on('second-instance', (_event, commandLine) => {
    const args = parseShellArgs(commandLine);
    if (args.launchProfile !== null) {
      // Запуск профиля из ярлыка вторым экземпляром: окно не показываем сразу —
      // успех оставляет его скрытым или в трее, неудача откроет страницу операции.
      enqueueLaunch(args.launchProfile);
      return;
    }
    showMainWindow();
  });

  app.on('before-quit', (event) => {
    quitting = true;
    // Выход всегда через shutdown: ядро останавливается без сирот (NFR-REL-07).
    if (!shutdownStarted) {
      event.preventDefault();
      void shutdown(0);
    }
  });

  app.on('window-all-closed', () => {
    // Без окна приложение остаётся в трее, только если включено сворачивание
    // и трей доступен (FR-PRF-10); иначе завершается через before-quit →
    // shutdown, который останавливает ядро без сирот.
    if (quitting || shouldKeepAppInTray(closeToTray, tray !== null)) {
      return;
    }
    app.quit();
  });

  void app.whenReady().then(() => {
    // В собранном приложении стандартное меню не нужно: доступ к DevTools и
    // Reload через меню не оставляем.
    if (app.isPackaged) {
      Menu.setApplicationMenu(null);
    }
    denyPermissions();
    installDialogBridge();
    createTray();
    launchCore();
    const shotPath = parseSmokeShotPath();
    if (shotPath) {
      void runSmokeShot(shotPath);
    }
  });
}
