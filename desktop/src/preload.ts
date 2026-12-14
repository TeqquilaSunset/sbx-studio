// Мост preload: только сведения о приложении, без методов и произвольных вызовов.
import { contextBridge } from 'electron';

import type { SbxDesktopApi } from './types';

// Версия приложения передаётся из main дополнительным аргументом вида --sbx-app-version=<значение>.
function findArg(prefix: string): string | undefined {
  const item = process.argv.find((arg) => arg.startsWith(prefix));
  return item === undefined ? undefined : item.slice(prefix.length);
}

const api: SbxDesktopApi = {
  version: findArg('--sbx-app-version=') ?? '0.0.0',
  platform: process.platform,
  electronVersion: process.versions.electron,
};

contextBridge.exposeInMainWorld('sbxDesktop', api);
