// Сквозной сценарий проверки TLS на режиме-заглушке (VITE_API_MODE=mock):
// редактируемая заглушка создаёт работающую песочницу профилем запуска
// (мастер удалён, D-31), операция cert.tls_check даёт вердикт fix_sandbox,
// кнопка установки вызывает cert.install и после установки приглашает
// повторить проверку.

import { expect, test } from '@playwright/test'

import { openNavGroup } from './nav-groups'
import { createSandboxViaProfile } from './sandbox-via-profile'

test.use({ locale: 'ru-RU' })

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    ;(window as unknown as { sbxMockEnvironment?: string }).sbxMockEnvironment =
      'editable'
  })
})

test.describe('Проверка TLS — заглушка', () => {
  test('вердикт fix_sandbox и установка сертификата из итога', async ({
    page,
  }) => {
    await page.goto('/sandboxes')
    await createSandboxViaProfile(page, 'e2e-tls-check')

    // Запущенная песочница появляется в списке — строка открывает карточку
    await openNavGroup(page, 'Песочницы')
    await page.getByRole('link', { name: 'Созданные' }).click()
    const table = page.getByTestId('sandboxes-list')
    await expect(
      table.locator('[data-sandbox-name="e2e-tls-check"]'),
    ).toBeVisible()
    await table
      .locator('[data-sandbox-name="e2e-tls-check"]')
      .getByRole('link', { name: 'e2e-tls-check', exact: true })
      .click()
    await expect(
      page.getByRole('heading', { name: 'Песочница: e2e-tls-check' }),
    ).toBeVisible()

    await page.getByRole('tab', { name: 'Сертификаты' }).click()
    const panel = page.getByTestId('tls-check-panel')
    await expect(panel).toBeVisible()
    await expect(
      panel.getByRole('heading', {
        name: 'Проверка TLS: провайдер demo-cloud · api.demo-cloud.test:443 · песочница e2e-tls-check',
      }),
    ).toBeVisible()
    await expect(panel.getByLabel('Провайдер')).toHaveValue('demo-cloud')

    await panel.getByRole('button', { name: 'Запустить' }).click()
    await expect(
      panel.getByText(/Запрос из песочницы не прошёл проверку цепочки TLS/),
    ).toBeVisible({ timeout: 10_000 })
    const install = panel.getByRole('button', {
      name: 'Установить demo-ca в песочницу',
    })
    await expect(install).toBeVisible()
    await install.click()
    await expect(
      panel.getByText(
        'Сертификат demo-ca установлен в песочницу. Повторите проверку.',
      ),
    ).toBeVisible({ timeout: 10_000 })
  })
})
