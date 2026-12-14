// Точка входа оболочки: одиночный экземпляр, запуск ядра, окно, выход без сирот.
import { app, BrowserWindow, session, shell } from 'electron';
import * as crypto from 'node:crypto';
import { promises as fs } from 'node:fs';
import * as path from 'node:path';

import { splitCommandLine, startCore, type CoreHandle, type CoreReady } from './core';

const WINDOW_WIDTH = 1280;
const WINDOW_HEIGHT = 800;
const CORE_READY_TIMEOUT_MS = 30_000;
const CORE_EXIT_TIMEOUT_MS = 5_000;

let mainWindow: BrowserWindow | null = null;
let core: CoreHandle | null = null;
let coreReady: CoreReady | null = null;
let coreToken = '';
let restarted = false;
let quitting = false;
let shutdownStarted = false;
let readyTimer: NodeJS.Timeout | null = null;

function isExternalUrl(url: string): boolean {
  return url.startsWith('http://') || url.startsWith('https://');
}

// Разрешён только источник ядра и локальные страницы оболочки; остальное
// наружу — системным браузером (NFR-SEC-06, п. 3).
function denyExternalNavigation(window: BrowserWindow): void {
  window.webContents.setWindowOpenHandler(({ url }) => {
    if (isExternalUrl(url)) {
      void shell.openExternal(url);
    }
    return { action: 'deny' };
  });
  window.webContents.on('will-navigate', (event, url) => {
    const allowed = coreOrigin() !== null && url.startsWith(coreOrigin() as string);
    const local = url.startsWith('file://');
    if (allowed || local) {
      return;
    }
    event.preventDefault();
    if (isExternalUrl(url)) {
      void shell.openExternal(url);
    }
  });
}

function coreOrigin(): string | null {
  return coreReady === null ? null : `http://127.0.0.1:${coreReady.port}/`;
}

function coreUrl(): string {
  return `${coreOrigin()}#t=${coreReady?.ticket ?? ''}`;
}

function createWindow(target: string): BrowserWindow {
  const window = new BrowserWindow({
    width: WINDOW_WIDTH,
    height: WINDOW_HEIGHT,
    show: true,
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
  denyExternalNavigation(window);
  void window.loadURL(target);
  return window;
}

function showPage(page: string): void {
  if (mainWindow === null) {
    mainWindow = createWindow(`file://${path.join(__dirname, page)}`);
    return;
  }
  void mainWindow.loadURL(`file://${path.join(__dirname, page)}`);
}

// Все запросы разрешений отклоняются (NFR-SEC-06, п. 4).
function denyPermissions(): void {
  session.defaultSession.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
  session.defaultSession.setPermissionCheckHandler(() => false);
}

/** Команда запуска ядра: окружение, ресурсы сборки или uv в разработке. */
function resolveCoreCommand(): { command: string; args: string[]; cwd?: string } {
  const envCommand = process.env.SBX_STUDIO_CORE_CMD?.trim();
  if (envCommand !== undefined && envCommand.length > 0) {
    const parts = splitCommandLine(envCommand);
    // Команда может уже содержать serve с аргументами — тогда не добавляем свои.
    const hasServe = parts.slice(1).some((part) => part === 'serve');
    return { command: parts[0] ?? '', args: hasServe ? [] : parts.slice(1) };
  }
  if (app.isPackaged) {
    return {
      command: path.join(process.resourcesPath, 'core', 'sbx-studio-core.exe'),
      args: [],
    };
  }
  // Разработка: ядро из соседнего каталога core/ через uv.
  return {
    command: 'uv',
    args: ['run', 'sbx-studio'],
    cwd: path.resolve(__dirname, '..', '..', 'core'),
  };
}

function clearReadyTimer(): void {
  if (readyTimer !== null) {
    clearTimeout(readyTimer);
    readyTimer = null;
  }
}

function launchCore(): void {
  coreToken = crypto.randomBytes(32).toString('base64url');
  const resolved = resolveCoreCommand();
  const coreInstance = startCore({
    command: resolved.command,
    args: [
      ...resolved.args,
      'serve',
      '--host',
      '127.0.0.1',
      '--port',
      '0',
      '--parent-pid',
      String(process.pid),
    ],
    cwd: resolved.cwd,
    bootstrapToken: coreToken,
    parentPid: process.pid,
  });
  core = coreInstance;

  coreInstance.onReady((ready) => {
    clearReadyTimer();
    coreReady = ready;
    console.log(`core ready: port=${ready.port} pid=${ready.pid} version=${ready.version}`);
    if (mainWindow === null) {
      mainWindow = createWindow(coreUrl());
    } else {
      void mainWindow.loadURL(coreUrl());
    }
  });

  coreInstance.onExit((code) => {
    clearReadyTimer();
    coreReady = null;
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
      showPage('restarting.html#restart');
      launchCore();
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
  while (mainWindow === null && Date.now() - started < CORE_READY_TIMEOUT_MS + 5000) {
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  if (mainWindow === null) {
    console.error('smoke shot failed: no window');
    await shutdown(1);
    return;
  }
  // Через 2 секунды после окна контент отрисован — снимаем и завершаемся.
  await new Promise((resolve) => setTimeout(resolve, 2000));
  try {
    const image = await mainWindow.webContents.capturePage();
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
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) {
        mainWindow.restore();
      }
      mainWindow.show();
      mainWindow.focus();
    }
  });

  app.on('before-quit', (event) => {
    // Выход всегда через shutdown: ядро останавливается без сирот (NFR-REL-07).
    if (!shutdownStarted) {
      event.preventDefault();
      void shutdown(0);
    }
  });

  app.on('window-all-closed', () => {
    app.quit();
  });

  void app.whenReady().then(() => {
    denyPermissions();
    launchCore();
    const shotPath = parseSmokeShotPath();
    if (shotPath) {
      void runSmokeShot(shotPath);
    }
  });
}
