// Провайдеры на настоящем ядре в демо-режиме (SC-17, FR-PRV-01/02):
// список провайдеров библиотеки, создание и правка документа - работают
// без sbx; карточка песочницы в демо показывает пояснение для агента shell
// (вкладка провайдера скрыта), а маршрут провайдера песочницы отвечает
// списком кандидатов.

import { expect, test } from '@playwright/test'

import { lang, skipWithoutCore } from './helpers'

skipWithoutCore(test)

const TEXT = {
  ru: {
    title: 'Провайдеры',
    create: 'Создать провайдера',
    newTitle: 'Новый провайдер',
    // Обязательные поля: к подписи добавлено слово для диктора
    nameLabel: /^Имя провайдера\s*\*?\s*(?:обязательно)?$/,
    fieldTitle: /^Название\s*\*?\s*(?:обязательно)?$/,
    endpoint: /^Адрес\s*\*?\s*(?:обязательно)?$/,
    addModel: 'Добавить модель',
    modelId: 'Идентификатор модели, строка 1',
    modelTitle: 'Название модели, строка 1',
    modelContext: 'Контекст модели, строка 1',
    modelOutput: 'Выход модели, строка 1',
    defaultModel: 'Модель по умолчанию',
    save: 'Сохранить',
    saved: 'Провайдер сохранён',
    edit: 'Изменить',
    editTitle: 'Провайдер: E2E Provider',
    back: 'Назад к провайдерам',
    formRegion: 'Действия формы',
    local: 'на этой машине',
    keyAbsent: 'ключ не записан: DEMO_CLOUD_API_KEY',
    shellNote: /вкладки «Провайдер» и «Сервер» скрыты/,
    cardTitle: 'Песочница: dotnet10',
    providerTab: 'Провайдер',
    demoCloudTitle: 'Демо-облако',
    endpointCloud: 'https://api.demo-cloud.test/v1',
    endpointLocal: 'http://localhost:11434/v1',
    // Пакет 3.8: модели с сервера и проверка ключа (FR-PRV-03, FR-SEC-05)
    modelsFetch: 'Загрузить модели с сервера',
    modelsFetchTitle: 'Загрузка моделей: demo-cloud',
    sandboxLabel: 'Песочница',
    modelsFetchRun: 'Загрузить',
    modelsExisting: 'уже записан',
    modelsAdd: 'Добавить выбранные',
    modelIdRow: (number: number) => `Идентификатор модели, строка ${number}`,
    checkKey: 'Проверить ключ',
    checkTitle: /Проверка ключа: demo-cloud/,
    checkStart: 'Проверить',
    verdictOk: /Ключ работает: сервер ответил кодом 200/,
    noRunning: /Работающих песочниц нет/,
  },
  en: {
    title: 'Providers',
    create: 'Create provider',
    newTitle: 'New provider',
    nameLabel: /^Provider name\s*\*?\s*(?:required)?$/,
    fieldTitle: /^Title\s*\*?\s*(?:required)?$/,
    endpoint: /^Endpoint\s*\*?\s*(?:required)?$/,
    addModel: 'Add model',
    modelId: 'Model id, row 1',
    modelTitle: 'Model title, row 1',
    modelContext: 'Model context, row 1',
    modelOutput: 'Model output, row 1',
    defaultModel: 'Default model',
    save: 'Save',
    saved: 'Provider saved',
    edit: 'Edit',
    editTitle: 'Provider: E2E Provider',
    back: 'Back to providers',
    formRegion: 'Form actions',
    local: 'on this machine',
    keyAbsent: 'key not saved: DEMO_CLOUD_API_KEY',
    shellNote: /Provider.*and.*Server.*tabs are hidden/,
    cardTitle: 'Sandbox: dotnet10',
    providerTab: 'Provider',
    demoCloudTitle: 'Демо-облако',
    endpointCloud: 'https://api.demo-cloud.test/v1',
    endpointLocal: 'http://localhost:11434/v1',
    modelsFetch: 'Fetch models from the server',
    modelsFetchTitle: 'Fetching models: demo-cloud',
    sandboxLabel: 'Sandbox',
    modelsFetchRun: 'Fetch',
    modelsExisting: 'already saved',
    modelsAdd: 'Add the selected',
    modelIdRow: (number: number) => `Model id, row ${number}`,
    checkKey: 'Check the key',
    checkTitle: /Key check: demo-cloud/,
    checkStart: 'Check',
    verdictOk: /The key works: the server responded with code 200/,
    noRunning: /No running sandboxes/,
  },
} as const

function text() {
  return TEXT[lang()]
}

