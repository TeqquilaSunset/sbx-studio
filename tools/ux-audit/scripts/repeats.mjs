// Сравнение снятых экранов между собой (экран = адрес без параметров; вкладки
// и диалоги — часть экрана) и повторяющиеся строки внутри одного экрана.
// Сначала — crawl.mjs all: читает outline/ текущего режима.
//   AUDIT_MODE=demo|mock node repeats.mjs [screens|exact|inside]
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

import { SET } from './_lib.mjs'

const mode = process.argv[2] ?? 'screens'

const screens = new Map()
for (const file of readdirSync(join(SET, 'outline')).filter((name) => name.endsWith('.json')).sort()) {
  const outline = JSON.parse(readFileSync(join(SET, 'outline', file), 'utf8'))
  const path = (outline.path ?? file).split('?')[0].replace(/\/$/, '') || '/'
  if (!screens.has(path)) screens.set(path, { strings: new Set(), lines: new Set() })
  const screen = screens.get(path)
  for (const heading of outline.headings ?? []) if (heading.text) screen.strings.add(heading.text)
  for (const button of outline.buttons ?? []) if (button && button !== '(icon)') screen.strings.add(button)
  for (const label of outline.labels ?? []) if (label) screen.strings.add(label)
  for (const th of outline.ths ?? []) if (th) screen.strings.add(th)
  for (const line of (outline.text ?? '').split('\n').map((item) => item.trim())) if (line.length >= 12) screen.lines.add(line)
}

// Каркас, вкладки, карточки и значения таблиц: повторяются на любом экране
const NOISE = /^(Закрыть панель операций|Открыть палитру команд|Показать панель операций|\d+|Демо-режим|sbx-studio)/
const NAV = /^(Обзор|Запуски|Песочницы|Библиотека|Образы|Сеть|Окружение|Переменные|Ключи|Провайдеры|Сертификаты|Навыки|Тома|Раздача|Импорт таров|История сборок|Хранилища|Диагностика|Доктор|Журнал демона|Интеграции|MCP-серверы|Настройки|Приложения|sbx|Действия|Состояние)$/
const DATA = /:(443|80)$|^[a-z0-9.*-]+:[0-9]+$|sha256:|^[a-z0-9.-]+:\d+$/

if (mode === 'screens') {
  // Заголовки, подписи, кнопки и колонки, встречающиеся на разных экранах
  const where = new Map()
  for (const [path, screen] of screens) {
    for (const value of screen.strings) {
      if (value.length < 4 || NOISE.test(value) || NAV.test(value)) continue
      if (!where.has(value)) where.set(value, new Set())
      where.get(value).add(path)
    }
  }
  const rows = [...where.entries()].filter(([, set]) => set.size >= 2).sort((a, b) => b[1].size - a[1].size || a[0].localeCompare(b[0], 'ru'))
  for (const [value, set] of rows) console.log(`[${set.size}] ${value}  ⇒  ${[...set].join(', ')}`)
  console.log(`screens=${screens.size} repeated=${rows.length}`)
}

if (mode === 'exact') {
  // Одинаковые строки текста (25+ символов) на разных экранах, без значений-данных
  const where = new Map()
  for (const [path, screen] of screens) {
    for (const line of screen.lines) {
      if (line.length < 25 || NOISE.test(line) || NAV.test(line) || DATA.test(line)) continue
      if (!where.has(line)) where.set(line, new Set())
      where.get(line).add(path)
    }
  }
  const rows = [...where.entries()].filter(([, set]) => set.size >= 2).sort((a, b) => b[1].size - a[1].size || a[0].localeCompare(b[0], 'ru'))
  for (const [line, set] of rows) console.log(`[${set.size}] ${line.slice(0, 170)}  ⇒  ${[...set].join(', ')}`)
  console.log(`exact repeated lines=${rows.length}`)
}

if (mode === 'inside') {
  // Строки, повторяющиеся внутри одного экрана (кроме данных таблиц — их 6 и больше)
  for (const file of readdirSync(join(SET, 'outline')).filter((name) => name.endsWith('.json')).sort()) {
    const outline = JSON.parse(readFileSync(join(SET, 'outline', file), 'utf8'))
    const counts = new Map()
    for (const line of (outline.text ?? '').split('\n').map((item) => item.trim())) {
      if (line.length < 12 || NOISE.test(line) || NAV.test(line)) continue
      counts.set(line, (counts.get(line) ?? 0) + 1)
    }
    const repeated = [...counts.entries()].filter(([, count]) => count >= 2 && count <= 6)
    if (repeated.length === 0) continue
    console.log(`## ${outline.path} [${file.replace('.json', '')}]`)
    for (const [line, count] of repeated) console.log(`   ×${count} ${line.slice(0, 150)}`)
  }
}
