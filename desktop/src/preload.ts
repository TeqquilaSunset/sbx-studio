// Мост preload: сведения о приложении, системный диалог выбора папки
// (T-3.11.3, 10.61) и команды окну из страницы запуска (T-3.13.79). Для
// страниц состояния ядра (restarting.html, file://) — отдельный мост с
// состоянием и действиями (T-3.13.81/84). Произвольных вызовов нет: один
// канал на операцию, параметры типизированы, отправителя проверяет главный
// процесс.
import { contextBridge, ipcRenderer } from 'electron';

import type {
  SbxDesktopApi,
  SbxShellPageApi,
  ShellPageAction,
  ShellPageState,
} from './types';
import { SELECT_DIRECTORY_CHANNEL } from './dialog-channel';
import {
  NAVIGATE_BACK_CHANNEL,
  NAVIGATE_FORWARD_CHANNEL,
  OPEN_OPERATION_LOG_CHANNEL,
  SHELL_PAGE_ACTION_CHANNEL,
  SHELL_PAGE_STATE_CHANNEL,
  SHELL_PAGE_UPDATED_CHANNEL,
  SHOW_MAIN_WINDOW_CHANNEL,
} from './shell-channels';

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
  showMainWindow: () => {
    ipcRenderer.send(SHOW_MAIN_WINDOW_CHANNEL);
  },
  openOperationLog: (operationId) => {
    ipcRenderer.send(OPEN_OPERATION_LOG_CHANNEL, operationId);
  },
};

contextBridge.exposeInMainWorld('sbxDesktop', api);

// Навигация из окна приложения (T-3.14.23, 10.83): Alt+←/→ и боковые кнопки
// мыши приходят каналами main → preload, странице уходят window-события с теми
// же именами. Событие без detail: из изолированного мира detail не переносится.
function relayNavigationEvent(channel: string): void {
  ipcRenderer.on(channel, () => {
    window.dispatchEvent(new Event(channel));
  });
}
relayNavigationEvent(NAVIGATE_BACK_CHANNEL);
relayNavigationEvent(NAVIGATE_FORWARD_CHANNEL);

// Мост страниц состояния оболочки — только для локальных страниц file://;
// на странице ядра (http://127.0.0.1) он не выставляется.
if (window.location.protocol === 'file:') {
  const shellPage: SbxShellPageApi = {
    getState: () =>
      ipcRenderer.invoke(SHELL_PAGE_STATE_CHANNEL) as Promise<ShellPageState>,
    onState: (listener) => {
      const handler = (_event: unknown, state: ShellPageState) => {
        listener(state);
      };
      ipcRenderer.on(SHELL_PAGE_UPDATED_CHANNEL, handler);
      return () => {
        ipcRenderer.removeListener(SHELL_PAGE_UPDATED_CHANNEL, handler);
      };
    },
    perform: (action: ShellPageAction) => {
      ipcRenderer.send(SHELL_PAGE_ACTION_CHANNEL, action);
    },
  };
  contextBridge.exposeInMainWorld('sbxShellPage', shellPage);
}
