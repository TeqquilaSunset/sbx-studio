// Точка входа оболочки: одиночный экземпляр, запуск ядра, окно, трей, выход без сирот.
import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  Menu,
  nativeImage,
  screen,
  session,
  shell,
  Tray,
  type IpcMainEvent,
  type IpcMainInvokeEvent,
  type MenuItemConstructorOptions,
} from 'electron';
import * as crypto from 'node:crypto';
import { existsSync, promises as fs, watch, type FSWatcher } from 'node:fs';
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
  isShellPageSenderAllowed,
  isWindowCommandSenderAllowed,
  parseDirectoryDialogOptions,
  parseOperationId,
  SELECT_DIRECTORY_CHANNEL,
  selectedDirectory,
  type DialogSender,
} from './dialog-bridge';

import {
  isCorePageUrl,
  isExternalUrl,
  isSameDocumentUrl,
  isShellPageUrl,
  shellPageUrl,
} from './navigation';

import {
  hasUnsavedMarker,
  launchStatusPath,
  parseShellArgs,
  shouldCloseToTray,
  shouldKeepAppInTray,
  trayMenuItems,
  type TrayMenuItem,
  type TrayProfile,
} from './shell-options';

import {
  NAVIGATE_BACK_CHANNEL,
  NAVIGATE_FORWARD_CHANNEL,
  OPEN_OPERATION_LOG_CHANNEL,
  SHELL_PAGE_ACTION_CHANNEL,
  SHELL_PAGE_STATE_CHANNEL,
  SHELL_PAGE_UPDATED_CHANNEL,
  SHOW_MAIN_WINDOW_CHANNEL,
} from './shell-channels';
import {
  historyActionFromAppCommand,
  historyActionFromInput,
  type HistoryDirection,
} from './history-keys';

import { launchErrorDetail, resolveShellLanguage, t, type ShellLanguage } from './i18n';
import {
  defaultShellSettings,
  normalizeWindowBounds,
  readCoreCloseToTray,
  readCoreLanguage,
  readShellSettings,
  resolveDataDir,
  resolveWindowBounds,
  writeShellSettings,
  type ShellSettings,
} from './shell-settings';
import {
  buildShellPageState,
  composeStoppedReason,
  parseShellPageAction,
  parseShellPageKind,
} from './shell-page';
import {
  changeZoomLevel,
  zoomActionFromInput,
  zoomFactorForLevel,
  type ZoomAction,
} from './zoom';
import type { ShellPageKind, ShellPageState } from './types';

import { TRAY_ICON_16_PNG_BASE64, TRAY_ICON_32_PNG_BASE64 } from './tray-icon';

const WINDOW_WIDTH = 1280;
const WINDOW_HEIGHT = 800;
const CORE_READY_TIMEOUT_MS = 30_000;
const CORE_EXIT_TIMEOUT_MS = 5_000;
const BOUNDS_SAVE_DEBOUNCE_MS = 400;
const SETTINGS_WATCH_DEBOUNCE_MS = 300;
// Опросы оболочки: настройки (автозапуск, трей), список профилей трея, операция запуска.
const SHELL_SETTINGS_POLL_MS = 10_000;
const PROFILES_POLL_MS = 15_000;
const LAUNCH_POLL_MS = 500;
const LAUNCH_MAX_WAIT_MS = 10 * 60 * 1000;

const startupArgs = parseShellArgs(process.argv);
const dataDir = resolveDataDir(process.argv);

let mainWindow: BrowserWindow | null = null;
let progressWindow: BrowserWindow | null = null;
let shellLanguage: ShellLanguage = 'ru';
// Вид страницы состояния ядра в каждом окне, где она показана.
const shellPageKinds = new Map<number, ShellPageKind>();
type CoreState = 'starting' | 'ready' | 'restarting' | 'stopped';

let core: CoreHandle | null = null;
let coreState: CoreState = 'starting';
// Причина останова ядра для страницы `#stopped` (последние строки вывода).
let stoppedReason: string | null = null;
let coreReady: CoreReady | null = null;
let coreSession: CoreSession | null = null;
let coreToken = '';
let restarted = false;
let quitting = false;
let shutdownStarted = false;
let readyTimer: NodeJS.Timeout | null = null;
const emittedStartupMarks = new Set<string>();

