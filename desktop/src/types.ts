// Общий файл типов моста preload; его повторяет интерфейс (web/src/shared/desktop.ts).
export type ShellPageKind = 'starting' | 'restart' | 'stopped' | 'blocked';

/** Действие кнопки страницы состояния ядра. */
export type ShellPageAction = 'retry' | 'close' | 'open-app';

export interface ShellPageButton {
  label: string;
  action: ShellPageAction;
  primary: boolean;
}

/** Состояние страницы состояния ядра (restarting.html). */
export interface ShellPageState {
  kind: ShellPageKind;
  lang: 'ru' | 'en';
  message: string;
  reasonLabel: string | null;
  reason: string | null;
  buttons: ShellPageButton[];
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

/** Слушатель обновлений состояния страницы состояния ядра. */
export type ShellPageListener = (state: ShellPageState) => void;

/** Мост страницы состояния ядра (restarting.html): состояние и действия. */
export interface SbxShellPageApi {
  getState(): Promise<ShellPageState>;
  onState(listener: ShellPageListener): () => void;
  perform(action: ShellPageAction): void;
}

declare global {
  interface Window {
    sbxShellPage?: SbxShellPageApi;
  }
}
