// Скачивание файла из интерфейса: Blob и временная ссылка. Общая утилита
// для экспортов (sbxenv.yaml, файл профиля, журнал сборки и т. п.).

/** Скачать Blob файлом с заданным именем; ссылка отзывается после клика */
export function downloadBlob(filename: string, blob: Blob): void {
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = filename
  anchor.style.display = 'none'
  document.body.appendChild(anchor)
  anchor.click()
  anchor.remove()
  // Отзыв не в том же такте: синхронный revoke может оборвать скачивание
  // до того, как браузер обработал клик по ссылке
  window.setTimeout(() => {
    URL.revokeObjectURL(url)
  }, 0)
}

/** Скачать текст файлом с заданным именем и типом содержимого */
export function downloadText(
  filename: string,
  text: string,
  mimeType = 'text/plain;charset=utf-8',
): void {
  downloadBlob(filename, new Blob([text], { type: mimeType }))
}
