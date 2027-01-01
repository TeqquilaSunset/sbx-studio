import { expect, test } from '@playwright/test'

// Дымовой сценарий режима сотрудника на свежих данных (T-3.14.1, T-3.14.2,
// T-3.14.27, FR-APP-11): `/` открывает каталог, в меню шесть пунктов,
// «Ключи и провайдеры» и «Сеть» видны, «Образов», «Библиотеки» и «Обзора» нет,
// колокольчик входящих разрешений ведёт на вкладку «Доступ».

import { lang, skipWithoutCore } from '../real/helpers'

skipWithoutCore(test)

const STRINGS = {
  ru: {
    catalogTitle: 'Готовые образы',
    readyImages: 'Готовые образы',
    sandboxes: 'Песочницы',
    keysProviders: 'Ключи и провайдеры',
    keys: 'Ключи',
    network: 'Сеть',
    diagnostics: 'Диагностика',
    settings: 'Настройки',
    overview: 'Обзор',
    images: 'Образы',
    library: 'Библиотека',
    access: 'Доступ',
    log: 'Журнал',
    groups: 'Группы',
    integrations: 'Интеграции',
    approvalsTitle: 'Входящие разрешения',
  },
  en: {
    catalogTitle: 'Ready images',
    readyImages: 'Ready images',
    sandboxes: 'Sandboxes',
    keysProviders: 'Keys and providers',
    keys: 'Keys',
    network: 'Network',
    diagnostics: 'Diagnostics',
    settings: 'Settings',
    overview: 'Overview',
    images: 'Images',
    library: 'Library',
    access: 'Access',
    log: 'Log',
    groups: 'Groups',
    integrations: 'Integrations',
    approvalsTitle: 'Incoming approvals',
  },
} as const

test('режим сотрудника: чистый старт — каталог, шесть пунктов меню, ключи, сеть и колокольчик', async ({
  page,
}) => {
  const t = STRINGS[lang()]

  await page.goto('/')
  await expect(page).toHaveURL(/\/catalog$/)
  await expect(
    page.getByRole('heading', { name: t.catalogTitle, level: 1 }),
  ).toBeVisible()

  // Шесть пунктов верхнего уровня: пять групп и видимая «Сеть»
  const nav = page.getByRole('navigation', { name: 'sbx-studio' })
  await expect(
    nav.getByRole('button', { name: t.readyImages, exact: true }),
  ).toBeVisible()
  await expect(
    nav.getByRole('button', { name: t.sandboxes, exact: true }),
  ).toBeVisible()
  await expect(
    nav.getByRole('button', { name: t.keysProviders, exact: true }),
  ).toBeVisible()
  await expect(
    nav.getByRole('button', { name: t.diagnostics, exact: true }),
  ).toBeVisible()
  await expect(
    nav.getByRole('button', { name: t.settings, exact: true }),
  ).toBeVisible()
  await expect(
    nav.getByRole('link', { name: t.network, exact: true }),
  ).toBeVisible()
  await expect(nav.locator(':scope > ul > li')).toHaveCount(6)

  // «Обзор», «Библиотека» и «Образы» сотруднику не показываются
  await expect(
    nav.getByRole('link', { name: t.overview, exact: true }),
  ).toHaveCount(0)
  await expect(
    nav.getByRole('link', { name: t.library, exact: true }),
  ).toHaveCount(0)
  await expect(
    nav.getByRole('button', { name: t.images, exact: true }),
  ).toHaveCount(0)
  await expect(
    nav.getByRole('button', { name: t.integrations, exact: true }),
  ).toHaveCount(0)

  // Ключи и провайдеры видны сотруднику
  await nav.getByRole('button', { name: t.keysProviders, exact: true }).click()
  await expect(
    nav.getByRole('link', { name: t.keys, exact: true }),
  ).toBeVisible()

  // Колокольчик входящих разрешений (демо-ядра: два ожидающих запроса)
  const bell = page.getByTestId('approvals-indicator')
  await expect(bell).toContainText('2')
  await bell.click()
  await expect(page).toHaveURL(/\/network\?tab=access/)
  await expect(
    page.getByRole('heading', { name: t.network, level: 1 }),
  ).toBeVisible()
  await expect(
    page.getByRole('heading', { name: t.approvalsTitle }),
  ).toBeVisible()

  // В режиме сотрудника у «Сети» вкладки «Доступ» и «Журнал», без «Групп»
  await expect(page.getByRole('tab')).toHaveText([t.access, t.log])
  await expect(page.getByRole('tab', { name: t.groups })).toHaveCount(0)
})
