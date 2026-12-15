// CH-02 (часть 1): схема «пропуск → cookie» в двух браузерах (headless).
//
// Для chromium и firefox: вход по адресу с билетом (cookie
// sbx_studio_session ставится, интерфейс открывается без действий
// пользователя); повторное использование того же билета — отказ 401;
// фрагмент адреса не уходит на сервер (ни один запрос страницы не содержит
// билета, в журнале ядра пути /api/v1/… без t=).
//
// Запуск из корня репозитория:
//   node tools/checks/ch02_entry/probe_browsers.mjs <порт ядра> <каталог данных>
//
// Печатает сводку JSON; код выхода 1 — есть отклонения от ожидания.
// Значения билетов и cookie не печатаются.

import { createRequire } from 'node:module'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const scriptDir = dirname(fileURLToPath(import.meta.url))
const repoRoot = join(scriptDir, '..', '..', '..')
const webRequire = createRequire(join(repoRoot, 'web', 'package.json'))
const { chromium, firefox } = webRequire('@playwright/test')

const port = Number(process.argv[2])
const dataDir = process.argv[3]
if (!port || !dataDir) {
  console.error('usage: probe_browsers.mjs <порт ядра> <каталог данных>')
  process.exit(2)
}

const base = `http://127.0.0.1:${port}`
const bootstrap = readFileSync(join(dataDir, 'run', 'bootstrap.token'), 'utf8').trim()

async function issueTicket() {
  const response = await fetch(`${base}/api/v1/auth/tickets`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Sbx-Studio-Bootstrap': bootstrap,
      Host: `127.0.0.1:${port}`,
    },
    body: '{}',
  })
  if (!response.ok) throw new Error(`ticket request failed: ${response.status}`)
  const payload = await response.json()
  return payload.ticket
}

/** Повторное использование билета: интерфейс отправляет его как POST с заголовком состояния */
async function reuseTicket(ticket) {
  const response = await fetch(`${base}/api/v1/auth/session`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Sbx-Studio': '1',
      Host: `127.0.0.1:${port}`,
    },
    body: JSON.stringify({ ticket }),
  })
  const body = await response.json().catch(() => ({}))
  return { status: response.status, code: body?.error?.code ?? null }
}

/** Все файлы журналов ядра (logs/*.log) одним текстом */
function coreLogs() {
  const logsDir = join(dataDir, 'logs')
  let text = ''
  try {
    for (const name of readdirSync(logsDir)) {
      const path = join(logsDir, name)
      if (statSync(path).isFile()) text += readFileSync(path, 'utf8')
    }
  } catch {
    // журналов может ещё не быть
  }
  return text
}

async function enterWithTicket(browserType, label, ticket) {
  const browser = await browserType.launch({ headless: true })
  const requestsToApi = []
  try {
    const page = await browser.newPage()
    page.on('request', (request) => {
      const url = new URL(request.url())
      if (url.pathname.startsWith('/api/')) {
        requestsToApi.push({ path: url.pathname, search: url.search, url: request.url() })
      }
    })
    await page.goto(`${base}/#t=${ticket}`, { waitUntil: 'load' })
    // Вход без действий: ждём обзор до 15 секунд (firefox запускается медленнее)
    const overviewVisible = await page
      .getByRole('heading', { name: 'Обзор' })
      .waitFor({ timeout: 15_000 })
      .then(() => true)
      .catch(() => false)
    const notAuthorized = await page
      .getByText('Нет входа')
      .first()
      .isVisible()
      .catch(() => false)
    const cookies = await page.context().cookies()
    const session = cookies.find((item) => item.name === 'sbx_studio_session')
    const hash = await page.evaluate(() => window.location.hash)
    // Фрагмент адреса браузер на сервер не передаёт: в запросах (path+search)
    // билета быть не должно. В URL навигации Playwright фрагмент виден —
    // поэтому проверяются только path и search каждого запроса.
    // Параметр t и значение билета ищем как параметр запроса, а не подстрокой:
    // «limit=» содержит «t=» (ложное совпадение)
    const offending = requestsToApi.find(
      (entry) =>
        new URLSearchParams(entry.search).has('t') || entry.search.includes(ticket),
    )
    const hasTicketInRequests = offending !== undefined
    const offendingPath = offending ? `${offending.path}${offending.search}` : null
    const logs = coreLogs()
    return {
      label,
      browser: browserType.name(),
      overviewVisible,
      notAuthorized,
      cookieSet: session !== undefined,
      cookieHttpOnly: session?.httpOnly === true,
      cookieSameSite: session?.sameSite ?? null,
      hashCleared: !hash.includes('t='),
      hasTicketInRequests,
      offendingPath,
      ticketInCoreLogs: logs.includes(ticket),
    }
  } finally {
    await browser.close()
  }
}

const summary = []
const chromiumTicket = await issueTicket()
summary.push(await enterWithTicket(chromium, 'chromium', chromiumTicket))
summary.push(await reuseTicketReport(chromiumTicket, 'chromium'))

const firefoxTicket = await issueTicket()
summary.push(await enterWithTicket(firefox, 'firefox', firefoxTicket))
summary.push(await reuseTicketReport(firefoxTicket, 'firefox'))

function reuseTicketReport(ticket, label) {
  return reuseTicket(ticket).then((result) => ({ label, reuse: result }))
}

const failed = []
for (const entry of summary) {
  if ('reuse' in entry) {
    if (entry.reuse.status !== 401 || entry.reuse.code !== 'auth.ticket_invalid') {
      failed.push({ label: entry.label, expected: '401 auth.ticket_invalid', actual: entry.reuse })
    }
    continue
  }
  for (const key of ['overviewVisible', 'cookieSet', 'cookieHttpOnly', 'hashCleared']) {
    if (entry[key] !== true) failed.push({ label: entry.label, key, value: entry[key] })
  }
  if (entry.notAuthorized) failed.push({ label: entry.label, key: 'notAuthorized', value: true })
  if (entry.hasTicketInRequests) {
    failed.push({ label: entry.label, key: 'hasTicketInRequests', value: true })
  }
  if (entry.ticketInCoreLogs) {
    failed.push({ label: entry.label, key: 'ticketInCoreLogs', value: true })
  }
}

console.log(JSON.stringify({ port, entries: summary, failed, ok: failed.length === 0 }, null, 2))
process.exit(failed.length === 0 ? 0 : 1)
