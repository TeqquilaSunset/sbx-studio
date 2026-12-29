// Ключи словарей без употребления (T-3.13.117): постоянная сверка повторяет
// инструмент scripts/unused-locale-keys.mjs — ключ, появившийся в ru/en без
// вызова t(), без динамического префикса и без кода ядра, валит тест.
// Использование считается с учётом шаблонных ключей, ns в опциях и
// useTranslation, строковых совпадений с полным ключом, форм числа по
// базовому ключу и кодов, которые ядро отдаёт через messageText/issueText/
// hintText/diagnosticsText. Осознанные исключения — DYNAMIC_PREFIXES и
// EXCEPTIONS в scripts/locale-keys.mjs (у каждого причина и место вызова).

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

import {
  analyzeLocaleKeys,
  baseKey,
  flattenDictionary,
} from '../../scripts/locale-keys.mjs'

const LOCALES_DIR = resolve(process.cwd(), 'src', 'locales')

describe('словари интерфейса не накапливают неиспользуемые ключи (T-3.13.117)', () => {
  const result = analyzeLocaleKeys()

  it('каждый ключ словаря употребляется или явно перечислен в исключениях', () => {
    const problems: string[] = []
    for (const ns of result.namespaces) {
      for (const item of result.remaining.get(ns) ?? []) {
        problems.push(`${ns}: ${item.key}`)
      }
    }
    expect(
      problems,
      `\nКлючи без употребления (удалите синхронно из ru и en либо ` +
        `добавьте динамический префикс/исключение с причиной):\n` +
        problems.join('\n'),
    ).toEqual([])
  })

  it('ru и en паритетны по базовым ключам (формы числа — один ключ)', () => {
    const problems: string[] = []
    for (const ns of result.namespaces) {
      const read = (lang: string): Set<string> => {
        const dictionary = JSON.parse(
          readFileSync(resolve(LOCALES_DIR, lang, `${ns}.json`), 'utf8'),
        ) as Record<string, unknown>
        return new Set(
          [...flattenDictionary(dictionary).keys()].map((key) => baseKey(key)),
        )
      }
      const ru = read('ru')
      const en = read('en')
      for (const key of ru) {
        if (!en.has(key))
          problems.push(`ru/${ns}.json: нет в en ключа «${key}»`)
      }
      for (const key of en) {
        if (!ru.has(key))
          problems.push(`en/${ns}.json: нет в ru ключа «${key}»`)
      }
    }
    expect(problems, `\n${problems.join('\n')}`).toEqual([])
  })
})
