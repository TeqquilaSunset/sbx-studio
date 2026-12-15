import { expect, test } from '@playwright/test'

// Каркас и обзор (9.3.1): метка демо в верхней строке; окружение — версии
// из записей демо-режима. Последние операции проверяются после сценариев
// образов и операций (50-overview.spec.ts) — к тому моменту они есть.

import { markNoReload, noReloadKept, t, skipWithoutCore } from './helpers'

// Режим-заглушка собирает весь каталог e2e: без ядра сценарий пропускается
skipWithoutCore(test)

test('метка демо-режима видна в каркасе, обзор показывает окружение', async ({
  page,
}) => {
  await page.goto('/')
  await expect(page.getByRole('heading', { name: t('overview') })).toBeVisible()

  // Постоянная метка «Демо: без настоящего sbx» (10.12)
  await expect(page.getByText(t('demoMark')).first()).toBeVisible()

  // Окружение: строки статуса ядра и демона sbx из демо-записей
  await expect(page.getByText(t('version'))).toBeVisible()
  await expect(page.getByText(t('client'))).toBeVisible()
  await expect(page.getByText(t('daemon'))).toBeVisible()

  // Данные приходят и обновляются без перезагрузки страницы
  await markNoReload(page)
  await expect(page.getByText(t('daemonRunning')).first()).toBeVisible()
  await expect(await noReloadKept(page)).toBe(true)
})
