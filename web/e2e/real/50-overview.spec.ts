import { expect, test } from '@playwright/test'

// Обзор (9.3.1): последние операции после сценариев образов и операций;
// клик по операции открывает журнал.

import { t, skipWithoutCore } from './helpers'

// Режим-заглушка собирает весь каталог e2e: без ядра сценарий пропускается
skipWithoutCore(test)

test('обзор: последние операции есть, клик открывает журнал операции', async ({
  page,
}) => {
  await page.goto('/')
  await expect(page.getByRole('heading', { name: t('overview') })).toBeVisible()
  await expect(
    page.getByRole('heading', { name: t('recentOperations') }),
  ).toBeVisible()

  // К предпросмотру рендера demo-shell из сценариев образов — по журналу
  await page
    .getByRole('button', { name: new RegExp(t('openLogOpPrefix')) })
    .filter({ hasText: new RegExp('demo-shell') })
    .first()
    .click()

  await expect(page).toHaveURL(/\/operations\//)
  await expect(
    page.getByRole('region', { name: t('operationRegion') }),
  ).toBeVisible()
})
