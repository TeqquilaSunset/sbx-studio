// Генерация исходника YAML для мира-заглушки: форме нужен исходник одним
// документом с номерами строк. Настоящее ядро хранит YAML само
// (GET /library/files/source); заглушке приходится собирать текст из документа.

import { stringify } from 'yaml'

type Json = Record<string, unknown>

/** YAML-текст документа: плоский блок, без переноса длинных строк */
export function documentToYaml(document: Json): string {
  return stringify(document, {
    lineWidth: 0,
    minContentWidth: 0,
  })
}

/**
 * Номер строки значения в YAML-тексте (с 1) или null. Ищет подстроку —
 * значения в выводе могут быть в кавычках, поэтому ищем без них.
 */
export function lineOfValue(source: string, value: string): number | null {
  if (value === '') return null
  const lines = source.split('\n')
  const index = lines.findIndex((line) => line.includes(value))
  return index === -1 ? null : index + 1
}

/** Номер строки ключа второго уровня вида `network.allow` (с 1) или null */
export function lineOfKey(source: string, key: string): number | null {
  const lines = source.split('\n')
  const index = lines.findIndex((line) => line.trimStart().startsWith(key))
  return index === -1 ? null : index + 1
}
