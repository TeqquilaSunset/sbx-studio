// Тексты оболочки на двух языках (NFR-L10N-01): меню трея, окно прогресса
// запуска, страницы состояния ядра, диалоги. Модуль без Electron: чистые
// функции, проверяются модульными тестами.

/** Язык оболочки: русский или английский. */
export type ShellLanguage = 'ru' | 'en';

/** Значение ключа `language` в settings.json ядра. */
export type AppLanguageSetting = 'auto' | 'ru' | 'en';

export type ShellMessageKey = keyof typeof RU;

export type ShellMessageParams = Record<string, string | number>;

const RU = {
  'tray.tooltip': 'sbx-studio',
  'tray.open': 'Открыть sbx-studio',
  'tray.quit': 'Выход',
  'tray.zoom': 'Масштаб',
  'tray.zoomIn': 'Увеличить',
  'tray.zoomOut': 'Уменьшить',
  'tray.zoomReset': 'Сбросить',
  'progress.title': 'Запуск sbx-studio',
  'launchError.title': 'Не удалось запустить профиль',
  'launchError.message': 'Профиль «{{profile}}» не запущен.',
  'launchError.detail': 'Код ошибки: {{code}}',
  'unsaved.title': 'Несохранённые изменения',
  'unsaved.message': 'Есть несохранённые изменения. Выйти без сохранения?',
  'unsaved.confirm': 'Выйти без сохранения',
  'unsaved.cancel': 'Отмена',
  'page.starting': 'Запуск sbx-studio…',
  'page.restart': 'Ядро перезапускается',
  'page.stopped': 'Ядро остановлено',
  'page.stoppedReasonLabel': 'Последние строки вывода ядра:',
  'page.stoppedTimeout': 'Ядро не сообщило о готовности за {{seconds}} с.',
  'page.stoppedExitCode': 'Код выхода ядра: {{code}}',
  'page.blocked': 'Переход на чужой адрес заблокирован.',
  'page.retry': 'Повторить',
  'page.close': 'Закрыть',
  'page.openApp': 'Открыть приложение',
} as const;

const EN: Record<ShellMessageKey, string> = {
  'tray.tooltip': 'sbx-studio',
  'tray.open': 'Open sbx-studio',
  'tray.quit': 'Quit',
  'tray.zoom': 'Zoom',
  'tray.zoomIn': 'Zoom In',
  'tray.zoomOut': 'Zoom Out',
  'tray.zoomReset': 'Reset Zoom',
  'progress.title': 'Launching sbx-studio',
  'launchError.title': 'Could not launch the profile',
  'launchError.message': 'Profile “{{profile}}” was not launched.',
  'launchError.detail': 'Error code: {{code}}',
  'unsaved.title': 'Unsaved changes',
  'unsaved.message': 'There are unsaved changes. Quit without saving?',
  'unsaved.confirm': 'Quit without saving',
  'unsaved.cancel': 'Cancel',
  'page.starting': 'Starting sbx-studio…',
  'page.restart': 'The core is restarting',
  'page.stopped': 'The core is stopped',
  'page.stoppedReasonLabel': 'Last lines of core output:',
  'page.stoppedTimeout': 'The core did not report ready within {{seconds}} s.',
  'page.stoppedExitCode': 'Core exit code: {{code}}',
  'page.blocked': 'Navigation to a foreign address was blocked.',
  'page.retry': 'Retry',
  'page.close': 'Close',
  'page.openApp': 'Open the application',
};

export const SHELL_MESSAGES: Record<ShellLanguage, Record<ShellMessageKey, string>> = {
  ru: RU,
  en: EN,
};

/** Текст по ключу и языку; параметры подставляются в `{{имя}}`. */
export function t(
  lang: ShellLanguage,
  key: ShellMessageKey,
  params?: ShellMessageParams,
): string {
  const template = SHELL_MESSAGES[lang][key];
  if (params === undefined) {
    return template;
  }
  return template.replace(/\{\{(\w+)\}\}/g, (match, name: string) => {
    const value = params[name];
    return value === undefined ? match : String(value);
  });
}

/**
 * Язык оболочки: явный выбор `ru`/`en` из настроек приложения (settings.json
 * ядра) побеждает; `auto`, отсутствие или нечитаемое значение — язык
 * операционной системы (`app.getLocale()`), русский при начале с `ru`, иначе
 * английский.
 */
export function resolveShellLanguage(setting: unknown, locale: string): ShellLanguage {
  if (setting === 'ru' || setting === 'en') {
    return setting;
  }
  return locale.trim().toLowerCase().startsWith('ru') ? 'ru' : 'en';
}

/** Язык из значения поля `language` файла настроек ядра; иное — null. */
export function parseAppLanguage(value: unknown): AppLanguageSetting | null {
  return value === 'auto' || value === 'ru' || value === 'en' ? value : null;
}
