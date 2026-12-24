// NFR-L10N-01: по умолчанию язык интерфейса — язык ОС (локаль браузера),
// без действий пользователя. Тесты идут на режиме-заглушке (VITE_API_MODE=mock),
// настройки которой по умолчанию language: «auto».

import { expect, test } from '@playwright/test'

test.describe('язык ОС — английский', () => {
  test.use({ locale: 'en-US' })

  test('интерфейс сразу на английском, атрибут lang — en', async ({ page }) => {
    await page.goto('/')
    await expect(page.locator('html')).toHaveAttribute('lang', 'en')
    await expect(page.getByRole('heading', { name: 'Overview' })).toBeVisible()
    // Каркас тоже переведён: группа меню и её пункт на английском
    await page.getByRole('button', { name: 'Settings' }).click()
    await expect(
      page.getByRole('link', { name: 'Application settings' }),
    ).toBeVisible()
  })
})

test.describe('язык ОС — русский', () => {
  test.use({ locale: 'ru-RU' })

  test('интерфейс сразу на русском, атрибут lang — ru', async ({ page }) => {
    await page.goto('/')
    await expect(page.locator('html')).toHaveAttribute('lang', 'ru')
    await expect(page.getByRole('heading', { name: 'Обзор' })).toBeVisible()
    await page.getByRole('button', { name: 'Настройки' }).click()
    await expect(
      page.getByRole('link', { name: 'Настройки приложения' }),
    ).toBeVisible()
  })
})
