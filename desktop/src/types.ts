// Общий файл типов моста preload; его повторяет интерфейс (web/src/shared/desktop.ts).
export type ShellPageKind = 'starting' | 'restart' | 'stopped' | 'blocked';

/** Состояние страницы состояния ядра (restarting.html). */
export interface ShellPageState {
  kind: ShellPageKind;
  lang: 'ru' | 'en';
  message: string;
}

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

/** Мост страницы состояния ядра (restarting.html): состояние и его обновления. */
export interface SbxShellPageApi {
  getState(): Promise<ShellPageState>;
  onState(listener: (state: ShellPageState) => void): () => void;
}

declare global {
  interface Window {
    sbxShellPage?: SbxShellPageApi;
  }
}
