import { expect, test } from '@playwright/test'

// Карточка песочницы на настоящем ядре в демо-режиме (FR-SBX-06, T-2.5):
// старые ссылки ?tab=state открывают «Обзор» с раскрытыми «Подробностями»
// (сведения inspect для dotnet10), а у остановленной песочницы нет вкладок
// журнала и файлов — адрес ?tab=journal открывает «Обзор».

import { lang, skipWithoutCore } from './helpers'

skipWithoutCore(test)

const TEXT = {
  ru: {
    cardTitle: 'Песочница: dotnet10',
    idLabel: 'Идентификатор',
    agentLine: 'Агент: shell',
    imageLabel: 'Образ',
    id: '883df483-cba0-42fd-8b11-867d7eb80521',
    image: 'sandbox-kit-assembled:f077195d569e4632',
    stopped: 'остановлена',
    overviewTab: 'Обзор',
    journalTab: 'Журнал',
    filesTab: 'Файлы',
    envTab: 'Переменные',
    certTab: 'Сертификаты',
    agentTitle: 'Журнал сервера агента',
  },
  en: {
    cardTitle: 'Sandbox: dotnet10',
    idLabel: 'ID',
    agentLine: 'Agent: shell',
    imageLabel: 'Image',
    id: '883df483-cba0-42fd-8b11-867d7eb80521',
    image: 'sandbox-kit-assembled:f077195d569e4632',
    stopped: 'stopped',
    overviewTab: 'Overview',
    journalTab: 'Journal',
    filesTab: 'Files',
    envTab: 'Variables',
    certTab: 'Certificates',
    agentTitle: 'Agent server log',
  },
} as const

function text() {
  return TEXT[lang()]
}

test('адрес ?tab=state открывает «Обзор» с раскрытыми «Подробностями» dotnet10', async ({
  page,
}) => {
  const t = text()
  await page.goto('/sandboxes/dotnet10?tab=state')
  await expect(
    page.getByRole('heading', { name: t.cardTitle, level: 1 }),
  ).toBeVisible()
  await expect(page.getByRole('tab', { name: t.overviewTab })).toHaveAttribute(
    'aria-selected',
    'true',
  )

  const details = page.getByTestId('sandbox-details')
  await expect(details).toHaveAttribute('open', '')
  await expect(details.getByText(t.idLabel, { exact: true })).toBeVisible()
  await expect(details.getByText(t.id)).toBeVisible()
  await expect(page.getByText(t.agentLine)).toBeVisible()
  await expect(
    page.getByRole('tabpanel').getByText(t.imageLabel, { exact: true }),
  ).toBeVisible()
  await expect(page.getByText(t.image)).toBeVisible()
  await expect(page.getByText(t.stopped, { exact: true }).first()).toBeVisible()
})

test('у остановленной песочницы нет вкладок журнала и файлов; ?tab=journal открывает «Обзор»', async ({
  page,
}) => {
  const t = text()
  await page.goto('/sandboxes/dotnet10?tab=journal')
  await expect(
    page.getByRole('heading', { name: t.cardTitle, level: 1 }),
  ).toBeVisible()
  await expect(page.getByRole('tab', { name: t.overviewTab })).toHaveAttribute(
    'aria-selected',
    'true',
  )
  for (const tab of [t.journalTab, t.filesTab, t.envTab, t.certTab]) {
    await expect(page.getByRole('tab', { name: tab, exact: true })).toHaveCount(
      0,
    )
  }
  await expect(page.getByText(t.agentTitle)).toHaveCount(0)
})
