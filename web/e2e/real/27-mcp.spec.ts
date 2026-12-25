// MCP-серверы на настоящем ядре в демо-режиме (FR-MCP-01, FR-MCP-06,
// T-3.7.8): список из трёх демо-регистраций с видом, адресом или командой,
// авторизацией, доступностью и следующим шагом; карточка сервера из
// `sbx mcp inspect`; меняющие действия в демо скрыты с пояснением, а поданная
// напрямую операция `mcp.auth` завершается демо-отказом `sbx.demo_no_record`;
// в блоке «Подробности» вкладки «Обзор» песочницы — серверы из inspect без
// действий подключения.

import { expect, test } from '@playwright/test'

import { baseUrl, lang, skipWithoutCore } from './helpers'

// Режим-заглушка собирает весь каталог e2e: без ядра сценарий пропускается
skipWithoutCore(test)

const STRINGS = {
  ru: {
    title: 'MCP-серверы',
    demoDescription:
      'Регистрация, подключение, авторизация и удаление MCP-серверов недоступны без настоящего sbx.',
    urlTransport: 'адрес',
    commandTransport: 'команда',
    unauthorized: 'нужна авторизация',
    notRequired: 'не требуется',
    available: 'доступен',
    unavailable: 'недоступен',
    unknown: 'неизвестно',
    details: 'Подробнее',
    register: 'Зарегистрировать…',
    // Меняющие действия: в демо их нет ни в строке списка, ни в карточке
    changingActions: [
      'Подключить к песочнице…',
      'Отключить от песочницы…',
      'Авторизовать…',
      'Удалить авторизацию',
    ],
    remove: 'Удалить',
    cardTitle: 'MCP-сервер: demo-remote',
    cardDemo: 'Демо-режим: меняющие действия недоступны.',
    requiresOauth: 'Требует OAuth',
    yes: 'да',
    close: 'Закрыть',
    sandboxTitle: 'Песочница: dotnet10',
    overviewTab: 'Обзор',
    stateMcpServers: 'Серверы MCP',
    connect: 'Подключить MCP-сервер…',
    unload: 'Отключить',
  },
  en: {
    title: 'MCP servers',
    demoDescription:
      'Registering, loading, authorizing and removing MCP servers are unavailable without a real sbx.',
    urlTransport: 'url',
    commandTransport: 'command',
    unauthorized: 'authorization required',
    notRequired: 'not required',
    available: 'available',
    unavailable: 'unavailable',
    unknown: 'unknown',
    details: 'Details',
    register: 'Register…',
    changingActions: [
      'Load into sandbox…',
      'Unload from sandbox…',
      'Authorize…',
      'Remove authorization',
    ],
    remove: 'Remove',
    cardTitle: 'MCP server: demo-remote',
    cardDemo: 'Demo mode: changing actions are unavailable.',
    requiresOauth: 'Requires OAuth',
    yes: 'yes',
    close: 'Close',
    sandboxTitle: 'Sandbox: dotnet10',
    overviewTab: 'Overview',
    stateMcpServers: 'MCP servers',
    connect: 'Load MCP server…',
    unload: 'Unload',
  },
} as const

test('MCP-серверы в демо: список, карточка и скрытые меняющие действия', async ({
  page,
}) => {
  const t = STRINGS[lang()]
  await page.goto('/integrations/mcp')
  await expect(
    page.getByRole('heading', { name: t.title, level: 1 }),
  ).toBeVisible()
  await expect(page.getByText(t.demoDescription)).toBeVisible()
  await expect(page.getByRole('button', { name: t.register })).toHaveCount(0)

  // Демо-регистрации ядра: три строки — адрес с OAuth, реестр без авторизации,
  // локальная команда
  const table = page.getByRole('table', { name: t.title })
  await expect(table.locator('tbody tr')).toHaveCount(3)

  const remote = table.getByRole('row', { name: /demo-remote/ })
  await expect(remote).toContainText(t.urlTransport)
  await expect(remote).toContainText('https://mcp.example.test/mcp')
  await expect(remote).toContainText(t.unauthorized)
  await expect(remote).toContainText(t.unavailable)
  await expect(remote).toContainText('sbx mcp auth demo-remote')
  await expect(remote.getByRole('button', { name: t.details })).toBeVisible()

  const registry = table.getByRole('row', { name: /demo-fetch/ })
  await expect(registry).toContainText(t.notRequired)
  await expect(registry).toContainText(t.available)

  const local = table.getByRole('row', { name: /demo-local/ })
  await expect(local).toContainText(t.commandTransport)
  await expect(local).toContainText(
    'npx @modelcontextprotocol/server-filesystem',
  )
  await expect(local).toContainText(t.notRequired)
  await expect(local).toContainText(t.unknown)

  // В демо меняющих действий нет: ни в строках, ни в заголовке раздела
  for (const action of [...t.changingActions, t.remove]) {
    await expect(
      table.getByRole('button', { name: action, exact: true }),
    ).toHaveCount(0)
  }

  // Карточка из `sbx mcp inspect`: параметры регистрации и то же пояснение
  await remote.getByRole('button', { name: t.details }).click()
  const dialog = page.getByRole('dialog', { name: t.cardTitle })
  await expect(dialog).toBeVisible()
  const card = page.getByTestId('mcp-server-card')
  await expect(card).toContainText(t.requiresOauth)
  await expect(card).toContainText(t.yes)
  await expect(card).toContainText('https://mcp.example.test/mcp')
  await expect(card).toContainText('Remote MCP endpoint with OAuth')
  await expect(dialog.getByText(t.cardDemo)).toBeVisible()
  for (const action of [...t.changingActions, t.remove]) {
    await expect(
      dialog.getByRole('button', { name: action, exact: true }),
    ).toHaveCount(0)
  }
  await dialog.getByRole('button', { name: t.close }).first().click()
  await expect(dialog).toHaveCount(0)
})

