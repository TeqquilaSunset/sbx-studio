// Общий файл типов моста preload; его повторяет интерфейс (web/src/shared/desktop.ts).
export interface SbxDesktopApi {
  /** Версия приложения из package.json. */
  version: string;
  /** Платформа, на которой запущено приложение. */
  platform: string;
  /** Версия Electron, на которой работает оболочка. */
  electronVersion: string;
  /**
   * Системный диалог выбора папки (T-3.11.3, FR-SBX-03, 10.61) — единственный
   * метод моста: путь к выбранной папке либо null, если диалог закрыт без выбора.
   */
  selectDirectory(options?: { title?: string; defaultPath?: string }): Promise<string | null>;
}
