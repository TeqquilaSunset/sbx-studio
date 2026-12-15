// Документ сетевой группы `groups/<имя>.yaml` (5.2.2) — поля как у ядра
// (core/sbx_studio/library/models.py NetworkGroup), camelCase.
// Неизвестные поля ядром запрещены (extra="forbid").

export interface NetworkGroupDocument {
  schema: number
  title: string
  comment?: string | null
  hosts: string[]
  probe?: string | null
}

/** Новый документ группы для формы создания */
export function emptyGroupDocument(title: string): NetworkGroupDocument {
  return {
    schema: 1,
    title,
    hosts: [''],
  }
}

/**
 * Имя файла группы. Ядро имя группы не проверяет, интерфейс требует
 * безопасное имя файла: буквы, цифры, дефисы, длина 2-41 (как у образов).
 */
export function isValidGroupId(id: string): boolean {
  return /^[a-zA-Z0-9-]{2,41}$/.test(id)
}

/** Чистый документ для отправки: пустые строки и пропуски убираются */
export function normalizeGroupDocument(
  document: NetworkGroupDocument,
): NetworkGroupDocument {
  const comment = document.comment?.trim()
  const probe = document.probe?.trim()
  return {
    schema: document.schema,
    title: document.title.trim(),
    ...(comment ? { comment } : { comment: null }),
    hosts: document.hosts.filter((host) => host.trim() !== ''),
    ...(probe ? { probe } : { probe: null }),
  }
}
