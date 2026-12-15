import { expect, test } from '@playwright/test'

// NFR-L10N-01: язык интерфейса по умолчанию — язык ОС; в этих сценариях
// локаль браузера зафиксирована как русская, тексты проверяются на русском.
test.use({ locale: 'ru-RU' })

test('главная страница открывается и показывает обзор', async ({ page }) => {
  await page.goto('/')
  await expect(page).toHaveTitle('sbx-studio')
  await expect(page.getByRole('heading', { name: 'Обзор' })).toBeVisible()
  // Состояние окружения по SystemStatus из режима-заглушки
  await expect(page.getByText('Версия ядра')).toBeVisible()
})
