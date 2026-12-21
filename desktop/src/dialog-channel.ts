// Канал единственного вызова моста (T-3.11.3, 10.61): ipcRenderer.invoke
// в preload ↔ ipcMain.handle в main. Отдельный файл, чтобы в сборку preload
// не попадала логика главного процесса.
export const SELECT_DIRECTORY_CHANNEL = 'dialog:select-directory';
