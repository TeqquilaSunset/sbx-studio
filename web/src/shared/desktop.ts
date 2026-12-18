// Мост preload оболочки (desktop/src/types.ts): сведения о приложении.
// В браузере объекта нет — настройки оболочки показываются с пояснением.

export interface SbxDesktopApi {
  /** Версия приложения из package.json. */
  version: string
  /** Платформа, на которой запущено приложение. */
  platform: string
  /** Версия Electron, на которой работает оболочка. */
  electronVersion: string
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
