import { expect, test } from '@playwright/test'

// Вкладки «Состояние» и «Журнал» карточки песочницы на настоящем ядре в
// демо-режиме (FR-SBX-06, T-2.5): сведения inspect для dotnet10 и пояснение
// об остановленной песочнице во вкладке журнала.

import { lang, skipWithoutCore } from './helpers'

skipWithoutCore(test)

const TEXT = {
  ru: {
    cardTitle: 'Песочница: dotnet10',
    idLabel: 'Идентификатор',
    agentLabel: 'Агент',
    imageLabel: 'Образ',
    id: '883df483-cba0-42fd-8b11-867d7eb80521',
    agent: 'shell',
    image: 'sandbox-kit-assembled:f077195d569e4632',
    stopped: 'остановлена',
    agentTitle: 'Журнал сервера агента',
    agentStopped: 'Песочница остановлена — журнал внутри неё недоступен.',
  },
  en: {
    cardTitle: 'Sandbox: dotnet10',
    idLabel: 'ID',
    agentLabel: 'Agent',
    imageLabel: 'Image',
    id: '883df483-cba0-42fd-8b11-867d7eb80521',
    agent: 'shell',
    image: 'sandbox-kit-assembled:f077195d569e4632',
    stopped: 'stopped',
    agentTitle: 'Agent server log',
    agentStopped: 'The sandbox is stopped — its log is not available.',
  },
} as const

function text() {
  return TEXT[lang()]
}

test('вкладка «Состояние» показывает сведения dotnet10 из inspect', async ({
  page,
}) => {
  const t = text()
  await page.goto('/sandboxes/dotnet10?tab=state')
  await expect(
    page.getByRole('heading', { name: t.cardTitle, level: 1 }),
  ).toBeVisible()

  await expect(page.getByText(t.idLabel, { exact: true })).toBeVisible()
  await expect(page.getByText(t.id)).toBeVisible()
  await expect(page.getByText(t.agentLabel, { exact: true })).toBeVisible()
  await expect(page.getByText(t.agent, { exact: true })).toBeVisible()
  await expect(page.getByText(t.imageLabel, { exact: true })).toBeVisible()
  await expect(page.getByText(t.image)).toBeVisible()
  await expect(page.getByText(t.stopped, { exact: true }).first()).toBeVisible()
})

test('вкладка «Журнал» объясняет, что песочница остановлена', async ({
  page,
}) => {
  const t = text()
  await page.goto('/sandboxes/dotnet10?tab=journal')
  await expect(
    page.getByRole('heading', { name: t.cardTitle, level: 1 }),
  ).toBeVisible()

  await expect(page.getByText(t.agentTitle)).toBeVisible()
  await expect(page.getByText(t.agentStopped)).toBeVisible()
})
