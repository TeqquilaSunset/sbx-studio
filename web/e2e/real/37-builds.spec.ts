import { expect, test } from '@playwright/test'

// История сборок на настоящем ядре в демо-режиме (SC-30, T-3.5.5,
// FR-IMG-18): экран открывается по /distribution/builds, пункт навигации
// ведёт на него, список записей (если демо-ядро их отдаёт) открывает
// карточку с журналом; пустое состояние тоже допустимо.

import { lang, skipWithoutCore } from './helpers'

// Режим-заглушка собирает весь каталог e2e: без ядра сценарий пропускается
skipWithoutCore(test)

const TEXT = {
  ru: {
    builds: 'История сборок',
    refresh: 'Обновить',
    table: 'Записи сборок',
    open: 'Открыть',
    dialog: 'Запись сборки',
    log: 'Журнал',
    empty: 'Записей сборок нет',
  },
  en: {
    builds: 'Build history',
    refresh: 'Refresh',
    table: 'Build records',
    open: 'Open',
    dialog: 'Build record',
    log: 'Log',
    empty: 'No build records',
  },
} as const

test('история сборок: маршрут, навигация, таблица и карточка в демо-режиме', async ({
  page,
}) => {
  const text = TEXT[lang()]
  await page.goto('/distribution/builds')

  await expect(
    page.getByRole('heading', { name: text.builds, level: 1 }),
  ).toBeVisible()
  await expect(page.getByText('Экран в разработке')).toHaveCount(0)
  const nav = page.getByRole('navigation', { name: 'sbx-studio' })
  await expect(nav.getByRole('link', { name: text.builds })).toHaveAttribute(
    'href',
    '/distribution/builds',
  )
  const refresh = page.getByRole('button', { name: text.refresh })
  await expect(refresh).toBeVisible()

  const table = page.getByRole('table', { name: text.table })
  const empty = page.getByText(text.empty)
  await expect(table.or(empty)).toBeVisible()
  if ((await table.count()) > 0) {
    await expect(table).toBeVisible()
    await table.getByRole('button', { name: text.open }).first().click()
    const dialog = page.getByRole('dialog', { name: new RegExp(text.dialog) })
    await expect(dialog).toBeVisible()
    // Журнал записи сборки свёрнут: раскрывается кнопкой «Журнал» (точное
    // имя — рядом кнопка скачивания журнала)
    const logButton = dialog.getByRole('button', {
      name: text.log,
      exact: true,
    })
    await expect(logButton).toBeVisible()
    await logButton.click()
    await expect(logButton).toHaveAttribute('aria-expanded', 'true')
  } else {
    await expect(empty).toBeVisible()
  }
})
