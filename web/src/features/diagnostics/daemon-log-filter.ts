// Разбор строк журнала демона (FR-DIA-03): имена песочниц из живого
// JSON-формата sbx daemon logs и разбиение текста для подсветки найденной
// подстроки. Пустая строка выбора — «Все».

import type { DaemonLogLine } from '@/shared/api/contracts'

/** Значение выбора песочницы «Все» */
export const ALL_SANDBOXES = ''

const SANDBOX_NAME = /^[a-z0-9][a-z0-9._-]*$/i

function addName(names: Set<string>, value: unknown): void {
  if (typeof value === 'string' && SANDBOX_NAME.test(value)) {
    names.add(value)
  }
}

/**
 * Имена песочниц из одной строки. Живой формат — JSON-запись sandboxd:
 * `runtime`, `uri` вида `/sandbox/<имя>/...`, `session`, `name` записей
 * containerd, `refreshed` и `skipped.not_live`. Текстовая запись
 * заглушки вида «sandbox <имя> started» тоже распознаётся.
 */
export function sandboxNamesInLine(text: string): string[] {
  const trimmed = text.trim()
  const names = new Set<string>()
  const maybeJson =
    trimmed.startsWith('{') &&
    (text.includes('"runtime"') ||
      text.includes('"/sandbox/') ||
      text.includes('"session"') ||
      text.includes('"name"') ||
      text.includes('"refreshed"') ||
      text.includes('"not_live"'))
  if (maybeJson) {
    try {
      const parsed: unknown = JSON.parse(trimmed)
      if (parsed && typeof parsed === 'object') {
        const record = parsed as Record<string, unknown>
        addName(names, record.runtime)
        addName(names, record.session)
        if (record.source === 'containerd') addName(names, record.name)
        if (typeof record.uri === 'string') {
          const match = /^\/sandbox\/([^/?#]+)/.exec(record.uri)
          if (match?.[1]) {
            try {
              addName(names, decodeURIComponent(match[1]))
            } catch {
              addName(names, match[1])
            }
          }
        }
        if (Array.isArray(record.refreshed)) {
          for (const item of record.refreshed) addName(names, item)
        }
        if (record.skipped && typeof record.skipped === 'object') {
          const notLive = (record.skipped as Record<string, unknown>).not_live
          if (Array.isArray(notLive)) {
            for (const item of notLive) addName(names, item)
          }
        }
      }
    } catch {
      // Не JSON: ниже пробуем текстовый формат.
    }
    if (names.size > 0) return [...names]
  }
  const match =
    /\bsandbox\s+([a-z0-9][a-z0-9._-]*)\s+(?:started|stopped|created|removed|deleted)\b/i.exec(
      text,
    )
  if (match?.[1]) addName(names, match[1])
  return [...names]
}

/** Все имена песочниц, встречающиеся в загруженных строках */
export function collectSandboxNames(lines: DaemonLogLine[]): string[] {
  const names = new Set<string>()
  for (const line of lines) {
    for (const name of sandboxNamesInLine(line.text)) names.add(name)
  }
  return [...names].sort((a, b) => a.localeCompare(b))
}

export interface HighlightPart {
  text: string
  match: boolean
}

/** Разбиение текста на части с совпадениями подстроки без учёта регистра */
export function splitHighlight(text: string, needle: string): HighlightPart[] {
  if (needle === '') return [{ text, match: false }]
  const lowerText = text.toLowerCase()
  const lowerNeedle = needle.toLowerCase()
  const parts: HighlightPart[] = []
  let start = 0
  let index = lowerText.indexOf(lowerNeedle)
  while (index !== -1) {
    if (index > start) {
      parts.push({ text: text.slice(start, index), match: false })
    }
    parts.push({
      text: text.slice(index, index + lowerNeedle.length),
      match: true,
    })
    start = index + lowerNeedle.length
    index = lowerText.indexOf(lowerNeedle, start)
  }
  if (parts.length === 0) return [{ text, match: false }]
  if (start < text.length) {
    parts.push({ text: text.slice(start), match: false })
  }
  return parts
}