test('MCP-серверы в демо: чтения по контракту, операция mcp.auth — демо-отказ', async ({
  page,
}) => {
  const api = `${baseUrl()}/api/v1/mcp/servers`

  // Список, карточка и состояние авторизации — формы контракта 10.59
  const listing = await page.request.get(api)
  expect(listing.status()).toBe(200)
  const servers = (await listing.json()) as Array<{
    name: string
    transport: string
    requiresOauth: boolean
    authStatus: string
    usable: boolean | null
  }>
  expect(servers.map((server) => server.name)).toEqual([
    'demo-remote',
    'demo-fetch',
    'demo-local',
  ])
  expect(servers[0]).toMatchObject({
    transport: 'url',
    requiresOauth: true,
    authStatus: 'unauthorized',
    usable: false,
  })
  expect(servers[1]).toMatchObject({
    transport: 'url',
    requiresOauth: false,
    authStatus: 'not_required',
    usable: true,
  })
  expect(servers[2]).toMatchObject({
    transport: 'command',
    authStatus: 'not_required',
    usable: null,
  })

  const card = await page.request.get(`${api}/demo-local`)
  expect(card.status()).toBe(200)
  expect(((await card.json()) as { name: string }).name).toBe('demo-local')

  const missing = await page.request.get(`${api}/nosuch`)
  expect(missing.status()).toBe(404)
  expect(
    ((await missing.json()) as { error: { code: string } }).error.code,
  ).toBe('mcp.not_found')

  const status = await page.request.get(`${api}/demo-remote/auth`)
  expect(status.status()).toBe(200)
  expect(((await status.json()) as { status: string }).status).toBe(
    'unauthorized',
  )

  // Меняющее действие в демо: операция подаётся (202) и завершается
  // демо-отказом на шаге start — как у secret.oauth
  const submitted = await page.request.post(`${api}/demo-remote/auth`, {
    headers: { 'X-Sbx-Studio': '1' },
    data: { scopes: [], noScope: false },
  })
  expect(submitted.status()).toBe(202)
  const operation = (await submitted.json()) as { id: string; type: string }
  expect(operation.type).toBe('mcp.auth')

  let done: {
    status: string
    error: { code: string } | null
    steps: Array<{ id: string; status: string }>
  } | null = null
  const deadline = Date.now() + 15_000
  while (Date.now() < deadline) {
    const response = await page.request.get(
      `${baseUrl()}/api/v1/operations/${operation.id}`,
    )
    done = (await response.json()) as typeof done
    if (done?.status === 'failed' || done?.status === 'succeeded') break
    await new Promise((resolve) => setTimeout(resolve, 150))
  }
  expect(done?.status).toBe('failed')
  expect(done?.error?.code).toBe('sbx.demo_no_record')
  expect(done?.steps[0]).toMatchObject({ id: 'start', status: 'failed' })
})

test('«Подробности» вкладки «Обзор» в демо: серверы MCP без действий подключения', async ({
  page,
}) => {
  const t = STRINGS[lang()]
  // Старый адрес вкладки «Состояние» открывает «Обзор» с раскрытыми «Подробностями»
  await page.goto('/sandboxes/dotnet10?tab=state')
  await expect(
    page.getByRole('heading', { name: t.sandboxTitle, level: 1 }),
  ).toBeVisible()
  await expect(page.getByRole('tab', { name: t.overviewTab })).toHaveAttribute(
    'aria-selected',
    'true',
  )

  // Строка «Серверы MCP» из inspect есть (в пределах блока — та же подпись
  // у пункта боковой навигации); подключение и отключение в демо скрыты
  const details = page.getByTestId('sandbox-details')
  await expect(details).toHaveAttribute('open', '')
  await expect(
    details.getByText(t.stateMcpServers, { exact: true }),
  ).toBeVisible()
  await expect(details.getByRole('button', { name: t.connect })).toHaveCount(0)
  await expect(
    details.getByRole('button', { name: t.unload, exact: true }),
  ).toHaveCount(0)
  await expect(page.getByTestId('sandbox-mcp-connect')).toHaveCount(0)
})
