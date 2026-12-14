// Общий файл типов моста preload; позже его переиспользует интерфейс.
export interface SbxDesktopApi {
  /** Версия приложения из package.json. */
  version: string;
  /** Платформа, на которой запущено приложение. */
  platform: string;
  /** Версия Electron, на которой работает оболочка. */
  electronVersion: string;
}

declare global {
  interface Window {
    sbxDesktop?: SbxDesktopApi;
  }
}
