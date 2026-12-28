// Общий файл типов моста preload; его повторяет интерфейс (web/src/shared/desktop.ts).
export interface SbxDesktopApi {
  /** Версия приложения из package.json. */
  version: string;
  /** Платформа, на которой запущено приложение. */
  platform: string;
  /** Версия Electron, на которой работает оболочка. */
  electronVersion: string;
  /**
   * Системный диалог выбора папки (T-3.11.3, FR-SBX-03, 10.61) — путь к
   * выбранной папке либо null, если диалог закрыт без выбора.
   */
  selectDirectory(options?: { title?: string; defaultPath?: string }): Promise<string | null>;
  /** Показать главное окно приложения (окно прогресса запуска, T-3.13.79). */
  showMainWindow(): void;
  /** Открыть журнал операции в главном окне (окно прогресса запуска, T-3.13.79). */
  openOperationLog(operationId: string): void;
}
