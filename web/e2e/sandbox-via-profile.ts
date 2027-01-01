// Общий шаг mock-сценариев: создать и запустить песочницу через профиль
// запуска. Мастер создания песочницы удалён (D-31, T-3.11.7), поэтому
// песочница появляется только запуском профиля: кнопка «Создать профиль
// и запустить» на «Песочницах» → форма профиля → сохранение → запуск.
// Заглушка добавляет запущенную песочницу в список песочниц, так что после
// шага её видят диалоги и карточка. Навигация — по ссылкам приложения:
// состояние заглушки живёт в памяти страницы.
import { expect, type Page } from '@playwright/test'

import { openNavGroup } from './nav-groups'

export async function createSandboxViaProfile(
  page: Page,
  name: string,
  options: { folder?: string } = {},
): Promise<void> {
  await openNavGroup(page, 'Песочницы')
  await page.getByRole('link', { name: 'Созданные' }).click()
  await expect(page).toHaveURL(/\/sandboxes$/)
  await page
    .getByRole('button', { name: 'Создать профиль и запустить' })
    .click()
  await expect(page).toHaveURL(/\/runs\/new\?launch=1$/)

  await page.getByLabel('Идентификатор', { exact: true }).fill(name)
  await page.getByLabel(/^Образ/).selectOption('opencode')
  // Имя песочницы по умолчанию — имя образа; называем её именем сценария
  await page.getByLabel('Имя песочницы', { exact: true }).fill(name)
  await page
    .getByLabel('Основная папка', { exact: true })
    .fill(options.folder ?? 'C:/work/proj')
  await page.getByRole('button', { name: 'Сохранить', exact: true }).click()
  // Сохранение остаётся на форме профиля по адресу /runs/<id>; к списку —
  // по меню (перезагрузка потеряла бы состояние заглушки)
  await expect(page).toHaveURL(new RegExp(`/runs/${name}$`))
  await page
    .getByRole('navigation', { name: 'sbx-studio' })
    .getByRole('link', { name: 'Профили запуска' })
    .click()
  await expect(page).toHaveURL(/\/runs$/)

  const card = page.locator(
    `[data-testid="profile-card"][data-profile-id="${name}"]`,
  )
  await expect(card).toBeVisible()
  await card.getByRole('button', { name: 'Запустить' }).click()
  const dialog = page.getByRole('dialog', { name: `Запуск: ${name}` })
  await expect(dialog).toBeVisible()
  await expect(dialog.getByTestId('launch-success')).toBeVisible({
    timeout: 15_000,
  })
  await dialog.getByRole('button', { name: 'Закрыть' }).last().click()
  await expect(dialog).toHaveCount(0)
}
