// Разбор полей формы ключа (FR-SEC-02): хосты и заголовки можно вводить
// через запятую, пробел или с новой строки.

export function splitList(text: string): string[] {
  return text
    .split(/[\s,]+/)
    .map((part) => part.trim())
    .filter((part) => part !== '')
}

export const splitHosts = splitList
export const splitHeaders = splitList

/** Глобальная область ключа: пустая строка или global */
export function isGlobalScope(scope: string): boolean {
  return scope === '' || scope === 'global'
}
