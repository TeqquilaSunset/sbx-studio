// Сквозные сценарии раздачи на режиме-заглушке (VITE_API_MODE=mock):
// экран «Раздача» с шаблонами из записей демо и пустыми тарами; список
// образов с новыми колонками, поиском и фильтром по шаблону.

import { expect, test } from '@playwright/test'

test.use({ locale: 'ru-RU' })

test.describe('Раздача', () => {
  test('маршрут /distribution/tars открывает разделы таров и шаблонов', async ({
    page,
  }) => {
    await page.goto('/distribution/tars')
    await expect(
      page.getByRole('heading', { name: 'Раздача', level: 1 }),
    ).toBeVisible()
    await expect(page.getByText('Экран в разработке')).toHaveCount(0)
    await expect(
      page.getByRole('heading', { name: 'Тары', level: 2 }),
    ).toBeVisible()
    await expect(
      page.getByRole('heading', { name: 'Шаблоны sbx', level: 2 }),
    ).toBeVisible()

    await expect(page.getByText('Таров пока нет')).toBeVisible()
    await expect(
      page.getByText(/Демо-режим: экспорт и импорт таров недоступны/),
    ).toBeVisible()
    await expect(
      page.getByRole('button', { name: 'Экспортировать тар' }),
    ).toHaveCount(0)

    const templates = page.getByRole('table', { name: 'Шаблоны sbx' })
    await expect(templates).toBeVisible()
    await expect(
      templates.getByText('docker.io/library/dotnet10:1.0.0'),
    ).toBeVisible()
    await expect(
      templates.getByRole('link', { name: 'dotnet10' }).first(),
    ).toBeVisible()
    await expect(
      templates.getByRole('button', { name: 'Удалить' }),
    ).toHaveCount(0)
  })

  test('список образов: новые колонки, поиск и фильтр по шаблону', async ({
    page,
  }) => {
    await page.goto('/images')
    await expect(
      page.getByRole('heading', { name: 'Образы', level: 1 }),
    ).toBeVisible()
    for (const column of [
      'Шаблон',
      'Тар',
      'Последние проверки',
      'Валидность',
      'Песочницы',
    ]) {
      await expect(
        page.getByRole('columnheader', { name: column }),
      ).toBeVisible()
    }

    // Поиск по инструментам: образ без python скрывается
    await page.getByLabel('Поиск по образам').fill('python')
    await expect(page.locator('[data-image-id="dotnet10"]')).toBeVisible()
    await expect(page.locator('[data-image-id="opencode"]')).toHaveCount(0)

    // Фильтр: шаблон есть только у dotnet10
    await page.getByLabel('Поиск по образам').fill('')
    await page.getByRole('radio', { name: 'Есть шаблон' }).check()
    await expect(page.locator('[data-image-id="dotnet10"]')).toBeVisible()
    await expect(page.locator('[data-image-id="legacy"]')).toHaveCount(0)
  })
})
