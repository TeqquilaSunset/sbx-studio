// Каналы моста оболочки (D-34, 10.61, T-3.13.79/81/84): команды окну из
// страницы запуска, состояние страницы состояния ядра и её действия.
// Отдельный файл, чтобы в сборку preload не попадала логика главного процесса.
export const SHOW_MAIN_WINDOW_CHANNEL = 'shell:show-main-window';
export const OPEN_OPERATION_LOG_CHANNEL = 'shell:open-operation-log';
export const SHELL_PAGE_STATE_CHANNEL = 'shell-page:state';
export const SHELL_PAGE_UPDATED_CHANNEL = 'shell-page:updated';
export const SHELL_PAGE_ACTION_CHANNEL = 'shell-page:action';
// Навигация из окна приложения (T-3.14.23, 10.83): каналы main → preload;
// preload пересылает их странице window-событиями с теми же именами.
export const NAVIGATE_BACK_CHANNEL = 'sbx:navigate-back';
export const NAVIGATE_FORWARD_CHANNEL = 'sbx:navigate-forward';
