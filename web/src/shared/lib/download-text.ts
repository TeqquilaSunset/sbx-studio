// Скачивание текстового файла из интерфейса: Blob и временная ссылка.
// Общая утилита для экспортов (sbxenv.yaml, файл профиля и т. п.).

/** Скачать текст файлом с заданным именем и типом содержимого */
export function downloadText(
  filename: string,
  text: string,
  mimeType = 'text/plain;charset=utf-8',
): void {
  const blob = new Blob([text], { type: mimeType })
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = filename
  anchor.style.display = 'none'
  document.body.appendChild(anchor)
  anchor.click()
  anchor.remove()
  URL.revokeObjectURL(url)
}
