import { expect, test } from '@playwright/test'

// Обзор (SC-01, T-2.1.14/17/18): строки окружения из состояния ядра,
// песочницы из записи fixtures/sbx/ls.json, пустое состояние списка,
// последние операции после сценариев образов и операций; «Обновить»
// перечитывает окружение GET /system/health, песочницы и операции.

import { lang, skipWithoutCore } from './helpers'

// Режим-заглушка собирает весь каталог e2e: без ядра сценарий пропускается
skipWithoutCore(test)

const TEXT = {
  ru: {
    overview: 'Обзор',
    summarySbx: 'sbx 0.56.0',
    summaryDaemon: 'демон работает',
    summaryPolicy: 'политика deny-all',
    healthDetails: 'Все проверки',
    openDoctor: 'Открыть в «Докторе»',
    sandboxesCount: 'Песочницы (2)',
    system: 'системная',
    stopped: 'остановлена',
    emptyTitle: 'Песочниц пока нет',
    emptyAction: 'Открыть песочницы',
    refresh: 'Обновить',
    recentOperations: 'Последние операции',
    openLogOpPrefix: 'Открыть журнал операции',
    operationRegion: 'Журнал операции',
  },
  en: {
    overview: 'Overview',
    summarySbx: 'sbx 0.56.0',
    summaryDaemon: 'daemon running',
    summaryPolicy: 'policy deny-all',
    healthDetails: 'All checks',
    openDoctor: 'Open in Doctor',
    sandboxesCount: 'Sandboxes (2)',
    system: 'system',
    stopped: 'stopped',
    emptyTitle: 'No sandboxes yet',
    emptyAction: 'Open sandboxes',
    refresh: 'Refresh',
    recentOperations: 'Recent operations',
    openLogOpPrefix: 'Open operation log',
    operationRegion: 'Operation log',
  },
} as const

function text() {
  return TEXT[lang()]
}

test('обзор: окружение и песочницы из записи ls.json на месте', async ({
  page,
}) => {
  const t = text()
  await page.goto('/')
  await expect(page.getByRole('heading', { name: t.overview })).toBeVisible()

  // Сводная строка панели здоровья
  const summary = page.getByTestId('health-summary')
  await expect(summary).toBeVisible()
  await expect(summary).toContainText(t.summarySbx)
  await expect(summary).toContainText(t.summaryDaemon)
  await expect(summary).toContainText(t.summaryPolicy)

  // Сворачиваемый полный список: восемь строк панели и ссылка в «Доктор»
  const details = page.getByTestId('health-details')
  await expect(details.getByText(t.healthDetails)).toBeVisible()
  await details.locator('summary').click()
  await expect(
    page.getByTestId('health-panel-checks').locator('li'),
  ).toHaveCount(8)
  for (const id of [
    'sbx-version',
    'daemon',
    'auth',
    'virtualization',
    'policy',
    'telemetry',
    'disk',
    'approvals',
  ]) {
    await expect(page.locator(`[data-check-id="${id}"]`).last()).toBeVisible()
  }
  await expect(details.getByRole('link', { name: t.openDoctor })).toBeVisible()

  // Таблица песочниц по записи fixtures/sbx/ls.json
  await expect(
    page.getByRole('heading', { name: t.sandboxesCount }),
  ).toBeVisible()
  const table = page.getByTestId('sandboxes-table')
  await expect(table).toBeVisible()
  const dotnet = table.locator('[data-sandbox-name="dotnet10"]')
  const builder = table.locator('[data-sandbox-name="sbx-kit-builder"]')
  await expect(dotnet).toContainText('dotnet10')
  await expect(dotnet).toContainText(t.stopped)
  await expect(dotnet).toContainText('—')
  await expect(builder).toContainText('sbx-kit-builder')
  await expect(builder).toContainText(t.system)
  await expect(builder).toContainText(t.stopped)
})

test('обзор: пустое состояние списка песочниц ведёт в раздел песочниц', async ({
  page,
}) => {
  const t = text()
  // Список пуст, а поток событий без сервера: событие не подменит ответ
  await page.route('**/api/v1/sandboxes', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: '[]',
    }),
  )
  await page.routeWebSocket(/\/api\/v1\/events/, (ws) => {
    ws.onMessage(() => {})
  })
  await page.goto('/')

  await expect(page.getByText(t.emptyTitle)).toBeVisible()
  const action = page.getByRole('button', { name: t.emptyAction })
  await expect(action).toBeVisible()
  await action.click()
  await expect(page).toHaveURL(/\/sandboxes$/)
})

test('обзор: «Обновить» перечитывает окружение, песочницы и операции', async ({
  page,
}) => {
  const t = text()
  await page.goto('/')
  await expect(page.getByTestId('health-summary')).toBeVisible()
  await expect(page.getByTestId('sandboxes-table')).toBeVisible()
  await expect(
    page.getByRole('heading', { name: t.recentOperations }),
  ).toBeVisible()

  const seen: string[] = []
  const onRequest = (request: { method(): string; url(): string }) => {
    const url = new URL(request.url())
    if (url.pathname.startsWith('/api/v1/')) {
      seen.push(`${request.method()} ${url.pathname}`)
    }
  }
  page.on('request', onRequest)
  const responseFor = (path: string) =>
    page.waitForResponse((response) => {
      const url = new URL(response.url())
      return url.pathname === path && response.request().method() === 'GET'
    })
  const health = responseFor('/api/v1/system/health')
  const sandboxes = responseFor('/api/v1/sandboxes')
  const operations = responseFor('/api/v1/operations')

  await page.getByRole('button', { name: t.refresh }).click()
  expect((await health).status()).toBe(200)
  expect((await sandboxes).status()).toBe(200)
  expect((await operations).status()).toBe(200)
  await expect.poll(() => seen).toContain('GET /api/v1/system/health')
  await expect.poll(() => seen).toContain('GET /api/v1/sandboxes')
  await expect.poll(() => seen).toContain('GET /api/v1/operations')
  // Сетевая проба окружения кнопкой обзора не запускается
  expect(seen.some((item) => item.includes('/health/refresh'))).toBe(false)
  page.off('request', onRequest)
})

test('обзор: последние операции есть, клик открывает журнал операции', async ({
  page,
}) => {
  const t = text()
  await page.goto('/')
  await expect(
    page.getByRole('heading', { name: t.recentOperations }),
  ).toBeVisible()

  // К предпросмотру рендера demo-shell из сценариев образов — по журналу
  await page
    .getByRole('button', { name: new RegExp(t.openLogOpPrefix) })
    .filter({ hasText: new RegExp('demo-shell') })
    .first()
    .click()

  await expect(page).toHaveURL(/\/operations\//)
  await expect(
    page.getByRole('region', { name: t.operationRegion }),
  ).toBeVisible()
})