// Собственные настройки оболочки: масштаб окна, границы окна.
let shellSettings: ShellSettings = defaultShellSettings();
let zoomLevel = 0;

// Оболочка: трей, настройка сворачивания, очередь запусков из ярлыка и трея.
let tray: Tray | null = null;
let trayProfiles: TrayProfile[] = [];
let closeToTray = true;
let lastAutostart: boolean | null = null;
let settingsTimer: NodeJS.Timeout | null = null;
let profilesTimer: NodeJS.Timeout | null = null;
let settingsWatcher: FSWatcher | null = null;
let settingsWatchTimer: NodeJS.Timeout | null = null;
let boundsSaveTimer: NodeJS.Timeout | null = null;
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

// Адрес вне источника ядра и вне страниц оболочки: окно остаётся на
// странице состояния, адрес наружу не грузится. В журнале адрес без
// фрагмента: в `#t=<билет>` одноразовый билет.
function blockAndShowError(window: BrowserWindow, url: string, reason: string): void {
  console.error(`${reason}: ${stripUrlFragment(url)}`);
  shellPageKinds.set(window.webContents.id, 'blocked');
  void window.loadURL(shellPageUrl('restarting.html#blocked', __dirname));
  notifyShellPages();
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
  const workAreas = screen.getAllDisplays().map((display) => display.workArea);
  const bounds = resolveWindowBounds(shellSettings.windowBounds, workAreas);
  const window = new BrowserWindow({
    ...(bounds !== null ? bounds : { width: WINDOW_WIDTH, height: WINDOW_HEIGHT }),
    show,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      webviewTag: false,
      zoomFactor: zoomFactorForLevel(zoomLevel),
      additionalArguments: [`--sbx-app-version=${app.getVersion()}`],
    },
  });
  window.once('show', () => markStartup('window-shown'));
  if (window.isVisible()) {
    markStartup('window-shown');
  }
  // Метки dom-ready и first-screen — страница ядра, а не страница состояния
  // запуска: первым экраном считается экран приложения (tools/checks/app_start.py).
  window.webContents.on('dom-ready', () => {
    if (isCorePageUrl(window.webContents.getURL(), __dirname)) {
      markStartup('dom-ready');
    }
  });
  // Масштаб окна (NFR-A11Y-02): клавиши Ctrl/Cmd + =, +, -, 0 и меню трея;
  // уровень действует на текущий документ, поэтому ставится после загрузки.
  window.webContents.on('did-finish-load', () => {
    window.webContents.setZoomLevel(zoomLevel);
    if (isCorePageUrl(window.webContents.getURL(), __dirname)) {
      markStartup('first-screen');
    }
  });
  window.webContents.on('before-input-event', (event, input) => {
    const action = zoomActionFromInput(input);
    if (action !== null) {
      event.preventDefault();
      applyZoom(action);
      return;
    }
    const direction = historyActionFromInput(input);
    if (direction !== null) {
      event.preventDefault();
      sendHistoryNavigation(window, direction);
    }
  });
  // Боковые кнопки мыши (T-3.14.23, 10.83): на Windows — app-command окна,
  // на других ОС — запасной путь BrowserBack/BrowserForward в before-input-event.
  if (process.platform === 'win32') {
    window.on('app-command', (_event, command) => {
      const direction = historyActionFromAppCommand(command);
      if (direction !== null) {
        sendHistoryNavigation(window, direction);
      }
    });
  }
  // Сворачивание в трей (FR-PRF-10): закрытие окна при включённой настройке
  // и доступном трее скрывает окно, а не завершает приложение.
  window.on('resize', () => scheduleBoundsSave(window));
  window.on('move', () => scheduleBoundsSave(window));
  window.on('close', (event) => {
    rememberWindowBounds(window);
    if (shouldCloseToTray(closeToTray, tray !== null, quitting)) {
      event.preventDefault();
      window.hide();
    }
  });
  // В трей окно сворачивается отменой 'close' до событий DOM — вопрос
  // beforeunload о черновиках не появляется; при подтверждённом выходе он
  // закрытию не мешает.
  window.webContents.on('will-prevent-unload', (event) => {
    if (quitting) {
      event.preventDefault();
    }
  });
  // Уничтоженное окно нельзя показывать и загружать в него адрес: сбрасываем
  // ссылку, чтобы трей и перезапуск ядра создали окно заново. Идентификатор
  // страницы запоминается при создании: после closed окно уже уничтожено, и
  // чтение window.webContents бросает «Object has been destroyed».
  const pageId = window.webContents.id;
  window.on('closed', () => {
    shellPageKinds.delete(pageId);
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

function currentProgressWindow(): BrowserWindow | null {
  const current = progressWindow;
  return current === null || current.isDestroyed() ? null : current;
}

function persistShellSettings(): void {
  try {
    writeShellSettings(dataDir, shellSettings);
  } catch (error) {
    console.error(
      `shell settings save failed: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

// Навигация истории из окна приложения (T-3.14.23, 10.83): канал main →
// preload; preload пересылает странице window-событие с тем же именем.
function sendHistoryNavigation(window: BrowserWindow, direction: HistoryDirection): void {
  window.webContents.send(
    direction === 'back' ? NAVIGATE_BACK_CHANNEL : NAVIGATE_FORWARD_CHANNEL,
  );
}

// Масштаб главного окна: шаг 0,5 в пределах уровня −3…+3, запоминается.
function applyZoom(action: ZoomAction): void {
  zoomLevel = changeZoomLevel(zoomLevel, action);
  shellSettings = { ...shellSettings, zoomLevel };
  persistShellSettings();
  const current = currentWindow();
  if (current !== null) {
    current.webContents.setZoomLevel(zoomLevel);
  }
}

// Размер и положение главного окна запоминаются (T-3.13.114): при
// восстановлении окно должно попадать в видимый экран, иначе — умолчания.
function rememberWindowBounds(window: BrowserWindow): void {
  if (window.isDestroyed() || window.isMinimized()) {
    return;
  }
  const bounds = normalizeWindowBounds(window.getNormalBounds());
  if (bounds === null) {
    return;
  }
  const previous = shellSettings.windowBounds;
  if (
    previous !== null &&
    previous.x === bounds.x &&
    previous.y === bounds.y &&
    previous.width === bounds.width &&
    previous.height === bounds.height
  ) {
    return;
  }
  shellSettings = { ...shellSettings, windowBounds: bounds };
  persistShellSettings();
}

function scheduleBoundsSave(window: BrowserWindow): void {
  if (boundsSaveTimer !== null) {
    clearTimeout(boundsSaveTimer);
  }
  boundsSaveTimer = setTimeout(() => {
    boundsSaveTimer = null;
    rememberWindowBounds(window);
  }, BOUNDS_SAVE_DEBOUNCE_MS);
}

// Изменения settings.json ядра применяются сразу (fs.watch с дебаунсом),
// опрос раз в 10 секунд остаётся запасным путём (T-3.13.114).
function ensureSettingsWatcher(): void {
  if (settingsWatcher !== null || !existsSync(dataDir)) {
    return;
  }
  try {
    const watcher = watch(dataDir, (_event, filename) => {
      if (filename !== null && filename.toString() !== 'settings.json') {
        return;
      }
      if (settingsWatchTimer !== null) {
        clearTimeout(settingsWatchTimer);
      }
      settingsWatchTimer = setTimeout(() => {
        settingsWatchTimer = null;
        void refreshShellSettings();
      }, SETTINGS_WATCH_DEBOUNCE_MS);
    });
    watcher.on('error', (error) => {
      console.error(`settings watcher failed: ${error.message}`);
      watcher.close();
      if (settingsWatcher === watcher) {
        settingsWatcher = null;
      }
    });
    settingsWatcher = watcher;
  } catch (error) {
    console.error(
      `settings watch unavailable: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

function stopSettingsWatcher(): void {
  if (settingsWatchTimer !== null) {
    clearTimeout(settingsWatchTimer);
    settingsWatchTimer = null;
  }
  if (settingsWatcher !== null) {
    settingsWatcher.close();
    settingsWatcher = null;
  }
}

function senderOf(event: IpcMainEvent | IpcMainInvokeEvent): DialogSender {
  const frame = event.senderFrame;
  return {
    webContentsId: event.sender.id,
    frameUrl: frame === null ? null : frame.url,
    isMainFrame: frame === null ? null : frame === event.sender.mainFrame,
  };
}

// Доверенные окна оболочки: главное окно и окно прогресса запуска.
function shellWindowWebContentsIds(): number[] {
  const ids: number[] = [];
  const main = currentWindow();
  if (main !== null) {
    ids.push(main.webContents.id);
  }
  const progress = currentProgressWindow();
  if (progress !== null) {
    ids.push(progress.webContents.id);
  }
  return ids;
}

function shellWindowById(id: number): BrowserWindow | null {
  for (const window of [currentWindow(), currentProgressWindow()]) {
    if (window !== null && window.webContents.id === id) {
      return window;
    }
  }
  return null;
}

function shellPageStateFor(id: number): ShellPageState {
  const kind = shellPageKinds.get(id) ?? 'starting';
  return buildShellPageState(shellLanguage, kind, kind === 'stopped' ? stoppedReason : null);
}

// Рассылка состояния страницам состояния ядра: смена языка, вида состояния.
function notifyShellPages(): void {
  for (const id of [...shellPageKinds.keys()]) {
    const window = shellWindowById(id);
    if (window === null) {
      shellPageKinds.delete(id);
      continue;
    }
    window.webContents.send(SHELL_PAGE_UPDATED_CHANNEL, shellPageStateFor(id));
  }
}

// Свежий одноразовый билет по пропуску запуска для новой страницы/окна.
async function freshCoreUrlFor(pagePath: string): Promise<string | null> {
  const ready = coreReady;
  if (ready === null) {
    return null;
  }
  let ticket = ready.ticket;
  const currentSession = coreSession;
  if (currentSession !== null) {
    try {
      ticket = await currentSession.issueTicket();
    } catch (error) {
      console.error(
        `ticket issue failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
  if (coreReady !== ready) {
    return null;
  }
  return `http://127.0.0.1:${ready.port}/${pagePath}#t=${ticket}`;
}

// Загрузка страницы ядра окну со свежим одноразовым билетом (T-3.13.84):
// окно всегда получает новый билет после перезапуска ядра, без ручного
// действия пользователя.
async function loadCorePageInto(window: BrowserWindow, pagePath = ''): Promise<void> {
  const url = await freshCoreUrlFor(pagePath);
  if (url === null || window.isDestroyed()) {
    return;
  }
  shellPageKinds.delete(window.webContents.id);
  if (isSameDocumentUrl(window.webContents.getURL(), url)) {
    // Тот же адрес с новым билетом в фрагменте: Chromium сделал бы переход
    // внутри документа без обмена билета — перезагружаем страницу целиком.
    void window
      .loadURL(url)
      .then(() => {
        if (!window.isDestroyed()) {
          window.webContents.reload();
        }
      })
      .catch((error: unknown) => {
        console.error(
          `core page reload failed: ${error instanceof Error ? error.message : String(error)}`,
        );
      });
    return;
  }
  void window.loadURL(url);
}

// Главное окно со страницей ядра: создаёт окно, если его нет, и загружает
// свежий билет; уже открытое окно переводит на страницу ядра.
async function createMainWindowWithCore(pagePath = '', show = true): Promise<void> {
  const existing = currentWindow();
  if (existing !== null) {
    await loadCorePageInto(existing, pagePath);
    if (show) {
      if (existing.isMinimized()) {
        existing.restore();
      }
      existing.show();
      existing.focus();
    }
    return;
  }
  const url = await freshCoreUrlFor(pagePath);
  if (url === null) {
    showMainWindow();
    return;
  }
  const again = currentWindow();
  if (again !== null) {
    shellPageKinds.delete(again.webContents.id);
    void again.loadURL(url);
    if (show) {
      again.show();
      again.focus();
    }
    return;
  }
  mainWindow = createWindow(url, show);
  shellPageKinds.delete(mainWindow.webContents.id);
}

function showPage(page: string): void {
  const target = shellPageUrl(page, __dirname);
  const kind = parseShellPageKind(page.split('#')[1] ?? '') ?? 'starting';
  const current = currentWindow();
  if (current === null) {
    mainWindow = createWindow(target);
    shellPageKinds.set(mainWindow.webContents.id, kind);
    notifyShellPages();
    return;
  }
  shellPageKinds.set(current.webContents.id, kind);
  void current.loadURL(target);
  notifyShellPages();
}

function shellKindForState(state: CoreState): ShellPageKind {
  if (state === 'restarting') {
    return 'restart';
  }
  if (state === 'stopped') {
    return 'stopped';
  }
  return 'starting';
}

function showMainWindow(): void {
  const current = currentWindow();
  if (current === null) {
    if (coreReady !== null) {
      void createMainWindowWithCore('', true);
      return;
    }
    showPage(`restarting.html#${shellKindForState(coreState)}`);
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
  if (coreReady === null) {
    showMainWindow();
    return;
  }
  const pagePath = `operations/${encodeURIComponent(operationId)}`;
  const current = currentWindow();
  if (current === null) {
    void createMainWindowWithCore(pagePath, true);
    return;
  }
  shellPageKinds.delete(current.webContents.id);
  if (current.isMinimized()) {
    current.restore();
  }
  current.show();
  current.focus();
  void loadCorePageInto(current, pagePath);
}

// Возврат из страницы состояния (`#blocked` и др.): окно получает свежую
// страницу ядра, а если ядро ещё не готово — текущее состояние ядра.
function openAppFromShellPage(window: BrowserWindow | null): void {
  if (window === null || window !== currentWindow()) {
    showMainWindow();
    return;
  }
  if (coreReady !== null) {
    void loadCorePageInto(window, '');
    return;
  }
  showPage(`restarting.html#${shellKindForState(coreState)}`);
}

// Повторный запуск ядра со страницы останова (P2-72): прежний процесс
// гасится без сирот, затем ядро запускается заново как при первом старте.
function retryCore(): void {
  if (quitting) {
    return;
  }
  clearReadyTimer();
  stopShellWatchers();
  coreReady = null;
  coreSession = null;
  const previous = core;
  // Старое ядро больше не влияет на состояние (его события игнорируются).
  core = null;
  coreState = 'starting';
  stoppedReason = null;
  showPage('restarting.html#starting');
  const startFresh = (): void => {
    if (quitting) {
      return;
    }
    restarted = false;
    launchCore();
  };
  if (previous === null) {
    startFresh();
    return;
  }
  void (async () => {
    try {
      const exited = await previous.stop(CORE_EXIT_TIMEOUT_MS);
      if (!exited) {
        await previous.forceKillTree();
      }
    } catch (error) {
      console.error(
        `core stop before retry failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    startFresh();
  })();
}

// Окно прогресса запуска профиля (FR-PRF-09, T-3.13.79): отдельное небольшое
// окно без меню со страницей хода операции; null — создать не удалось.
async function openLaunchProgressWindow(
  profileId: string,
  operationId: string,
): Promise<BrowserWindow | null> {
  const url = await freshCoreUrlFor(launchStatusPath(profileId, operationId));
  if (url === null) {
    return null;
  }
  const existing = currentProgressWindow();
  if (existing !== null) {
    void existing.loadURL(url);
    existing.show();
    return existing;
  }
  try {
    const window = new BrowserWindow({
      width: 520,
      height: 360,
      show: false,
      title: t(shellLanguage, 'progress.title'),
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
    window.removeMenu();
    window.once('ready-to-show', () => {
      if (!window.isDestroyed()) {
        window.show();
      }
    });
    // Идентификатор страницы — до закрытия: после closed окно уничтожено.
    const pageId = window.webContents.id;
    window.on('closed', () => {
      shellPageKinds.delete(pageId);
      if (progressWindow === window) {
        progressWindow = null;
      }
      // Без трея закрытое окно прогресса не должно оставлять приложение без
      // видимого окна (как раньше — главное окно после запуска).
      if (!quitting && tray === null) {
        showMainWindow();
      }
    });
    denyExternalNavigation(window);
    progressWindow = window;
    void window.loadURL(url);
    return window;
  } catch (error) {
    console.error(
      `launch progress window failed: ${error instanceof Error ? error.message : String(error)}`,
    );
    return null;
  }
}

// Разрешены только системные уведомления о входящих разрешениях (T-3.14.28,
// D-72, 10.83); камера, микрофон, геолокация и прочие запросы разрешений
// по-прежнему отклоняются (NFR-SEC-06, п. 4).
function configurePermissions(): void {
  session.defaultSession.setPermissionRequestHandler((_wc, permission, callback) =>
    callback(permission === 'notifications'),
  );
  session.defaultSession.setPermissionCheckHandler(
    (_wc, permission) => permission === 'notifications',
  );
}

// Мост (10.61, D-34, T-3.13.79): системный диалог выбора папки и команды
// окну из страницы запуска. Отправитель проверяется; чужим — отказ.
function installDialogBridge(): void {
  ipcMain.handle(SELECT_DIRECTORY_CHANNEL, async (event, value: unknown) => {
    const window = currentWindow();
    if (window === null) {
      return null;
    }
    const allowed = isDialogSenderAllowed(senderOf(event), {
      windowWebContentsId: window.webContents.id,
      coreOrigin: coreOrigin(),
    });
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
  ipcMain.on(SHOW_MAIN_WINDOW_CHANNEL, (event) => {
    if (
      !isWindowCommandSenderAllowed(senderOf(event), {
        windowWebContentsIds: shellWindowWebContentsIds(),
        coreOrigin: coreOrigin(),
      })
    ) {
      console.error('show main window rejected: sender is not a core page of a shell window');
      return;
    }
    showMainWindow();
  });
  ipcMain.on(OPEN_OPERATION_LOG_CHANNEL, (event, value: unknown) => {
    if (
      !isWindowCommandSenderAllowed(senderOf(event), {
        windowWebContentsIds: shellWindowWebContentsIds(),
        coreOrigin: coreOrigin(),
      })
    ) {
      console.error('open operation log rejected: sender is not a core page of a shell window');
      return;
    }
    const operationId = parseOperationId(value);
    if (operationId === null) {
      console.error('open operation log rejected: invalid operation id');
      return;
    }
    showOperationPage(operationId);
  });
  ipcMain.handle(SHELL_PAGE_STATE_CHANNEL, (event) => {
    if (
      !isShellPageSenderAllowed(senderOf(event), {
        windowWebContentsIds: shellWindowWebContentsIds(),
        shellDir: __dirname,
      })
    ) {
      console.error('shell page state rejected: sender is not a shell page of a shell window');
      return buildShellPageState(shellLanguage, 'starting');
    }
    return shellPageStateFor(event.sender.id);
  });
  ipcMain.on(SHELL_PAGE_ACTION_CHANNEL, (event, value: unknown) => {
    if (
      !isShellPageSenderAllowed(senderOf(event), {
        windowWebContentsIds: shellWindowWebContentsIds(),
        shellDir: __dirname,
      })
    ) {
      console.error('shell page action rejected: sender is not a shell page of a shell window');
      return;
    }
    const action = parseShellPageAction(value);
    if (action === null) {
      console.error('shell page action rejected: unknown action');
      return;
    }
    if (action === 'retry') {
      retryCore();
      return;
    }
    if (action === 'close') {
      app.quit();
      return;
    }
    openAppFromShellPage(shellWindowById(event.sender.id));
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
  ensureSettingsWatcher();
  const nextLanguage = resolveShellLanguage(readCoreLanguage(dataDir), app.getLocale());
  if (nextLanguage !== shellLanguage) {
    shellLanguage = nextLanguage;
    tray?.setToolTip(t(shellLanguage, 'tray.tooltip'));
    notifyShellPages();
  }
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
        return { label: t(shellLanguage, 'tray.open'), click: () => showMainWindow() };
      case 'zoom':
        return {
          label: t(shellLanguage, 'tray.zoom'),
          submenu: [
            { label: t(shellLanguage, 'tray.zoomIn'), click: () => applyZoom('in') },
            { label: t(shellLanguage, 'tray.zoomOut'), click: () => applyZoom('out') },
            { label: t(shellLanguage, 'tray.zoomReset'), click: () => applyZoom('reset') },
          ],
        };
      case 'profile':
        return { label: item.label, click: () => enqueueLaunch(item.id) };
      case 'separator':
        return { type: 'separator' };
      case 'quit':
        return {
          label: t(shellLanguage, 'tray.quit'),
          click: () => {
            void requestQuitFromTray();
          },
        };
    }
  });
}

// Выход из трея: при несохранённых черновиках (заголовок главного окна с
// «●») спрашиваем подтверждение; выходим только по нему (T-3.13.85).
async function requestQuitFromTray(): Promise<void> {
  const current = currentWindow();
  if (current !== null && hasUnsavedMarker(current.webContents.getTitle())) {
    const options = {
      type: 'warning' as const,
      title: t(shellLanguage, 'unsaved.title'),
      message: t(shellLanguage, 'unsaved.message'),
      buttons: [t(shellLanguage, 'unsaved.confirm'), t(shellLanguage, 'unsaved.cancel')],
      defaultId: 1,
      cancelId: 1,
      noLink: true,
    };
    const result = current.isVisible()
      ? await dialog.showMessageBox(current, options)
      : await dialog.showMessageBox(options);
    if (result.response !== 0) {
      return;
    }
  }
  app.quit();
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
    const image = nativeImage.createEmpty();
    image.addRepresentation({
      scaleFactor: 1,
      width: 16,
      height: 16,
      dataURL: `data:image/png;base64,${TRAY_ICON_16_PNG_BASE64}`,
    });
    image.addRepresentation({
      scaleFactor: 2,
      width: 32,
      height: 32,
      dataURL: `data:image/png;base64,${TRAY_ICON_32_PNG_BASE64}`,
    });
    const created = new Tray(image);
    created.setToolTip(t(shellLanguage, 'tray.tooltip'));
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

function showLaunchErrorDialog(profile: string, code: string | null): void {
  const options = {
    type: 'error' as const,
    title: t(shellLanguage, 'launchError.title'),
    message: t(shellLanguage, 'launchError.message', { profile }),
    detail: launchErrorDetail(shellLanguage, code),
  };
  const parent = currentWindow();
  if (parent !== null) {
    void dialog.showMessageBox(parent, options);
  } else {
    void dialog.showMessageBox(options);
  }
}

// Имя профиля для сообщения об ошибке запуска: из списка трея или ядра.
async function profileDisplayName(current: CoreSession, profileId: string): Promise<string> {
  const known = trayProfiles.find((profile) => profile.id === profileId);
  if (known !== undefined) {
    return known.title;
  }
  try {
    const profiles = await current.listProfiles();
    const found = profiles.find((profile) => profile.id === profileId);
    if (found !== undefined) {
      return found.title;
    }
  } catch (error) {
    console.error(
      `profile lookup failed: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  return profileId;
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
// страницу операции; ошибка запроса — окно и сообщение о причине
// (подробности — в журнале оболочки).
async function runLaunchProfile(current: CoreSession, profileId: string): Promise<void> {
  let progress: BrowserWindow | null = null;
  try {
    const operationId = await current.launchProfile(profileId);
    console.log(`profile launch started: ${profileId} -> ${operationId}`);
    progress = await openLaunchProgressWindow(profileId, operationId);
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
    // Окно прогресса остаётся открытым на причине неудачи (T-3.13.79);
    // без окна прогресса — прежний путь: главное окно со страницей операции.
    if (progress !== null && !progress.isDestroyed()) {
      return;
    }
    showOperationPage(operationId);
  } catch (error) {
    if (quitting) {
      return;
    }
    if (progress !== null && !progress.isDestroyed()) {
      progress.close();
    }
    showMainWindow();
    const code = error instanceof CoreRequestError ? error.code : null;
    const technical = error instanceof Error ? error.message : String(error);
    console.error(
      `profile launch failed: ${profileId}: ${code === null ? technical : `${code} (${technical})`}`,
    );
    const profileName = await profileDisplayName(current, profileId);
    showLaunchErrorDialog(profileName, code);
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
    if (core !== coreInstance) {
      return;
    }
    clearReadyTimer();
    coreReady = ready;
    coreState = 'ready';
    stoppedReason = null;
    coreSession = createCoreSession({ port: ready.port, bootstrapToken: coreToken });
    console.log(`core ready: port=${ready.port} pid=${ready.pid} version=${ready.version}`);
    const showOnReady = !startHidden;
    startHidden = false;
    // Окно всегда получает свежий билет после готовности ядра (T-3.13.84):
    // перезагрузка адреса с новым билетом без ручного действия. Скрытое в
    // трее окно остаётся скрытым — видимость при перезапуске не меняется.
    const current = currentWindow();
    if (current === null) {
      void createMainWindowWithCore('', showOnReady);
    } else {
      void loadCorePageInto(current, '');
    }
    startShellWatchers();
    void drainLaunchQueue();
    // Автозапуск с --hidden без трея: окно показывается, чтобы приложение было доступно.
    if (!showOnReady && startupArgs.hidden && startupArgs.launchProfile === null && tray === null) {
      showMainWindow();
    }
  });

  coreInstance.onExit((code) => {
    if (core !== coreInstance) {
      return;
    }
    clearReadyTimer();
    coreReady = null;
    coreSession = null;
    stopShellWatchers();
    if (quitting) {
      return;
    }
    // Падение ядра: перезапуск один раз и сообщение (NFR-REL-06).
    console.error(`core exited unexpectedly: code=${code}`);
    const tail = coreInstance.stderrTail();
    if (tail.length > 0) {
      console.error('core stderr tail:', tail.join('\n'));
    }
    if (!restarted) {
      restarted = true;
      coreState = 'restarting';
      stoppedReason = null;
      try {
        showPage('restarting.html#restart');
      } finally {
        // Ядро запускается в любом случае: сбой показа страницы не должен
        // оставить приложение без перезапуска.
        launchCore();
      }
    } else {
      coreState = 'stopped';
      stoppedReason = composeStoppedReason(shellLanguage, tail, { exitCode: code });
      showPage('restarting.html#stopped');
    }
  });

  readyTimer = setTimeout(() => {
    if (coreReady === null && core === coreInstance) {
      console.error('core did not report ready in time');
      coreState = 'stopped';
      stoppedReason = composeStoppedReason(shellLanguage, coreInstance.stderrTail(), {
        timedOut: true,
        timeoutSeconds: Math.round(CORE_READY_TIMEOUT_MS / 1000),
      });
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
  stopSettingsWatcher();
  if (boundsSaveTimer !== null) {
    clearTimeout(boundsSaveTimer);
    boundsSaveTimer = null;
  }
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
    shellLanguage = resolveShellLanguage(readCoreLanguage(dataDir), app.getLocale());
    shellSettings = readShellSettings(dataDir);
    zoomLevel = shellSettings.zoomLevel;
    // Сворачивание в трей известно до первого окна: значение из settings.json
    // ядра. Иначе окно, закрытое на странице запуска — до готовности ядра,
    // уходило бы в трей вопреки выключенной настройке.
    closeToTray = readCoreCloseToTray(dataDir) ?? true;
    ensureSettingsWatcher();
    // Windows: AUMID приложения (совпадает с appId сборки, electron-builder.yml)
    // — без него системные уведомления окна не показываются (T-3.14.28, 10.83).
    if (process.platform === 'win32') {
      app.setAppUserModelId('sbx-studio');
    }
    configurePermissions();
    installDialogBridge();
    createTray();
    // Первый старт: окно с «Запуск sbx-studio…» показывается сразу, до
    // готовности ядра (P2-71); `#restart` — только после действительного падения.
    coreState = 'starting';
    const startingPage = shellPageUrl('restarting.html#starting', __dirname);
    mainWindow = createWindow(startingPage, !startHidden);
    shellPageKinds.set(mainWindow.webContents.id, 'starting');
    notifyShellPages();
    launchCore();
    const shotPath = parseSmokeShotPath();
    if (shotPath) {
      void runSmokeShot(shotPath);
    }
  });
}
