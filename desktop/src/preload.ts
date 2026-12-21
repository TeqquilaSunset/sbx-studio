// Мост preload: сведения о приложении и единственный метод — системный
// диалог выбора папки (T-3.11.3, 10.61). Произвольных вызовов нет: один канал,
// параметры типизированы, отправителя проверяет главный процесс.
import { contextBridge, ipcRenderer } from 'electron';

import type { SbxDesktopApi } from './types';
import { SELECT_DIRECTORY_CHANNEL } from './dialog-channel';

// Версия приложения передаётся из main дополнительным аргументом вида --sbx-app-version=<значение>.
function findArg(prefix: string): string | undefined {
  const item = process.argv.find((arg) => arg.startsWith(prefix));
  return item === undefined ? undefined : item.slice(prefix.length);
}

const api: SbxDesktopApi = {
  version: findArg('--sbx-app-version=') ?? '0.0.0',
  platform: process.platform,
  electronVersion: process.versions.electron,
  selectDirectory: (options) => ipcRenderer.invoke(SELECT_DIRECTORY_CHANNEL, options ?? {}),
};

contextBridge.exposeInMainWorld('sbxDesktop', api);
