// Сквозные сценарии песочниц на режиме-заглушке (VITE_API_MODE=mock):
// создание песочницы — только через профиль запуска (мастер удалён,
// D-31, T-3.11.7): кнопка «Создать профиль и запустить» ведёт в форму
// профиля, запуск создаёт песочницу, затем профиль удаляется.
// Редактируемая заглушка (window.sbxMockEnvironment = 'editable')
// позволяет пройти запуск до адреса. Тесты идут без настоящего ядра.

import { expect, test } from '@playwright/test'

test.use({ locale: 'ru-RU' })

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    ;(window as unknown as { sbxMockEnvironment?: string }).sbxMockEnvironment =
      'editable'
  })
})

test.describe('Песочницы', () => {
  test('«Создать профиль и запустить» ведёт в форму профиля; запуск создаёт песочницу, затем удаление', async ({
    page,
  }) => {
    await page.goto('/sandboxes')
    await expect(
      page.getByRole('heading', { name: 'Песочницы', level: 1 }),
    ).toBeVisible()
    const table = page.getByTestId('sandboxes-list')
    await expect(table.locator('[data-sandbox-name="dotnet10"]')).toBeVisible()

    // Кнопка создания ведёт в форму профиля запуска
    await page
      .getByRole('button', { name: 'Создать профиль и запустить' })
      .click()
    await expect(page).toHaveURL(/\/runs\/new\?launch=1$/)
    await expect(
      page.getByRole('heading', { name: 'Новый профиль запуска' }),
    ).toBeVisible()

    const id = 'e2e-sandbox'
    await page.getByLabel('Идентификатор', { exact: true }).fill(id)
    await page.getByLabel(/^Образ/).selectOption('opencode')
    await page
      .getByLabel('Основная папка', { exact: true })
      .fill('C:/work/proj')
    await page.getByRole('button', { name: 'Сохранить', exact: true }).click()

    // Профиль сохранён: форма остаётся по своему адресу, к списку — по меню
    await expect(page).toHaveURL(new RegExp(`/runs/${id}$`))
    await page
      .getByRole('navigation', { name: 'sbx-studio' })
      .getByRole('link', { name: 'Профили запуска' })
      .click()
    await expect(page).toHaveURL(/\/runs$/)
    const card = page.locator(
      `[data-testid="profile-card"][data-profile-id="${id}"]`,
    )
    await expect(card).toBeVisible()
    await card.getByRole('button', { name: 'Запустить' }).click()
    const dialog = page.getByRole('dialog', { name: `Запуск: ${id}` })
    await expect(dialog).toBeVisible()
    await expect(dialog.getByTestId('launch-success')).toBeVisible({
      timeout: 10_000,
    })
    await dialog.getByRole('button', { name: 'Закрыть' }).last().click()
    await expect(dialog).toHaveCount(0)
    await expect(card).toContainText('работает')

    // Удаление профиля: песочница не трогается, профиль исчезает
    await card.getByRole('button', { name: 'Ещё' }).click()
    await card.getByRole('menuitem', { name: 'Удалить…' }).click()
    const confirm = page.getByRole('dialog', {
      name: `Удалить профиль «${id}»?`,
    })
    await expect(confirm).toBeVisible()
    // Имя песочницы по умолчанию — имя образа
    await expect(confirm).toContainText('Песочница «opencode» не удаляется')
    await confirm.getByRole('button', { name: 'Удалить' }).click()
    await expect(card).toHaveCount(0, { timeout: 10_000 })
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
