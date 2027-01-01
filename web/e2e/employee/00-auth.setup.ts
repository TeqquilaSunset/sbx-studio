import { expect, test } from '@playwright/test'

// Вход по билету для дымового прохода режима сотрудника (свежий каталог
// данных): обмен билета один раз на проход, cookie сохраняется для сценария.
// Чистая установка открывает режим сотрудника и ведёт `/` в каталог.

import {
  lang,
  openWithTicket,
  patchSettings,
  skipWithoutCore,
} from '../real/helpers'

skipWithoutCore(test)

test('вход по билету: чистый старт открывает каталог, язык прохода сохраняется', async ({
  page,
}) => {
  await openWithTicket(page)

  // Чистая установка: `/` ведёт в каталог, «Обзор» не показывается
  await expect(page).toHaveURL(/\/catalog$/)
  await expect(
    page.getByRole('heading', {
      name: lang() === 'en' ? 'Ready images' : 'Готовые образы',
      level: 1,
    }),
  ).toBeVisible()
  await expect(page.getByText('Нет входа')).toHaveCount(0)

  await patchSettings(page.request, { language: lang() })
  await page.goto('/settings')
  await expect(
    page.getByRole('heading', {
      name: lang() === 'en' ? 'Application settings' : 'Настройки приложения',
      level: 1,
    }),
  ).toBeVisible()
  await expect(page.locator('html')).toHaveAttribute('lang', lang())

  await page.context().storageState({
    path: process.env.SBX_E2E_STORAGE_STATE,
  })
})
