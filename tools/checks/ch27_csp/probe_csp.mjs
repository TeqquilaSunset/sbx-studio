// CH-27: собранный интерфейс под ядром в headless chromium.
//
// Проба делает:
//   1. свежий билет через пропуск запуска (файл <dataDir>/run/bootstrap.token);
//   2. открывает `http://127.0.0.1:<port>/#t=<билет>` в headless chromium;
//   3. собирает сообщения консоли и события `securitypolicyviolation`;
//   4. проверяет экран обзора и экран настроек;
//   5. печатает сводку JSON (билет и cookie не печатаются).
//
// Запуск из корня репозитория:
//   node tools/checks/ch27_csp/probe_csp.mjs <порт> <каталог данных> [--dev-origin]
// Флаг --dev-origin открывает адрес источника разработки (http://127.0.0.1:5187)
// вместо адреса ядра — для пункта (б) проверки.

import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const scriptDir = dirname(fileURLToPath(import.meta.url))
const repoRoot = join(scriptDir, '..', '..', '..')
// playwright установлен в web/ — создаём require с якорем в web/package.json
const webRequire = createRequire(join(repoRoot, 'web', 'package.json'))
const { chromium } = webRequire('@playwright/test')

const port = process.argv[2]
const dataDir = process.argv[3]
const devMode = process.argv.includes('--dev-origin')

const DEV_ORIGIN_PORT = 5187

async function issueTicket() {
  const bootstrap = readFileSync(join(dataDir, 'run', 'bootstrap.token'), 'utf8').trim()
  const response = await fetch(`http://127.0.0.1:${port}/api/v1/auth/tickets`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Sbx-Studio-Bootstrap': bootstrap },
    body: '{}',
  })
  if (!response.ok) throw new Error(`ticket request failed: ${response.status}`)
  const payload = await response.json()
  return payload.ticket
}

const ticket = await issueTicket()
const address = devMode
  ? `http://127.0.0.1:${DEV_ORIGIN_PORT}/#t=${ticket}`
  : `http://127.0.0.1:${port}/#t=${ticket}`

// Режим --with-header: подставить X-Sbx-Studio: 1 в обмен билета — проверка
// корня дефекта «Нет входа» (интерфейс этот заголовок не отправляет).
const withHeader = process.argv.includes('--with-header')

const browser = await chromium.launch({ headless: true })
const page = await browser.newPage()
if (withHeader) {
  const origin = devMode ? `http://127.0.0.1:${DEV_ORIGIN_PORT}` : `http://127.0.0.1:${port}`
  await page.route(`${origin}/api/v1/auth/session`, async (route) => {
    const headers = { ...route.request().headers(), 'x-sbx-studio': '1' }
    await route.continue({ headers })
  })
}

const consoleMessages = []
page.on('console', (message) => {
  consoleMessages.push({ type: message.type(), text: message.text().slice(0, 300) })
})
page.on('pageerror', (error) => {
  consoleMessages.push({ type: 'pageerror', text: String(error).slice(0, 300) })
})
// Ответы API: путь и статус — для точного шага, где вход не удался
const apiResponses = []
page.on('response', (response) => {
  const url = new URL(response.url())
  if (url.pathname.startsWith('/api/')) {
    apiResponses.push({
      method: response.request().method(),
      path: url.pathname,
      status: response.status(),
    })
  }
})
await page.addInitScript(() => {
  window.__cspViolations = []
  document.addEventListener('securitypolicyviolation', (event) => {
    window.__cspViolations.push({
      directive: event.violatedDirective,
      blocked: event.blockedURL,
      policy: event.originalPolicy.slice(0, 120),
    })
  })
})

async function violations() {
  return page.evaluate(() => window.__cspViolations ?? [])
}

const summary = { screens: [], apiResponses: [], console: consoleMessages, violations: [] }

await page.goto(address, { waitUntil: 'load', timeout: 30000 })
// Вход и первые данные: даём приложению время на обмен билета и запросы
const initialWait = Number(process.env.SBX_PROBE_WAIT_MS ?? 4000)
await page.waitForTimeout(initialWait)
summary.apiResponses.push(...apiResponses.splice(0))
summary.screens.push({
  screen: 'открытие по адресу с билетом',
  title: await page.title(),
  urlHashRemoved: !(await page.evaluate(() => window.location.hash.includes('t='))),
  overviewVisible: await page
    .getByRole('heading', { name: 'Обзор' })
    .isVisible()
    .catch(() => false),
  notAuthorizedVisible: await page
    .getByText('Нет входа')
    .first()
    .isVisible()
    .catch(() => false),
  bodyTextStart: await page.evaluate(() =>
    (document.body.innerText ?? '').slice(0, 400).replace(/\s+/g, ' '),
  ),
})
// Восстанавливается ли состояние входа без перезагрузки — ещё 8 секунд ожидания
if (summary.screens[0].notAuthorizedVisible) {
  await page.waitForTimeout(8000)
  summary.screens.push({
    screen: 'повторная проверка без перезагрузки (+8 с)',
    overviewVisible: await page
      .getByRole('heading', { name: 'Обзор' })
      .isVisible()
      .catch(() => false),
    notAuthorizedVisible: await page
      .getByText('Нет входа')
      .first()
      .isVisible()
      .catch(() => false),
  })
  summary.apiResponses.push(...apiResponses.splice(0))
}
summary.violations.push(...(await violations()))

// Переход на настройки через интерфейс: ссылка в навигации
const settingsLink = page.getByRole('link', { name: 'Настройки' }).first()
if (await settingsLink.isVisible().catch(() => false)) {
  await settingsLink.click()
} else {
  // Прямой адрес — тот же интерфейс, тот же заголовок CSP
  await page.goto(`http://127.0.0.1:${devMode ? DEV_ORIGIN_PORT : port}/settings`, {
    waitUntil: 'load',
    timeout: 30000,
  })
}
await page.waitForTimeout(2500)
summary.apiResponses.push(...apiResponses.splice(0))
summary.screens.push({
  screen: 'настройки',
  settingsHeadingVisible: await page
    .getByRole('heading', { name: 'Настройки приложения' })
    .isVisible()
    .catch(() => false),
  notAuthorizedVisible: await page
    .getByText('Нет входа')
    .first()
    .isVisible()
    .catch(() => false),
})
summary.violations.push(...(await violations()))

await browser.close()
console.log(JSON.stringify(summary, null, 2))
