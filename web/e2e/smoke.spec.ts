import { expect, test } from '@playwright/test'

test('главная страница открывается и показывает заголовок', async ({
  page,
}) => {
  await page.goto('/')
  await expect(page).toHaveTitle('sbx-studio')
  await expect(page.getByRole('heading', { name: 'sbx-studio' })).toBeVisible()
})
