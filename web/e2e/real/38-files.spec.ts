import { expect, test } from '@playwright/test'

// Вкладка «Файлы» на настоящем ядре в демо-режиме (FR-SBX-06): песочница
// dotnet10 в записях остановлена — показаны пояснение и примечание о версии
// 0.1, таблицы файлов нет.

import { lang, skipWithoutCore } from './helpers'

skipWithoutCore(test)

const TEXT = {
  ru: {
    stopped: 'Песочница остановлена — файлы внутри неё недоступны.',
    note: 'Версия 0.1 — только просмотр. Выгрузка и загрузка файлов появятся в следующей версии.',
  },
  en: {
    stopped: 'The sandbox is stopped — its files are not available.',
    note: 'Version 0.1 is view-only. Downloading and uploading files come in the next version.',
  },
} as const

function text() {
  return TEXT[lang()]
}

test('вкладка «Файлы» остановленной песочницы: пояснение и примечание о версии 0.1', async ({
  page,
}) => {
  const t = text()
  await page.goto('/sandboxes/dotnet10?tab=files')
  await expect(page.getByText(t.stopped)).toBeVisible()
  await expect(page.getByText(t.note)).toBeVisible()
  await expect(page.getByRole('table')).toHaveCount(0)
})
