// Мост системного диалога папки (T-3.11.3, FR-SBX-03, 10.61): единственный
// вызов между интерфейсом и главным процессом. Здесь чистая часть — разбор
// параметров, результат диалога и правило отправителя — чтобы проверять её
// без Electron. Канал — в dialog-channel.ts: его импортирует и preload.

import { SELECT_DIRECTORY_CHANNEL } from './dialog-channel';

export { SELECT_DIRECTORY_CHANNEL };

export interface DirectoryDialogOptions {
  /** Заголовок диалога */
  title?: string;
  /** Папка, на которой диалог открывается */
  defaultPath?: string;
}

/** Предел для строк от интерфейса: заголовок диалога длинче не бывает */
const MAX_TITLE_LENGTH = 200;

/** Параметры от интерфейса: только известные строки, остальное отбрасывается. */
export function parseDirectoryDialogOptions(value: unknown): DirectoryDialogOptions {
  if (value === null || typeof value !== 'object') {
    return {};
  }
  const record = value as Record<string, unknown>;
  const options: DirectoryDialogOptions = {};
  if (typeof record.title === 'string' && record.title !== '') {
    options.title = record.title.slice(0, MAX_TITLE_LENGTH);
  }
  if (typeof record.defaultPath === 'string' && record.defaultPath !== '') {
    options.defaultPath = record.defaultPath;
  }
  return options;
}

/** Результат диалога: путь к выбранной папке либо null — закрыт без выбора. */
export function selectedDirectory(canceled: boolean, filePaths: string[]): string | null {
  if (canceled || filePaths.length === 0) {
    return null;
  }
  return filePaths[0] ?? null;
}

export interface DialogSender {
  /** webContents отправителя */
  webContentsId: number;
  /** Адрес фрейма отправителя; null — фрейм уже уничтожен */
  frameUrl: string | null;
  /** Отправитель — главный фрейм своего webContents */
  isMainFrame: boolean | null;
}

/**
 * Отправителю вызова диалога можно ответить только тогда, когда это главное
 * окно на странице ядра: тот же webContents, главный фрейм, адрес в источнике
 * ядра. Страницам состояния оболочки и дочерним фреймам мост недоступен.
 */
export function isDialogSenderAllowed(
  sender: DialogSender,
  expected: { windowWebContentsId: number; coreOrigin: string | null },
): boolean {
  if (expected.coreOrigin === null) {
    return false;
  }
  if (sender.webContentsId !== expected.windowWebContentsId) {
    return false;
  }
  if (sender.isMainFrame !== true) {
    return false;
  }
  return sender.frameUrl !== null && sender.frameUrl.startsWith(expected.coreOrigin);
}
