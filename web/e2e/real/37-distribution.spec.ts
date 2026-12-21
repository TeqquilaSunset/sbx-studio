import { expect, test } from '@playwright/test'

// Раздача на настоящем ядре в демо-режиме (SC-20, SC-11, T-2.2.2/2.3.6…10,
// T-3.10.10): экран открывает импорт таров и шаблоны из записей демо;
// таблицы таров на экране нет — тар образа переехал в карточку образа.

import { lang, skipWithoutCore } from './helpers'

// Режим-заглушка собирает весь каталог e2e: без ядра сценарий пропускается
skipWithoutCore(test)

const TEXT = {
  ru: {
    distribution: 'Импорт таров и шаблоны',
    importSection: 'Импорт тара',
    templates: 'Шаблоны sbx',
    importDemo: /Демо-режим: импорт таров недоступен/,
    importButton: 'Импортировать тар',
    templatesDemo: /Демо-режим: шаблоны не удаляются/,
    templateDotnet: 'docker.io/library/dotnet10:1.0.0',
    templateBigclean: '127.0.0.1:8083/bigclean:2',
  },
  en: {
    distribution: 'Import tarballs and templates',
    importSection: 'Tarball import',
    templates: 'sbx templates',
    importDemo: /Demo mode: importing tarballs is unavailable/,
    importButton: 'Import tarball',
    templatesDemo: /Demo mode: templates cannot be removed/,
    templateDotnet: 'docker.io/library/dotnet10:1.0.0',
    templateBigclean: '127.0.0.1:8083/bigclean:2',
  },
} as const

test('раздача: импорт таров и шаблоны, записи демо', async ({ page }) => {
  const text = TEXT[lang()]
  await page.goto('/distribution/tars')

  await expect(
    page.getByRole('heading', { name: text.distribution, level: 1 }),
  ).toBeVisible()
  await expect(page.getByText('Экран в разработке')).toHaveCount(0)
  await expect(
    page.getByRole('heading', { name: text.importSection, level: 2 }),
  ).toBeVisible()
  await expect(
    page.getByRole('heading', { name: text.templates, level: 2 }),
  ).toBeVisible()

  // Таблицы таров на «Раздаче» больше нет: тар образа — в карточке образа
  await expect(page.getByRole('table', { name: 'Tarballs' })).toHaveCount(0)

  // Импорт в демо-режиме недоступен — объяснение вместо кнопки
  await expect(page.getByText(text.importDemo)).toBeVisible()
  await expect(
    page.getByRole('button', { name: text.importButton }),
  ).toHaveCount(0)

  // Шаблоны — записи template-ls.json без служебных образов сборщика
  const templates = page.getByRole('table', { name: text.templates })
  await expect(templates).toBeVisible()
  await expect(templates.getByText(text.templateDotnet)).toBeVisible()
  await expect(templates.getByText(text.templateBigclean)).toBeVisible()
  await expect(page.getByText(text.templatesDemo)).toBeVisible()
  await expect(
    templates.getByRole('button', { name: /Удалить|Delete/ }),
  ).toHaveCount(0)
})

const LIST_TEXT = {
  ru: {
    images: 'Образы',
    columns: ['Шаблон', 'Тар', 'Последние проверки', 'Валидность', 'Песочницы'],
  },
  en: {
    images: 'Images',
    columns: ['Template', 'Tarball', 'Last checks', 'Validity', 'Sandboxes'],
  },
} as const

test('образы: список показывает колонки шаблона, тара, проверок, валидности и песочниц', async ({
  page,
}) => {
  const text = LIST_TEXT[lang()]
  await page.goto('/images')

  await expect(
    page.getByRole('heading', { name: text.images, level: 1 }),
  ).toBeVisible()
  for (const column of text.columns) {
    await expect(page.getByRole('columnheader', { name: column })).toBeVisible()
  }
  await expect(page.getByRole('row', { name: /demo-shell/ })).toBeVisible()
})
