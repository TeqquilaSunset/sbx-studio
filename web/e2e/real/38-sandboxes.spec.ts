import { expect, test } from '@playwright/test'

// Песочницы на настоящем ядре в демо-режиме (SC-05, SC-06, T-2.5):
// список из записи ls.json, карточка dotnet10 с вкладками и портами из
// записи port-ls.json, 404 несуществующей песочницы; создание песочницы —
// только через профиль запуска (мастер удалён, D-31, T-3.11.7): кнопка
// «Создать профиль и запустить» ведёт в форму профиля с подсказкой о
// занятом имени. Действия в демо скрыты с пояснением.

import { lang, skipWithoutCore } from './helpers'

skipWithoutCore(test)

const TEXT = {
  ru: {
    title: 'Песочницы',
    system: 'системная',
    stopped: 'остановлена',
    template: 'docker.io/library/dotnet10:1.0.0',
    outside: 'вне приложения',
    demoActions: /Демо-режим: действия с песочницами недоступны/,
    cardTitle: 'Песочница: dotnet10',
    back: /^(Назад: Созданные песочницы|Back: Created sandboxes)$/,
    tabPorts: 'Порты',
    tabNetwork: 'Сеть',
    tabProvider: 'Провайдер',
    localOnly: 'Публикация доступна только на этой машине (127.0.0.1).',
    inactive: 'неактивна',
    notFound: 'Песочница не найдена',
    toList: 'К списку песочниц',
    createProfile: 'Создать профиль и запустить',
    newTitle: 'Новый профиль запуска',
    nameLabel: 'Имя песочницы',
    takenError: 'Песочница «dotnet10» уже есть',
  },
  en: {
    title: 'Sandboxes',
    system: 'system',
    stopped: 'stopped',
    template: 'docker.io/library/dotnet10:1.0.0',
    outside: 'outside the app',
    demoActions: /Demo mode: sandbox actions are unavailable/,
    cardTitle: 'Sandbox: dotnet10',
    back: /^(Назад: Созданные песочницы|Back: Created sandboxes)$/,
    tabPorts: 'Ports',
    tabNetwork: 'Network',
    tabProvider: 'Provider',
    localOnly:
      'Published ports are available only on this machine (127.0.0.1).',
    inactive: 'inactive',
    notFound: 'Sandbox not found',
    toList: 'Back to sandboxes',
    createProfile: 'Create profile and launch',
    newTitle: 'New launch profile',
    nameLabel: 'Sandbox name',
    takenError: 'Sandbox “dotnet10” already exists',
  },
} as const

function text() {
  return TEXT[lang()]
}

test('список песочниц из записи ls.json и карточка dotnet10 с вкладками и портами', async ({
  page,
}) => {
  const t = text()
  await page.goto('/sandboxes')
  await expect(
    page.getByRole('heading', { name: t.title, level: 1 }),
  ).toBeVisible()

  const table = page.getByTestId('sandboxes-list')
  await expect(table).toBeVisible()
  const dotnet = table.locator('[data-sandbox-name="dotnet10"]')
  const builder = table.locator('[data-sandbox-name="sbx-kit-builder"]')
  await expect(dotnet).toContainText('dotnet10')
  await expect(dotnet).toContainText(t.stopped)
  // Префикс реестра по умолчанию скрыт, полная ссылка шаблона — в подсказке
  // ячейки и в скрытой подписи для программ чтения с экрана (T-3.12.22,
  // T-3.13.116)
  const reference = dotnet
    .locator('span[title]', { hasText: 'dotnet10:1.0.0' })
    .first()
  await expect(reference).toHaveAttribute('title', t.template)
  await expect(reference.locator('.sr-only')).toHaveText(t.template)
  await expect(builder).toContainText('sbx-kit-builder')
  await expect(builder).toContainText(t.system)
  await expect(builder).toContainText(t.outside)
  await expect(page.getByText(t.demoActions).first()).toBeVisible()
  await expect(
    page.getByRole('button', { name: /Удалить|Delete/ }),
  ).toHaveCount(0)

  // Строка открывает карточку песочницы
  await dotnet.getByRole('link', { name: 'dotnet10' }).click()
  await expect(
    page.getByRole('heading', { name: t.cardTitle, level: 1 }),
  ).toBeVisible()
  await expect(page.getByRole('link', { name: t.back })).toBeVisible()
  await expect(page.getByRole('tab', { name: t.tabProvider })).toHaveCount(0)
  await expect(
    page.getByText('sandbox-kit-assembled:f077195d569e4632'),
  ).toBeVisible()

  // Порты из записи port-ls.json
  await page.getByRole('tab', { name: t.tabPorts }).click()
  await expect(page.getByText('127.0.0.1:4096')).toBeVisible()
  await expect(page.getByText('tcp4')).toBeVisible()
  await expect(page.getByText(t.inactive).first()).toBeVisible()
  await expect(page.getByText(t.localOnly)).toBeVisible()
  // В демо публикация недоступна с пояснением
  await expect(
    page.getByRole('button', { name: /Опубликовать порт|Publish port/ }),
  ).toBeDisabled()

  // Сеть — готовые правила песочницы
  await page.getByRole('tab', { name: t.tabNetwork }).click()
  await expect(
    page.getByRole('button', { name: /Добавить правило|Add rule/ }),
  ).toBeVisible()
})

test('несуществующая песочница: 404 sandbox.not_found', async ({ page }) => {
  const t = text()
  // Настоящее ядро в демо-режиме: имени нет в записях — 404 sandbox.not_found.
  await page.goto('/sandboxes/no-such-sandbox')
  await expect(page.getByText(t.notFound)).toBeVisible()
  const toList = page.getByRole('button', { name: t.toList })
  await expect(toList).toBeVisible()
  await toList.click()
  await expect(page).toHaveURL(/\/sandboxes$/)
})

test('создание — через профиль: кнопка ведёт в форму с подсказкой о занятом имени', async ({
  page,
}) => {
  const t = text()
  await page.goto('/sandboxes')
  await page.getByRole('button', { name: t.createProfile }).first().click()
  await expect(page).toHaveURL(/\/runs\/new\?launch=1$/)
  await expect(page.getByRole('heading', { name: t.newTitle })).toBeVisible()

  const name = page.getByLabel(t.nameLabel)
  await name.fill('dotnet10')
  await expect(page.getByText(t.takenError)).toBeVisible()
})