test('провайдеры: список демо-библиотеки, создание и правка документа без sbx', async ({
  page,
}) => {
  const t = text()
  await page.goto('/environment/providers')
  await expect(
    page.getByRole('heading', { name: t.title, level: 1 }),
  ).toBeVisible()

  const cloud = page.locator('[data-provider="demo-cloud"]')
  await expect(cloud).toBeVisible()
  await expect(cloud).toContainText(t.demoCloudTitle)
  await expect(cloud).toContainText(t.endpointCloud)
  await expect(cloud).toContainText(t.keyAbsent)
  await expect(cloud).toContainText('demo-fast')

  const localCard = page.locator('[data-provider="demo-local"]')
  await expect(localCard).toContainText(t.endpointLocal)
  await expect(localCard).toContainText(t.local)

  await page.getByRole('link', { name: t.create }).click()
  await expect(page.getByRole('heading', { name: t.newTitle })).toBeVisible()
  await page
    .getByRole('textbox', { name: t.nameLabel })
    .fill('e2e-provider-real')
  await page.getByRole('textbox', { name: t.fieldTitle }).fill('E2E Provider')
  await page
    .getByRole('textbox', { name: t.endpoint })
    .fill('https://api.e2e.real/v1')
  await page.getByRole('button', { name: t.addModel }).click()
  await page.getByLabel(t.modelId).fill('e2e-model')
  await page.getByLabel(t.modelTitle).fill('E2E Model')
  await page.getByLabel(t.modelContext).fill('8192')
  await page.getByLabel(t.modelOutput).fill('2048')
  await page
    .getByLabel(t.defaultModel, { exact: true })
    .selectOption('e2e-model')
  await page
    .getByRole('region', { name: t.formRegion })
    .getByRole('button', { name: t.save })
    .click()

  await expect(page).toHaveURL(/\/environment\/providers$/, {
    timeout: 10_000,
  })
  const created = page.locator('[data-provider="e2e-provider-real"]')
  await expect(created).toBeVisible({ timeout: 10_000 })
  await expect(created).toContainText('E2E Provider')
  await expect(created).toContainText('https://api.e2e.real/v1')
  await expect(created).toContainText('e2e-model')

  // Документ сохранён в библиотеке ядра
  const documentResponse = await page.request.get(
    '/api/v1/providers/e2e-provider-real',
  )
  expect(documentResponse.ok()).toBeTruthy()
  const envelope = (await documentResponse.json()) as {
    document: { title: string; defaultModel: string }
    hash: string
  }
  expect(envelope.document.title).toBe('E2E Provider')
  expect(envelope.document.defaultModel).toBe('e2e-model')
  expect(envelope.hash).not.toBe('')

  await created.getByRole('link', { name: t.edit }).click()
  await expect(page).toHaveURL(/\/environment\/providers\/e2e-provider-real$/)
  await expect(page.getByRole('heading', { name: t.editTitle })).toBeVisible()
  await page
    .getByRole('textbox', { name: t.fieldTitle })
    .fill('E2E Provider Updated')
  await page
    .getByRole('region', { name: t.formRegion })
    .getByRole('button', { name: t.save })
    .click()
  await expect(page.getByText(t.saved)).toBeVisible({ timeout: 10_000 })

  await page.getByRole('button', { name: t.back }).click()
  await expect(
    page.locator('[data-provider="e2e-provider-real"]'),
  ).toContainText('E2E Provider Updated')
})

test('карточка песочницы в демо: вкладка провайдера скрыта для shell с пояснением', async ({
  page,
}) => {
  const t = text()
  await page.goto('/sandboxes/dotnet10')
  await expect(
    page.getByRole('heading', { name: t.cardTitle, level: 1 }),
  ).toBeVisible()
  await expect(page.getByText(t.shellNote)).toBeVisible()
  await expect(page.getByRole('tab', { name: t.providerTab })).toHaveCount(0)

  // Маршрут провайдера песочницы в демо отвечает списком провайдеров
  const response = await page.request.get('/api/v1/sandboxes/dotnet10/provider')
  expect(response.ok()).toBeTruthy()
  const view = (await response.json()) as {
    candidates: string[]
    agentSupported: boolean
  }
  expect(view.candidates).toContain('demo-cloud')
  expect(view.candidates).toContain('demo-local')
  expect(view.agentSupported).toBe(false)
})

test('провайдер в демо: модели с сервера и проверка ключа (FR-PRV-03, FR-SEC-05)', async ({
  page,
}) => {
  const t = text()
  await page.goto('/environment/providers')
  await page
    .locator('[data-provider="demo-cloud"]')
    .getByRole('link', { name: t.edit })
    .click()
  await expect(page).toHaveURL(/\/environment\/providers\/demo-cloud$/)

  // В демо-записи нет работающих песочниц: диалог объясняет причину
  await page.getByRole('button', { name: t.modelsFetch }).click()
  const models = page.getByRole('dialog', { name: t.modelsFetchTitle })
  await expect(models.getByText(t.noRunning)).toBeVisible()
  await expect(
    models.getByRole('button', { name: t.modelsFetchRun }),
  ).toBeDisabled()
  await page.keyboard.press('Escape')
  await expect(models).not.toBeVisible()

  // Сам запрос — на уровне API демо-ядра: список читается из работающей
  // демо-песочницы, записанные у провайдера модели перечислены в existing
  const fetched = await page.request.post(
    '/api/v1/providers/demo-cloud/models/fetch',
    { headers: { 'X-Sbx-Studio': '1' }, data: { sandbox: 'demo-tls' } },
  )
  expect(fetched.status()).toBe(200)
  const body = (await fetched.json()) as {
    models: Array<{ id: string }>
    existing: string[]
    format: string
  }
  expect(body.format).toBe('openai')
  expect(body.models.map((model) => model.id)).toEqual([
    'demo-large',
    'demo-fast',
    'demo-model-a',
    'demo-model-b',
  ])
  expect(body.existing).toEqual(['demo-large', 'demo-fast'])

  // Проверка ключа: операция secret.check завершается вердиктом «работает»
  const submitted = await page.request.post(
    '/api/v1/sandboxes/demo-tls/key-check',
    { headers: { 'X-Sbx-Studio': '1' }, data: { provider: 'demo-cloud' } },
  )
  expect(submitted.status()).toBe(202)
  const operation = (await submitted.json()) as { id: string; type: string }
  expect(operation.type).toBe('secret.check')
  await expect
    .poll(
      async () => {
        const response = await page.request.get(
          `/api/v1/operations/${operation.id}`,
        )
        const current = (await response.json()) as {
          status: string
          steps: Array<{ id: string; detail?: { verdict?: string } }>
        }
        const verdict = current.steps.find((step) => step.id === 'verdict')
        return verdict?.detail?.verdict ?? current.status
      },
      { timeout: 15_000 },
    )
    .toBe('ok')
})
