import { expect, test } from '@playwright/test'

test('главная страница открывается и показывает обзор', async ({ page }) => {
  await page.goto('/')
  await expect(page).toHaveTitle('sbx-studio')
  await expect(page.getByRole('heading', { name: 'Обзор' })).toBeVisible()
  // Состояние окружения по SystemStatus из режима-заглушки
  await expect(page.getByText('Версия ядра')).toBeVisible()
})
