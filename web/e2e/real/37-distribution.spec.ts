import { expect, test } from '@playwright/test'

// Раздача на настоящем ядре в демо-режиме (SC-20, SC-11, T-2.2.2/2.3.6…10):
// экран открывается, шаблоны приходят из записей демо, тары пусты, а список
// образов показывает полные колонки состояния.

import { lang, skipWithoutCore } from './helpers'

// Режим-заглушка собирает весь каталог e2e: без ядра сценарий пропускается
skipWithoutCore(test)

const TEXT = {
  ru: {
    distribution: 'Раздача',
    tars: 'Тары',
    templates: 'Шаблоны sbx',
    tarsEmpty: 'Таров пока нет',
    tarsDemo: /Демо-режим: экспорт и импорт таров недоступны/,
    templatesDemo: /Демо-режим: шаблоны не удаляются/,
    exportTars: 'Экспортировать тар',
    importTars: 'Импортировать тар',
    templateDotnet: 'docker.io/library/dotnet10:1.0.0',
    templateBigclean: '127.0.0.1:8083/bigclean:2',
    images: 'Образы',
    columns: ['Шаблон', 'Тар', 'Последние проверки', 'Валидность', 'Песочницы'],
  },
  en: {
    distribution: 'Distribution',
    tars: 'Tarballs',
    templates: 'sbx templates',
    tarsEmpty: 'No tarballs yet',
    tarsDemo: /Demo mode: exporting and importing tarballs is unavailable/,
    templatesDemo: /Demo mode: templates cannot be removed/,
    exportTars: 'Export tarball',
    importTars: 'Import tarball',
    templateDotnet: 'docker.io/library/dotnet10:1.0.0',
    templateBigclean: '127.0.0.1:8083/bigclean:2',
    images: 'Images',
    columns: ['Template', 'Tarball', 'Last checks', 'Validity', 'Sandboxes'],
  },
} as const

test('раздача: разделы таров и шаблонов, записи демо, пустые тары', async ({
  page,
}) => {
  const text = TEXT[lang()]
  await page.goto('/distribution/tars')

  await expect(
    page.getByRole('heading', { name: text.distribution, level: 1 }),
  ).toBeVisible()
  await expect(page.getByText('Экран в разработке')).toHaveCount(0)
  await expect(
    page.getByRole('heading', { name: text.tars, level: 2 }),
  ).toBeVisible()
  await expect(
    page.getByRole('heading', { name: text.templates, level: 2 }),
  ).toBeVisible()

  // Таров в демо-библиотеке нет; меняющие действия недоступны с объяснением
  await expect(page.getByText(text.tarsEmpty)).toBeVisible()
  await expect(page.getByText(text.tarsDemo)).toBeVisible()
  await expect(page.getByRole('button', { name: text.exportTars })).toHaveCount(
    0,
  )
  await expect(page.getByRole('button', { name: text.importTars })).toHaveCount(
    0,
  )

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

test('образы: список показывает колонки шаблона, тара, проверок, валидности и песочниц', async ({
  page,
}) => {
  const text = TEXT[lang()]
  await page.goto('/images')

  await expect(
    page.getByRole('heading', { name: text.images, level: 1 }),
  ).toBeVisible()
  for (const column of text.columns) {
    await expect(page.getByRole('columnheader', { name: column })).toBeVisible()
  }
  await expect(page.getByRole('row', { name: /demo-shell/ })).toBeVisible()
})
