// Сквозные сценарии образов (T-1.8.3): открыть образ и проверить его,
// форма и исходник — один документ, предпросмотр рендера. Тесты идут на
// режиме-заглушке (VITE_API_MODE=mock), без настоящего ядра.

import { expect, test } from '@playwright/test'

// NFR-L10N-01: язык интерфейса по умолчанию — язык ОС; в этих сценариях
// локаль браузера зафиксирована как русская, тексты проверяются на русском.
test.use({ locale: 'ru-RU' })

test.describe('Образы', () => {
  test('открыть образ и проверить его: проблемы с переходом к строке', async ({
    page,
  }) => {
    await page.goto('/images')
    await expect(page.getByRole('heading', { name: 'Образы' })).toBeVisible()
    // Строка образа: у нескольких колонок в тексте встречается идентификатор
    await expect(page.locator('[data-image-id="dotnet10"]')).toBeVisible()

    await page
      .getByRole('row', { name: /legacy/ })
      .getByRole('button', { name: 'Открыть' })
      .click()
    await expect(
      page.getByText('images/legacy.yaml', { exact: true }),
    ).toBeVisible()

    await page.getByRole('tab', { name: /Проверки/ }).click()
    await page.getByRole('button', { name: 'Проверить', exact: true }).click()

    await expect(page.getByText(/Схема в записи не нужна/)).toBeVisible()
    await expect(
      page.getByText(/Инструмент «python» встречается дважды/),
    ).toBeVisible()
    await expect(
      page.getByText(/Имя переменной «2BAD_NAME» не подходит/),
    ).toBeVisible()

    await page
      .getByRole('button', { name: /строка \d+/ })
      .first()
      .click()
    await expect(page.locator('.bg-accent-bg')).toBeVisible()
  })

  test('форма и исходник показывают один документ', async ({ page }) => {
    await page.goto('/images')
    await page
      .getByRole('row', { name: /dotnet10/ })
      .getByRole('button', { name: 'Открыть' })
      .click()
    await expect(
      page.getByText('images/dotnet10.yaml', { exact: true }),
    ).toBeVisible()

    // Исходник — отдельная вкладка и по умолчанию закрыт
    await expect(page.locator('div[role="document"]')).toHaveCount(0)
    await page.getByRole('tab', { name: 'Исходник' }).click()
    const source = page.locator('div[role="document"]')
    await expect(source).toContainText('DOTNET_CLI_TELEMETRY_OPTOUT')

    // Правка формы не попадает в исходник до сохранения
    await page.getByRole('tab', { name: 'Основное' }).click()
    const title = page.getByLabel('Название')
    await title.fill('Переименованный образ')
    await page.getByRole('tab', { name: 'Исходник' }).click()
    await expect(source).toContainText('.NET 10 SDK + OpenCode')
    await expect(source).not.toContainText('Переименованный образ')

    // «Сохранить» редактора — в закреплённой полосе действий (T-3.12.19)
    await page
      .getByRole('region', { name: 'Действия формы' })
      .getByRole('button', { name: 'Сохранить', exact: true })
      .click()
    await expect(source).toContainText('Переименованный образ')
  })

  test('предпросмотр рендера: файлы кита', async ({ page }) => {
    await page.goto('/images')
    await page
      .getByRole('row', { name: /dotnet10/ })
      .getByRole('button', { name: 'Открыть' })
      .click()
    await expect(
      page.getByText('images/dotnet10.yaml', { exact: true }),
    ).toBeVisible()

    await page.getByRole('tab', { name: /Проверки/ }).click()
    await page.getByRole('button', { name: 'Предпросмотр рендера' }).click()

    await expect(page.getByText('Файлы кита')).toBeVisible()
    await expect(page.getByRole('button', { name: /kit\.yaml$/ })).toBeVisible()
    await expect(
      page.getByRole('button', { name: /Dockerfile$/ }),
    ).toBeVisible()
  })

  test('вкладка «Шаблон и тар»: состояние образа и демо-режим', async ({
    page,
  }) => {
    await page.goto('/images')
    await page
      .getByRole('row', { name: /dotnet10/ })
      .getByRole('button', { name: 'Открыть' })
      .click()
    await expect(
      page.getByText('images/dotnet10.yaml', { exact: true }),
    ).toBeVisible()

    // Вкладка есть только у сохранённого образа (T-3.11.10)
    await page.getByRole('tab', { name: 'Шаблон и тар' }).click()

    // Шаблон из записей демо найден по образу (первая совпавшая запись)
    await expect(page.getByText('127.0.0.1:8083/dotnet10:1.0.0')).toBeVisible()

    // Таров в демо нет — состояние и пояснение вместо действий
    await expect(page.getByText('Тара нет')).toBeVisible()
    await expect(
      page.getByText(/Демо-режим: удаление шаблона и действия с таром/),
    ).toBeVisible()
    await expect(
      page.getByRole('button', { name: 'Удалить шаблон' }),
    ).toHaveCount(0)
    await expect(
      page.getByRole('button', { name: 'Экспортировать в тар…' }),
    ).toHaveCount(0)
    await expect(
      page.getByRole('button', { name: 'Копировать в папку…' }),
    ).toHaveCount(0)
    await expect(
      page.getByRole('button', { name: 'Опубликовать на GitHub…' }),
    ).toHaveCount(0)
  })
})
