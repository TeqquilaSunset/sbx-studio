// Сквозные сценарии хранилищ (T-3.1.12, режим-заглушка): список хранилищ
// открывает каталог с выпусками и демо-пояснением, редактор образа
// показывает публикации и диалог публикации с предпросмотром паспорта.

import { expect, test } from '@playwright/test'

test.use({ locale: 'ru-RU' })

test.describe('Хранилища и каталог', () => {
  test('каталог хранилища: выпуски, поиск и демо-пояснение', async ({
    page,
  }) => {
    await page.goto('/distribution/stores')
    await expect(
      page.getByRole('heading', { name: 'Хранилища', level: 1 }),
    ).toBeVisible()
    const nexus = page.locator('article[data-store-id="corp-nexus"]')
    await expect(nexus).toBeVisible()
    await nexus.getByRole('link', { name: 'Каталог' }).click()
    await expect(
      page.getByRole('heading', {
        name: 'Каталог: Корпоративный Nexus',
        level: 1,
      }),
    ).toBeVisible()
    await expect(
      page.getByText(
        'Демо-режим: скачивание образов недоступно без настоящего sbx.',
      ),
    ).toBeVisible()

    const current = page.locator('[data-catalog-item="dotnet10:1.0.0"]')
    await expect(current).toContainText('На машине')
    await expect(current).toContainText('Опубликован')
    const old = page.locator('[data-catalog-item="dotnet10:0.9.0"]')
    await expect(old).toContainText('Нет на машине')
    await expect(
      page.getByRole('button', { name: 'Скачать на машину' }),
    ).toHaveCount(0)

    await page.getByLabel('Поиск по каталогу').fill('corp-oc')
    await expect(
      page.locator('[data-catalog-item="corp-oc:1.0.0"]'),
    ).toBeVisible()
    await expect(
      page.locator('[data-catalog-item="dotnet10:1.0.0"]'),
    ).toHaveCount(0)

    await page.getByRole('link', { name: 'К списку хранилищ' }).click()
    await expect(
      page.getByRole('heading', { name: 'Хранилища', level: 1 }),
    ).toBeVisible()
  })

  test('редактор образа: публикации и диалог публикации с паспортом', async ({
    page,
  }) => {
    await page.goto('/images?image=dotnet10')
    await expect(
      page.getByRole('heading', { name: /\.NET 10 SDK/ }),
    ).toBeVisible()
    await page.getByRole('tab', { name: 'Шаблон и тар' }).click()
    const block = page.getByTestId('publications-block')
    await expect(block).toBeVisible()
    await expect(block.getByText('Опубликован').first()).toBeVisible()

    await page.getByRole('button', { name: 'Ещё' }).click()
    await page
      .getByRole('menuitem', { name: 'Опубликовать в хранилище…' })
      .click()
    const dialog = page.getByRole('dialog', {
      name: 'Опубликовать в хранилище',
    })
    await expect(dialog).toBeVisible()
    await expect(dialog.getByText('Состав паспорта')).toBeVisible()
    await expect(
      dialog.getByText(
        'Демо-режим: публикация в хранилище недоступна без настоящего sbx.',
      ),
    ).toBeVisible()
    await expect(
      dialog.getByRole('button', { name: 'Опубликовать' }),
    ).toBeDisabled()
  })
})

test.describe('Профиль компании — заглушка (T-3.14.16, FR-REG-14)', () => {
  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => {
      ;(
        window as unknown as { sbxMockEnvironment?: string }
      ).sbxMockEnvironment = 'editable'
    })
  })

  test('предпросмотр изменений из карточки хранилища и применение одной операцией', async ({
    page,
  }) => {
    await page.goto('/distribution/stores')
    const nexus = page.locator('article[data-store-id="corp-nexus"]')
    await expect(nexus).toBeVisible()
    await nexus.getByRole('button', { name: 'Профиль компании…' }).click()

    const dialog = page.getByRole('dialog', { name: 'Профиль компании' })
    await expect(dialog).toBeVisible()
    await expect(
      dialog.getByText('Профиль компании «Демо» · версия 2027.01'),
    ).toBeVisible()
    await expect(dialog.getByText('Что изменится')).toBeVisible()
    await expect(dialog.locator('[data-change-id="sbx.proxy"]')).toContainText(
      'http://proxy.corp.example:8080',
    )
    await expect(dialog.getByText('Без изменений: 5')).toBeVisible()

    await dialog.getByRole('button', { name: 'Применить' }).click()
    await expect(dialog.getByText('Профиль компании применён')).toBeVisible()
    await expect(dialog.getByTestId('company-restart-warning')).toBeVisible()
    await dialog.getByRole('button', { name: 'Готово' }).click()
    await expect(dialog).toHaveCount(0)
  })
})
