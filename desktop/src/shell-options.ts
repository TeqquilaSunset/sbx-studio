// Разбор аргументов оболочки, правило сворачивания в трей и меню трея.
// Модуль без Electron: чистые функции, проверяются модульными тестами.

export interface ShellLaunchOptions {
  /** Идентификатор профиля из `--launch-profile=<id>` или `--launch-profile <id>`. */
  launchProfile: string | null;
  /** `--hidden`: окно при старте не показывается (автозапуск с системой). */
  hidden: boolean;
}

/** Адрес страницы хода запуска профиля для окна прогресса (T-3.13.79). */
export function launchStatusPath(profileId: string, operationId: string): string {
  return `launch-status?profile=${encodeURIComponent(profileId)}&operation=${encodeURIComponent(operationId)}`;
}

export function parseShellArgs(argv: readonly string[]): ShellLaunchOptions {
  let launchProfile: string | null = null;
  let hidden = false;
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--hidden') {
      hidden = true;
    } else if (arg === '--launch-profile') {
      const value = argv[index + 1];
      if (value !== undefined && value !== '' && !value.startsWith('--')) {
        launchProfile = value;
        index += 1;
      }
    } else if (arg.startsWith('--launch-profile=')) {
      const value = arg.slice('--launch-profile='.length);
      if (value !== '') {
        launchProfile = value;
      }
    }
  }
  return { launchProfile, hidden };
}

/** Приложение остаётся в трее без окна: сворачивание включено и трей есть. */
export function shouldKeepAppInTray(
  closeToTray: boolean,
  trayAvailable: boolean,
): boolean {
  return closeToTray && trayAvailable;
}

export function shouldCloseToTray(
  closeToTray: boolean,
  trayAvailable: boolean,
  quitting: boolean,
): boolean {
  return shouldKeepAppInTray(closeToTray, trayAvailable) && !quitting;
}

/** Заголовок окна с признаком несохранённых изменений: «●» в начале (D-51). */
export function hasUnsavedMarker(title: string): boolean {
  return title.trimStart().startsWith('●');
}

export interface TrayProfile {
  id: string;
  title: string;
}

export type TrayMenuItem =
  | { kind: 'open' }
  | { kind: 'zoom' }
  | { kind: 'profile'; id: string; label: string }
  | { kind: 'separator' }
  | { kind: 'quit' };

/** Пункты меню трея: открыть окно, масштаб, список профилей, выход. */
export function trayMenuItems(profiles: readonly TrayProfile[]): TrayMenuItem[] {
  const items: TrayMenuItem[] = [{ kind: 'open' }, { kind: 'zoom' }];
  if (profiles.length > 0) {
    items.push({ kind: 'separator' });
    for (const profile of profiles) {
      const title = profile.title.trim();
      items.push({
        kind: 'profile',
        id: profile.id,
        label: title !== '' ? title : profile.id,
      });
    }
  }
  items.push({ kind: 'separator' }, { kind: 'quit' });
  return items;
}
