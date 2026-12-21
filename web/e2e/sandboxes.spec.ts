// Сквозные сценарии песочниц на режиме-заглушке (VITE_API_MODE=mock):
// редактируемая заглушка (window.sbxMockEnvironment = 'editable') позволяет
// пройти мастер создания до завершения операции и удалить созданную
// песочницу с вводом имени. Тесты идут без настоящего ядра.

import { expect, test } from '@playwright/test'

test.use({ locale: 'ru-RU' })

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    ;(window as unknown as { sbxMockEnvironment?: string }).sbxMockEnvironment =
      'editable'
  })
})

test.describe('Песочницы', () => {
  test('мастер создаёт песочницу через операцию заглушки, затем удаление с вводом имени', async ({
    page,
  }) => {
    await page.goto('/sandboxes')
    await expect(
      page.getByRole('heading', { name: 'Песочницы', level: 1 }),
    ).toBeVisible()
    const table = page.getByTestId('sandboxes-list')
    await expect(table.locator('[data-sandbox-name="dotnet10"]')).toBeVisible()

    await page.getByRole('button', { name: 'Создать песочницу' }).click()
    await expect(
      page.getByRole('heading', { name: 'Мастер создания песочницы' }),
    ).toBeVisible()

    const source = page.getByLabel('Шаблон')
    await expect(source).toBeEnabled()
    await source.selectOption('docker.io/library/dotnet10:1.0.0')
    await page.getByLabel('Имя песочницы').fill('e2e-sandbox')
    await page.getByLabel('Основная папка').fill('C:/work/proj')
    const create = page.getByRole('button', { name: 'Создать', exact: true })
    await expect(create).toBeEnabled()
    await create.click()

    // Операция заглушки завершается, мастер переходит в карточку
    await expect(page).toHaveURL(/\/sandboxes\/e2e-sandbox$/, {
      timeout: 10_000,
    })
    await expect(
      page.getByRole('heading', { name: 'Песочница: e2e-sandbox' }),
    ).toBeVisible()

    // Возврат к списку: созданная песочница на месте
    await page.getByRole('link', { name: 'К списку' }).click()
    await expect(page).toHaveURL(/\/sandboxes$/)
    const row = page
      .getByTestId('sandboxes-list')
      .locator('[data-sandbox-name="e2e-sandbox"]')
    await expect(row).toBeVisible()
    await expect(row).toContainText('работает')

    // Удаление работающей песочницы — ввод имени
    await row.getByRole('button', { name: 'Удалить' }).click()
    const dialog = page.getByRole('dialog', {
      name: 'Удалить песочницу e2e-sandbox?',
    })
    await expect(dialog).toBeVisible()
    const confirm = dialog.getByRole('button', { name: 'Удалить' })
    await expect(confirm).toBeDisabled()
    await dialog
      .getByLabel('Введите имя песочницы e2e-sandbox для подтверждения')
      .fill('e2e-sandbox')
    await expect(confirm).toBeEnabled()
    await confirm.click()

    await expect(row).toHaveCount(0, { timeout: 10_000 })
  })

  test('очистка остановленных: флажки нажимаются, «Выбрать все доступные» выбирает доступных', async ({
    page,
  }) => {
    await page.goto('/sandboxes')
    await page.getByRole('button', { name: 'Очистить остановленные…' }).click()
    const dialog = page.getByRole('dialog', {
      name: 'Очистка остановленных песочниц',
    })
    await expect(dialog).toBeVisible()

    const dotnet = dialog.getByRole('checkbox', {
      name: 'Выбрать песочницу dotnet10',
    })
    const system = dialog.getByRole('checkbox', {
      name: 'Выбрать песочницу sbx-kit-builder',
    })
    const all = dialog.getByRole('checkbox', {
      name: 'Выбрать все доступные',
    })

    // Системная песочница защищена — флажок выключен с пометкой
    await expect(system).toBeDisabled()
    await expect(dialog.getByText('системная — защищена')).toBeVisible()

    // Клик по флажку мышью включается и выключается
    await dotnet.click()
    await expect(dotnet).toBeChecked()
    await expect(dialog.getByText('Выбрано: 1')).toBeVisible()
    await dotnet.click()
    await expect(dotnet).not.toBeChecked()
    await expect(dialog.getByText('Выбрано: 0')).toBeVisible()

    // «Выбрать все доступные» — кликом по подписи
    await dialog.getByText('Выбрать все доступные').click()
    await expect(all).toBeChecked()
    await expect(dotnet).toBeChecked()
    await expect(system).not.toBeChecked()
    await expect(dialog.getByText('Выбрано: 1')).toBeVisible()

    const cleanup = dialog.getByRole('button', { name: 'Очистить' })
    await expect(cleanup).toBeEnabled()
    await cleanup.click()
    await expect(
      page.getByRole('dialog', {
        name: 'Очистить остановленные песочницы (1)?',
      }),
    ).toBeVisible()
  })
})
