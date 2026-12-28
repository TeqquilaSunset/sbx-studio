// Сверка «коды ядра ⊆ словари интерфейса» (NFR-L10N-02): тест находит в
// исходниках ядра строковые литералы в позициях кодов сообщений (ErrorBody,
// Localized, _error_body, ошибки API, Issue, правила каталога, константы) и
// проверяет, что каждый код переведён в словарях ru и en. Пространство-приёмник —
// по префиксу кода; common — запасной слой, где переведены ВСЕ коды ядра
// (issueText и messageText ищут в нём последними).
// Новый код в ядре без перевода — тест падает.

import { readFileSync, readdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

// Ядро лежит рядом с web/ в репозитории; тесты идут с cwd = web/
const CORE_DIR = resolve(process.cwd(), '..', 'core', 'sbx_studio')
const LOCALES_DIR = resolve(process.cwd(), 'src', 'locales')

/** Все .py исходники пакета ядра (без тестов) */
function pythonSources(dir: string): string[] {
  const found: string[] = []
  for (const name of readdirSync(dir, { withFileTypes: true })) {
    const full = resolve(dir, name.name)
    if (name.isDirectory()) {
      found.push(...pythonSources(full))
    } else if (name.name.endsWith('.py')) {
      found.push(full)
    }
  }
  return found
}

// Код сообщения: литерал в позиции кода (10.9). Позиции:
// code="…", _error_body("…", ApiError(<статус>, "…", not_found/conflict/…("…",
// второй аргумент rules.add(f"…", "…"), значения словаря _HTTP_CODES,
// .fail("…"), SbxError("…", константа кода ошибки (…_CODE = "…").
const CODE_PATTERNS = [
  /code\s*=\s*"([a-z][a-z0-9_]*(?:\.[a-z0-9_]+)+)"/g,
  /_error_body\(\s*"([a-z][a-z0-9_]*(?:\.[a-z0-9_]+)+)"/g,
  /ApiError\(\s*\d+\s*,\s*"([a-z][a-z0-9_]*(?:\.[a-z0-9_]+)+)"/g,
  /(?:not_found|conflict|bad_request|unauthorized|forbidden)\(\s*"([a-z][a-z0-9_]*(?:\.[a-z0-9_]+)+)"/g,
  /\.add\(\s*[^,()]*,\s*f?"([a-z][a-z0-9_]*(?:\.[a-z0-9_]+)+)"/g,
  /40[45]:\s*"([a-z][a-z0-9_]*(?:\.[a-z0-9_]+)+)"/g,
  /\.fail\(\s*"([a-z][a-z0-9_]*(?:\.[a-z0-9_]+)+)"/g,
  /SbxError\(\s*"([a-z][a-z0-9_]*(?:\.[a-z0-9_]+)+)"/g,
  /[A-Z][A-Z0-9_]*_CODE\s*=\s*"([a-z][a-z0-9_]*(?:\.[a-z0-9_]+)+)"/g,
  // Коды шагов рендера: таблица заголовков в operations.py хранит их значениями
  /"(step\.[a-z][a-z0-9_.]+)"/g,
]

// Коды подсказок — элементы списка hints=[…]; списки бывают многострочными
const HINT_LIST = /hints=\[([^\]]*)\]/g
const LITERAL = /"([a-z][a-z0-9_]*(?:\.[a-z0-9_]+)+)"/g

function coreHintCodes(): Map<string, string[]> {
  const codes = new Map<string, string[]>()
  for (const file of pythonSources(CORE_DIR)) {
    const text = readFileSync(file, 'utf8')
    for (const list of text.matchAll(HINT_LIST)) {
      for (const match of list[1]?.matchAll(LITERAL) ?? []) {
        const code = match[1]
        if (code === undefined) continue
        const files = codes.get(code) ?? []
        files.push(file)
        codes.set(code, files)
      }
    }
  }
  return codes
}

function coreCodes(): Map<string, string[]> {
  const codes = new Map<string, string[]>()
  for (const file of pythonSources(CORE_DIR)) {
    const text = readFileSync(file, 'utf8')
    for (const pattern of CODE_PATTERNS) {
      pattern.lastIndex = 0
      for (const match of text.matchAll(pattern)) {
        const code = match[1]
        if (code === undefined) continue
        const files = codes.get(code) ?? []
        files.push(file)
        codes.set(code, files)
      }
    }
  }
  return codes
}

/**
 * Коды заголовков операций из реестра типов (`ops/types.py`): тип операции
 * даёт код `op.<тип>`, который интерфейс переводит в словаре operations.
 * Обработчики других пакетов могут ещё не успеть сослаться на него
 * литералом `Localized(code=...)` — реестр уже объявляет такой заголовок.
 */
function registeredOperationCodes(): string[] {
  const file = resolve(CORE_DIR, 'ops', 'types.py')
  const text = readFileSync(file, 'utf8')
  const codes: string[] = []
  for (const match of text.matchAll(
    /\badd\(\s*"([a-z][a-z0-9_]*(?:\.[a-z0-9_]+)+)"/g,
  )) {
    const name = match[1]
    if (name !== undefined) codes.push(`op.${name}`)
  }
  return codes
}

/** Пространство словаря по префиксу кода; common — запасной слой для всех */
function namespaceOf(code: string): string {
  const prefix = code.slice(0, code.indexOf('.'))
  const byPrefix: Record<string, string> = {
    op: 'operations',
    step: 'operations',
    operation: 'operations',
    asset: 'operations',
    render: 'operations',
    catalog: 'operations',
    sbx: 'operations',
    demo: 'operations',
    auth: 'common',
    request: 'common',
    internal: 'common',
    system: 'common',
    library: 'settings',
    browse: 'settings',
    settings: 'settings',
    network: 'network',
    host: 'network',
    probe: 'network',
    image: 'images',
    tool: 'images',
    env: 'images',
    schema: 'network',
    file: 'network',
    yaml: 'network',
    health: 'diagnostics',
    diagnose: 'diagnostics',
    daemon_logs: 'diagnostics',
    onboarding: 'onboarding',
  }
  return byPrefix[prefix] ?? 'common'
}

function dictionary(ns: string, lang: string): Record<string, unknown> {
  return JSON.parse(
    readFileSync(resolve(LOCALES_DIR, lang, `${ns}.json`), 'utf8'),
  ) as Record<string, unknown>
}

// Формы числа i18next: код с параметром count переводится ключами с суффиксом формы
const PLURAL_SUFFIXES = ['_one', '_few', '_many', '_other']

/**
 * Есть ли ключ в словаре: плоский ключ с точками (keySeparator: false,
 * как в issueText) или путь по вложенности (keySeparator по умолчанию,
 * как в messageText для operations); плоский ключ кода с count — формы числа.
 */
function hasKey(dict: Record<string, unknown>, code: string): boolean {
  if (code in dict) return true
  if (PLURAL_SUFFIXES.some((suffix) => `${code}${suffix}` in dict)) return true
  let node: unknown = dict
  for (const part of code.split('.')) {
    if (node === null || typeof node !== 'object' || !(part in node)) {
      return false
    }
    node = (node as Record<string, unknown>)[part]
  }
  return typeof node === 'string'
}

describe('коды ядра покрыты словарями интерфейса', () => {
  it('каждый код из core/sbx_studio переведён в ru и en', () => {
    const codes = coreCodes()
    expect(codes.size).toBeGreaterThan(50) // сканирование нашло коды

    const problems: string[] = []
    for (const code of [...codes.keys()].sort()) {
      const ns = namespaceOf(code)
      for (const lang of ['ru', 'en']) {
        if (!hasKey(dictionary(ns, lang), code)) {
          problems.push(`${lang}/${ns}.json: нет «${code}»`)
        }
      }
    }
    expect(problems, `\n${problems.join('\n')}`).toEqual([])

    // Коды подсказок ядра переводит hintText: operations, затем common —
    // запасной слой обязателен, иначе в карточке ошибки сырой код
    for (const code of [...coreHintCodes().keys()].sort()) {
      for (const lang of ['ru', 'en']) {
        if (!hasKey(dictionary('common', lang), code)) {
          problems.push(`${lang}/common.json: нет подсказки «${code}»`)
        }
      }
    }
    expect(problems, `\n${problems.join('\n')}`).toEqual([])

    // Словарь не должен врать: кодов, которых ядро не отдаёт, быть не должно.
    // Проверяются только кодовые префиксы: прочие ключи operations — подписи
    // интерфейса экрана (cancel, detail, list…), не сообщения ядра.
    const codePrefixes = [
      'op.',
      'step.',
      'operation.',
      'asset.',
      'render.',
      'catalog.',
      'sbx.',
      'demo.',
    ]
    // Коды, которые выдаёт сам интерфейс (ожидание операции), а не ядро
    const clientCodes = new Set(['operation.wait_timeout'])
    const emitted = new Set([
      ...codes.keys(),
      ...coreHintCodes().keys(),
      ...registeredOperationCodes(),
      ...clientCodes,
    ])
    for (const lang of ['ru', 'en'] as const) {
      const dict = dictionary('operations', lang)
      const keys: string[] = []
      const walk = (node: Record<string, unknown>, path: string) => {
        for (const [key, value] of Object.entries(node)) {
          const full = path === '' ? key : `${path}.${key}`
          if (typeof value === 'string') keys.push(full)
          else walk(value as Record<string, unknown>, full)
        }
      }
      walk(dict, '')
      for (const key of keys) {
        // Идентификаторы шагов ядро собирает динамически (f"step.{id}"),
        // поэтому ключи step.* проверке на «лишние» не поддаются
        if (key.startsWith('step.')) continue
        if (!codePrefixes.some((prefix) => key.startsWith(prefix))) continue
        if (!emitted.has(key)) {
          problems.push(`${lang}/operations.json: лишний код «${key}»`)
        }
      }
    }
    expect(problems, `\n${problems.join('\n')}`).toEqual([])
  })
})
