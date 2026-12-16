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
    nameLabel: 'Имя провайдера',
    fieldTitle: 'Название',
    endpoint: 'Адрес',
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
    back: 'К списку',
    local: 'на этой машине',
    keyAbsent: 'ключ не записан: DEMO_CLOUD_API_KEY',
    shellNote: /вкладки «Провайдер» и «Сервер» скрыты/,
    cardTitle: 'Песочница: dotnet10',
    providerTab: 'Провайдер',
    demoCloudTitle: 'Демо-облако',
    endpointCloud: 'https://api.demo-cloud.test/v1',
    endpointLocal: 'http://localhost:11434/v1',
  },
  en: {
    title: 'Providers',
    create: 'Create provider',
    newTitle: 'New provider',
    nameLabel: 'Provider name',
    fieldTitle: 'Title',
    endpoint: 'Endpoint',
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
    back: 'Back to list',
    local: 'on this machine',
    keyAbsent: 'key not saved: DEMO_CLOUD_API_KEY',
    shellNote: /Provider.*and.*Server.*tabs are hidden/,
    cardTitle: 'Sandbox: dotnet10',
    providerTab: 'Provider',
    demoCloudTitle: 'Демо-облако',
    endpointCloud: 'https://api.demo-cloud.test/v1',
    endpointLocal: 'http://localhost:11434/v1',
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
  await page.getByLabel(t.nameLabel).fill('e2e-provider-real')
  await page.getByLabel(t.fieldTitle, { exact: true }).fill('E2E Provider')
  await page
    .getByLabel(t.endpoint, { exact: true })
    .fill('https://api.e2e.real/v1')
  await page.getByRole('button', { name: t.addModel }).click()
  await page.getByLabel(t.modelId).fill('e2e-model')
  await page.getByLabel(t.modelTitle).fill('E2E Model')
  await page.getByLabel(t.modelContext).fill('8192')
  await page.getByLabel(t.modelOutput).fill('2048')
  await page
    .getByLabel(t.defaultModel, { exact: true })
    .selectOption('e2e-model')
  await page.getByRole('button', { name: t.save }).click()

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
    .getByLabel(t.fieldTitle, { exact: true })
    .fill('E2E Provider Updated')
  await page.getByRole('button', { name: t.save }).click()
  await expect(page.getByText(t.saved)).toBeVisible({ timeout: 10_000 })

  await page.getByRole('link', { name: t.back }).click()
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
