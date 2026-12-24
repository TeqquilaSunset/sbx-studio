import { expect, test } from '@playwright/test'

// Вкладка «Файлы» на настоящем ядре в демо-режиме (FR-SBX-06): песочница
// dotnet10 в записях остановлена — вкладки «Файлы» у неё нет, а старый адрес
// ?tab=files открывает «Обзор».

import { lang, skipWithoutCore } from './helpers'

skipWithoutCore(test)

const TEXT = {
  ru: {
    cardTitle: 'Песочница: dotnet10',
    overviewTab: 'Обзор',
    filesTab: 'Файлы',
    workspaces: 'Рабочие папки',
    note: 'Только просмотр: выгрузка и загрузка файлов не входят в эту версию.',
  },
  en: {
    cardTitle: 'Sandbox: dotnet10',
    overviewTab: 'Overview',
    filesTab: 'Files',
    workspaces: 'Working folders',
    note: 'Read-only: uploading and downloading files are not part of this version.',
  },
} as const

function text() {
  return TEXT[lang()]
}

test('у остановленной песочницы нет вкладки «Файлы»; ?tab=files открывает «Обзор»', async ({
  page,
}) => {
  const t = text()
  await page.goto('/sandboxes/dotnet10?tab=files')
  await expect(
    page.getByRole('heading', { name: t.cardTitle, level: 1 }),
  ).toBeVisible()
  await expect(page.getByRole('tab', { name: t.overviewTab })).toHaveAttribute(
    'aria-selected',
    'true',
  )
  await expect(
    page.getByRole('tab', { name: t.filesTab, exact: true }),
  ).toHaveCount(0)
  await expect(
    page.getByRole('tabpanel').getByText(t.workspaces, { exact: true }),
  ).toBeVisible()
  await expect(page.getByText(t.note)).toHaveCount(0)
})
