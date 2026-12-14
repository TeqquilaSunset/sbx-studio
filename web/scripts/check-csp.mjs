// Проверка собранного dist/index.html на соответствие 10.4.3:
// инлайн-скриптов, on*-обработчиков и javascript:-адресов быть не должно.
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const distHtml = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
  'dist',
  'index.html',
)

let html
try {
  html = await readFile(distHtml, 'utf8')
} catch (cause) {
  console.error(
    `check-csp: cannot read ${distHtml} (${cause.message}); run "pnpm build" first`,
  )
  process.exit(1)
}

const problems = []

// Инлайн-скрипты с телом
for (const match of html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script\s*>/gi)) {
  if (match[1].trim() !== '') {
    problems.push('inline <script> with non-empty body')
  }
}

// Обработчики on* в тегах; значения атрибутов убираем, чтобы не
// срабатывать на содержимое кавычек
for (const tag of html.match(/<[^>]+>/g) ?? []) {
  const attributesOnly = tag.replace(/"[^"]*"|'[^']*'/g, '')
  if (/\son[a-z-]+\s*=/i.test(attributesOnly)) {
    problems.push(`inline event handler in tag: ${tag.slice(0, 80)}`)
  }
}

// Адреса javascript:
if (/javascript\s*:/i.test(html)) {
  problems.push('"javascript:" URL found')
}

if (problems.length > 0) {
  console.error('check-csp: violations of 10.4.3 found in dist/index.html:')
  for (const problem of problems) {
    console.error(`  - ${problem}`)
  }
  process.exit(1)
}

console.log(
  'check-csp: OK — no inline scripts, no inline event handlers, no javascript: URLs',
)
