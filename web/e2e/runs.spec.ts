// Сквозные сценарии запусков на режиме-заглушке (VITE_API_MODE=mock):
// редактируемая заглушка (window.sbxMockEnvironment = 'editable') позволяет
// создать профиль, запустить его панелью прогресса до адреса и удалить.

import { expect, test } from '@playwright/test'

test.use({ locale: 'ru-RU' })

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    ;(window as unknown as { sbxMockEnvironment?: string }).sbxMockEnvironment =
      'editable'
  })
})

test.describe('Профили запуска', () => {
  test('создать профиль → запустить → панель прошла шаги → адрес → удалить', async ({
    page,
  }) => {
    await page.goto('/runs')
    await page.context().grantPermissions(['clipboard-read', 'clipboard-write'])
    await expect(
      page.getByRole('heading', { name: 'Профили запуска', level: 1 }),
    ).toBeVisible()
    await expect(page.getByText('Профилей запуска пока нет')).toBeVisible()

    await page.getByRole('button', { name: 'Создать профиль' }).first().click()
    await expect(
      page.getByRole('heading', { name: 'Новый профиль запуска' }),
    ).toBeVisible()

    await page.getByLabel('Идентификатор', { exact: true }).fill('e2e-run')
    await page.getByLabel('Название', { exact: true }).fill('E2E запуск')
    await page.getByLabel(/^Образ/).selectOption('opencode')
    await page.getByLabel('Основная папка', { exact: true }).fill('C:/work/e2e')
    await page.getByRole('button', { name: 'Сохранить', exact: true }).click()

    // Сохранение не уводит со страницы: профиль открыт по своему адресу
    await expect(page).toHaveURL(/\/runs\/e2e-run$/)
    await expect(page.getByText('Сохранено')).toBeVisible()
    await page
      .getByRole('navigation', { name: 'sbx-studio' })
      .getByRole('link', { name: 'Профили запуска' })
      .click()
    await expect(page).toHaveURL(/\/runs$/)
    const card = page.locator(
      '[data-testid="profile-card"][data-profile-id="e2e-run"]',
    )
    await expect(card).toBeVisible()
    await expect(card).toContainText('E2E запуск')
    await expect(card).toContainText('не создана')

    await card.getByRole('button', { name: 'Запустить' }).click()
    const dialog = page.getByRole('dialog', { name: 'Запуск: E2E запуск' })
    await expect(dialog).toBeVisible()
    await expect(dialog.getByTestId('launch-steps')).toBeVisible()
    await expect(dialog.locator('[data-step-id="check"]')).toHaveAttribute(
      'data-step-status',
      'succeeded',
      { timeout: 4000 },
    )
    await expect(dialog.getByTestId('launch-success')).toBeVisible({
      timeout: 10_000,
    })
    await expect(
      dialog.getByRole('link', { name: 'http://127.0.0.1:4096' }),
    ).toBeVisible()
    await expect(
      dialog.getByRole('button', { name: 'Копировать пароль' }),
    ).toBeVisible()
    await dialog.getByRole('button', { name: 'Копировать пароль' }).click()
    await expect(dialog.getByText('Пароль скопирован в буфер')).toBeVisible()
    await dialog.getByRole('button', { name: 'Закрыть' }).last().click()
    await expect(dialog).toHaveCount(0)

    await expect(card).toContainText('работает')
    await expect(
      card.getByRole('link', { name: 'http://127.0.0.1:4096' }),
    ).toBeVisible()

    await card.getByRole('button', { name: 'Ещё' }).click()
    await card.getByRole('menuitem', { name: 'Удалить…' }).click()
    const confirm = page.getByRole('dialog', {
      name: 'Удалить профиль «E2E запуск»?',
    })
    await expect(confirm).toBeVisible()
    await expect(confirm).toContainText(
      'Профиль запуска «E2E запуск» и его настройки',
    )
    await confirm.getByRole('button', { name: 'Удалить' }).click()
    await expect(card).toHaveCount(0, { timeout: 4000 })
    await expect(page.getByText('Профилей запуска пока нет')).toBeVisible()
  })
})
