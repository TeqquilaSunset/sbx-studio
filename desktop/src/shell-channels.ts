// Каналы моста оболочки (D-34, 10.61, T-3.13.79/81): команды окну из
// страницы запуска и состояние страницы состояния ядра. Отдельный файл,
// чтобы в сборку preload не попадала логика главного процесса.
export const SHOW_MAIN_WINDOW_CHANNEL = 'shell:show-main-window';
export const OPEN_OPERATION_LOG_CHANNEL = 'shell:open-operation-log';
export const SHELL_PAGE_STATE_CHANNEL = 'shell-page:state';
export const SHELL_PAGE_UPDATED_CHANNEL = 'shell-page:updated';
