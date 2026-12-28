// Каналы моста оболочки (D-34, 10.61, T-3.13.79): команды окну из страницы
// запуска. Отдельный файл, чтобы в сборку preload не попадала логика
// главного процесса.
export const SHOW_MAIN_WINDOW_CHANNEL = 'shell:show-main-window';
export const OPEN_OPERATION_LOG_CHANNEL = 'shell:open-operation-log';
