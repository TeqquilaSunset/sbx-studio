// Точка входа оболочки: одиночный экземпляр, окно, политика безопасности.
import { app, BrowserWindow, session, shell } from 'electron';
import { promises as fs } from 'node:fs';
import * as path from 'node:path';

const WINDOW_WIDTH = 1280;
const WINDOW_HEIGHT = 800;

let mainWindow: BrowserWindow | null = null;

function isExternalUrl(url: string): boolean {
  return url.startsWith('http://') || url.startsWith('https://');
}

// Переходы наружу — только системным браузером (NFR-SEC-06, п. 3).
function denyExternalNavigation(window: BrowserWindow): void {
  window.webContents.setWindowOpenHandler(({ url }) => {
    if (isExternalUrl(url)) {
      void shell.openExternal(url);
    }
    return { action: 'deny' };
  });
  window.webContents.on('will-navigate', (event, url) => {
    if (isExternalUrl(url)) {
      event.preventDefault();
      void shell.openExternal(url);
    }
  });
}

function createWindow(): BrowserWindow {
  const window = new BrowserWindow({
    width: WINDOW_WIDTH,
    height: WINDOW_HEIGHT,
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
  void window.loadFile(path.join(__dirname, 'index.html'));
  return window;
}

// Все запросы разрешений отклоняются (NFR-SEC-06, п. 4).
function denyPermissions(): void {
  session.defaultSession.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
  session.defaultSession.setPermissionCheckHandler(() => false);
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

async function runSmokeShot(window: BrowserWindow, shotPath: string): Promise<void> {
  // Через 2 секунды окно отрисовано — снимаем и завершаемся с кодом 0.
  await new Promise((resolve) => setTimeout(resolve, 2000));
  try {
    const image = await window.webContents.capturePage();
    await fs.writeFile(shotPath, image.toPNG());
    console.log(`smoke shot saved: ${shotPath}`);
    app.exit(0);
  } catch (error) {
    console.error('smoke shot failed:', error);
    app.exit(1);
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

  void app.whenReady().then(async () => {
    denyPermissions();
    const shotPath = parseSmokeShotPath();
    mainWindow = createWindow();
    if (shotPath) {
      await runSmokeShot(mainWindow, shotPath);
    }
  });
}
