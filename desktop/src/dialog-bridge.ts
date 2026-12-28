// Мост системного диалога папки (T-3.11.3, FR-SBX-03, 10.61): единственный
// вызов между интерфейсом и главным процессом. Здесь чистая часть — разбор
// параметров, результат диалога и правило отправителя — чтобы проверять её
// без Electron. Канал — в dialog-channel.ts: его импортирует и preload.

import { SELECT_DIRECTORY_CHANNEL } from './dialog-channel';
import { isShellPageUrl } from './navigation';

export { SELECT_DIRECTORY_CHANNEL };

export interface DirectoryDialogOptions {
  /** Заголовок диалога */
  title?: string;
  /** Папка, на которой диалог открывается */
  defaultPath?: string;
}

/** Предел для строк от интерфейса: заголовок диалога длинче не бывает */
const MAX_TITLE_LENGTH = 200;
/** Предел пути: длиннее в Windows не бывает даже с длинными путями */
const MAX_PATH_LENGTH = 1000;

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
  // Сетевой путь (UNC) не передаётся: диалог проводника по нему ходил бы
  // в сеть от имени главного процесса — сетевые папки открывают в самом диалоге
  const defaultPath = record.defaultPath;
  if (
    typeof defaultPath === 'string' &&
    defaultPath !== '' &&
    defaultPath.length <= MAX_PATH_LENGTH &&
    !/^[\\/]{2}/.test(defaultPath)
  ) {
    options.defaultPath = defaultPath;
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

function isCoreSenderAllowed(
  sender: DialogSender,
  expected: { windowWebContentsIds: readonly number[]; coreOrigin: string | null },
): boolean {
  if (expected.coreOrigin === null) {
    return false;
  }
  if (!expected.windowWebContentsIds.includes(sender.webContentsId)) {
    return false;
  }
  if (sender.isMainFrame !== true) {
    return false;
  }
  return sender.frameUrl !== null && sender.frameUrl.startsWith(expected.coreOrigin);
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
  return isCoreSenderAllowed(sender, {
    windowWebContentsIds: [expected.windowWebContentsId],
    coreOrigin: expected.coreOrigin,
  });
}

/**
 * Команды окну из страницы ядра (показать главное окно, открыть журнал
 * операции): главный фрейм доверенного окна оболочки — главного окна или
 * окна прогресса запуска — на странице ядра.
 */
export function isWindowCommandSenderAllowed(
  sender: DialogSender,
  expected: { windowWebContentsIds: readonly number[]; coreOrigin: string | null },
): boolean {
  return isCoreSenderAllowed(sender, expected);
}

const OPERATION_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const OPERATION_ID_MAX_LENGTH = 128;

/** Идентификатор операции из команды «Открыть журнал операции»; иное — null. */
export function parseOperationId(value: unknown): string | null {
  if (typeof value !== 'string' || value.length === 0 || value.length > OPERATION_ID_MAX_LENGTH) {
    return null;
  }
  return OPERATION_ID_PATTERN.test(value) ? value : null;
}

/**
 * Страница состояния ядра обращается к мосту, только когда это главный фрейм
 * доверенного окна оболочки и адрес — файл каталога сборки оболочки.
 */
export function isShellPageSenderAllowed(
  sender: DialogSender,
  expected: { windowWebContentsIds: readonly number[]; shellDir: string },
): boolean {
  if (!expected.windowWebContentsIds.includes(sender.webContentsId)) {
    return false;
  }
  if (sender.isMainFrame !== true) {
    return false;
  }
  return sender.frameUrl !== null && isShellPageUrl(sender.frameUrl, expected.shellDir);
}
