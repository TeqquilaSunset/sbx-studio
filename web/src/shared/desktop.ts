// Мост preload оболочки (desktop/src/types.ts): сведения о приложении и
// системный диалог выбора папки (10.61). В браузере объекта нет — настройки
// оболочки показываются с пояснением, папку выбирает свой диалог.

export interface DirectoryDialogOptions {
  /** Заголовок диалога */
  title?: string
  /** Папка, на которой диалог открывается */
  defaultPath?: string
}

export interface SbxDesktopApi {
  /** Версия приложения из package.json. */
  version: string
  /** Платформа, на которой запущено приложение. */
  platform: string
  /** Версия Electron, на которой работает оболочка. */
  electronVersion: string
  /** Системный диалог выбора папки: путь либо null — закрыт без выбора.
   *  Метод необязательный: у сборок оболочки до 10.61 его нет */
  selectDirectory?(options?: DirectoryDialogOptions): Promise<string | null>
  /** Показать главное окно приложения (окно прогресса запуска, T-3.13.79) */
  showMainWindow?(): void
  /** Открыть журнал операции в главном окне (окно прогресса запуска) */
  openOperationLog?(operationId: string): void
}

declare global {
  interface Window {
    sbxDesktop?: SbxDesktopApi
  }
}

/** true — интерфейс открыт в приложении для рабочего стола (Electron). */
export function isDesktopApp(): boolean {
  return typeof window !== 'undefined' && window.sbxDesktop !== undefined
}

/** true — папку можно выбрать системным диалогом (окно приложения с мостом 10.61) */
export function hasSystemFolderPicker(): boolean {
  const bridge = typeof window !== 'undefined' ? window.sbxDesktop : undefined
  return typeof bridge?.selectDirectory === 'function'
}

/** Вызов системного диалога папки; undefined — он недоступен (вкладка
 *  браузера или старая сборка оболочки), тогда выбирает свой диалог */
export function pickSystemFolder(
  options?: DirectoryDialogOptions,
): Promise<string | null> | undefined {
  const select =
    typeof window !== 'undefined'
      ? window.sbxDesktop?.selectDirectory
      : undefined
  return typeof select === 'function' ? select(options) : undefined
}

/** Показать главное окно из окна прогресса запуска; false — моста нет */
export function showMainWindow(): boolean {
  const show =
    typeof window !== 'undefined'
      ? window.sbxDesktop?.showMainWindow
      : undefined
  if (typeof show !== 'function') return false
  show()
  return true
}

/** Открыть журнал операции в главном окне; false — моста нет */
export function openOperationLog(operationId: string): boolean {
  const open =
    typeof window !== 'undefined'
      ? window.sbxDesktop?.openOperationLog
      : undefined
  if (typeof open !== 'function') return false
  open(operationId)
  return true
}
