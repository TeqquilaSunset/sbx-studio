// CH-02 (часть 2): запросы со сторонней страницы на другом источнике.
//
// На соседнем порту поднимается статическая страница (чужой Origin); в
// headless chromium она выполняет к ядру: fetch POST /api/v1/system/exit,
// /api/v1/auth/tickets и PATCH /api/v1/settings — без заголовков и с
// заголовками (предзапрос), отправку формы. Браузер отклоняет каждый запрос
// (ошибка сети: предзапрос без CORS-заголовков или ответ без CORS). Точные
// статусы ответов ядра на такие запросы проверяются отдельно из узла с тем
// же Origin — ядро отвечает 403 auth.origin_not_allowed, сеанс и пропуск не
// выдаются, ядро продолжает работать.
//
// Запуск из корня репозитория:
//   node tools/checks/ch02_entry/probe_foreign_page.mjs <порт ядра> <порт страницы>
//
// Печатает сводку JSON; код выхода 1 — есть отклонения от ожидания.
// Значения пропусков и билетов не печатаются.

import { createRequire } from 'node:module'
import * as http from 'node:http'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const scriptDir = dirname(fileURLToPath(import.meta.url))
const repoRoot = join(scriptDir, '..', '..', '..')
const webRequire = createRequire(join(repoRoot, 'web', 'package.json'))
const { chromium } = webRequire('@playwright/test')

const corePort = Number(process.argv[2])
const pagePort = Number(process.argv[3])
if (!corePort || !pagePort) {
  console.error('usage: probe_foreign_page.mjs <порт ядра> <порт страницы>')
  process.exit(2)
}

const CORE = `http://127.0.0.1:${corePort}`
const PAGE = `http://127.0.0.1:${pagePort}`

const html = `<!doctype html>
<html lang="ru"><head><meta charset="utf-8"><title>сторонняя страница</title></head>
<body><p>чужая страница</p><iframe name="sink" hidden></iframe>
<form id="f" method="post" action="${CORE}/api/v1/auth/tickets" enctype="text/plain" target="sink">
  <input type="hidden" name="ticket" value="fake">
</form>
<script>
  window.__results = []
  async function doFetch(name, path, options) {
    try {
      const response = await fetch('${CORE}' + path, options)
      const text = await response.text().catch(() => '')
      window.__results.push({ name, status: response.status, blocked: false, body: text.slice(0, 80) })
    } catch (error) {
      window.__results.push({ name, status: null, blocked: true, error: String(error).slice(0, 120) })
    }
  }
  window.__run = async () => {
    // 1. Остановка ядра со стороннего источника, без пропуска запуска
    await doFetch('exit-plain', '/api/v1/system/exit', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}',
    })
    // 2. Выдача билета со стороннего источника, с выдуманным пропуском
    await doFetch('tickets-plain', '/api/v1/auth/tickets', {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Sbx-Studio-Bootstrap': 'fake' }, body: '{}',
    })
    // 3. Изменяющий запрос с нестандартным заголовком — предзапрос CORS
    await doFetch('settings-preflight', '/api/v1/settings', {
      method: 'PATCH', headers: { 'Content-Type': 'application/json', 'X-Sbx-Studio': '1' }, body: '{}',
    })
    // 4. Отправка формы (навигация в скрытом iframe; text/plain — простой запрос)
    document.getElementById('f').submit()
    await new Promise((resolve) => setTimeout(resolve, 1500))
    return window.__results
  }
</script></body></html>`

// Точные ответы ядра на запросы со сторонним Origin — из узла (браузер
// скрывает статусы за сетевой ошибкой)
async function sendFromNode(method, path, headers) {
  const response = await fetch(`${CORE}${path}`, {
    method,
    headers: { Origin: PAGE, ...headers },
    body: method === 'GET' ? undefined : 'x=1',
    redirect: 'manual',
  })
  const body = await response.json().catch(() => ({}))
  return { method, path, status: response.status, code: body?.error?.code ?? null }
}

const server = http.createServer((request, response) => {
  response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
  response.end(html)
})
await new Promise((resolve) => server.listen(pagePort, '127.0.0.1', resolve))

let summary
const browser = await chromium.launch({ headless: true })
try {
  const page = await browser.newPage()
  await page.goto(PAGE, { waitUntil: 'load' })
  const results = await page.evaluate(() => window.__run())

  const alive = await fetch(`${CORE}/`, { headers: { Host: `127.0.0.1:${corePort}` } })
  const aliveHtml = (await alive.text()).slice(0, 40).toLowerCase()
  summary = { origin: PAGE, browser: results, coreAlive: alive.ok && aliveHtml.includes('<!doctype html') }
} finally {
  await browser.close()
  server.close()
}

summary.node = [
  await sendFromNode('POST', '/api/v1/system/exit', { 'Content-Type': 'application/json' }),
  await sendFromNode('POST', '/api/v1/auth/tickets', {
    'Content-Type': 'application/json',
    'X-Sbx-Studio-Bootstrap': 'fake',
  }),
  await sendFromNode('PATCH', '/api/v1/settings', { 'Content-Type': 'application/json' }),
  await sendFromNode('POST', '/api/v1/auth/tickets', { 'Content-Type': 'text/plain' }),
]

const failed = []
for (const name of ['exit-plain', 'tickets-plain', 'settings-preflight']) {
  const actual = summary.browser.find((entry) => entry.name === name)
  if (actual === undefined || !actual.blocked) {
    failed.push({ name, expected: 'запрос отклонён браузером', actual })
  }
}
// Ядро живо — проверяется вне страницы (со стороннего источника даже GET
// отклоняется по Origin, поэтому живость смотрим из узла)
if (!summary.coreAlive) {
  failed.push({ name: 'core-alive', problem: 'ядро не отвечает HTML после атак' })
}
for (const entry of summary.node) {
  if (entry.status !== 403 || entry.code !== 'auth.origin_not_allowed') {
    failed.push({ name: `node ${entry.method} ${entry.path}`, expected: '403 auth.origin_not_allowed', actual: entry })
  }
}

console.log(
  JSON.stringify({ corePort, pagePort, ...summary, failed, ok: failed.length === 0 }, null, 2),
)
process.exit(failed.length === 0 ? 0 : 1)
