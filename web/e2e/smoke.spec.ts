import { expect, test } from '@playwright/test'

// NFR-L10N-01: язык интерфейса по умолчанию — язык ОС; в этих сценариях
// локаль браузера зафиксирована как русская, тексты проверяются на русском.
test.use({ locale: 'ru-RU' })

test('главная страница открывается и показывает обзор', async ({ page }) => {
  await page.goto('/')
  await expect(page).toHaveTitle('Обзор — sbx-studio')
  await expect(page.getByRole('heading', { name: 'Обзор' })).toBeVisible()
  // Сводная строка панели здоровья из заглушки
  await expect(page.getByTestId('health-summary')).toContainText('sbx 0.56.0')
})
