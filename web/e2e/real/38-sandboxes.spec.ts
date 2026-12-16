import { expect, test } from '@playwright/test'

// Песочницы на настоящем ядре в демо-режиме (SC-05, SC-06, SC-07, T-2.5):
// список из записи ls.json, карточка dotnet10 с вкладками и портами из
// записи port-ls.json, 404 несуществующей песочницы, мастер открывается и
// показывает проверку имени. Действия в демо скрыты с пояснением.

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
    shellNote:
      'Агент shell не запускает сервер агента: вкладки «Провайдер» и «Сервер» скрыты.',
    back: 'К списку',
    tabPorts: 'Порты',
    tabNetwork: 'Сеть',
    tabProvider: 'Провайдер',
    localOnly: 'Публикация доступна только на этой машине (127.0.0.1).',
    inactive: 'неактивна',
    notFound: 'Песочница не найдена',
    toList: 'К списку песочниц',
    wizardTitle: 'Мастер создания песочницы',
    nameLabel: 'Имя песочницы',
    lengthError: 'Имя должно быть от 2 до 63 символов',
    takenError: 'Песочница «dotnet10» уже есть',
    create: 'Создать',
  },
  en: {
    title: 'Sandboxes',
    system: 'system',
    stopped: 'stopped',
    template: 'docker.io/library/dotnet10:1.0.0',
    outside: 'outside the app',
    demoActions: /Demo mode: sandbox actions are unavailable/,
    cardTitle: 'Sandbox: dotnet10',
    shellNote:
      'The shell agent has no agent server: the “Provider” and “Server” tabs are hidden.',
    back: 'Back to list',
    tabPorts: 'Ports',
    tabNetwork: 'Network',
    tabProvider: 'Provider',
    localOnly:
      'Published ports are available only on this machine (127.0.0.1).',
    inactive: 'inactive',
    notFound: 'Sandbox not found',
    toList: 'Back to sandboxes',
    wizardTitle: 'Sandbox creation wizard',
    nameLabel: 'Sandbox name',
    lengthError: 'The name must be 2–63 characters long',
    takenError: 'Sandbox “dotnet10” already exists',
    create: 'Create',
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
  await expect(dotnet).toContainText(t.template)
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
  await expect(page.getByText(t.shellNote)).toBeVisible()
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
  // В демо-записях sbx нет ответа inspect для чужого имени (ядро отвечает
  // sbx.demo_no_record) — проверяем состояние карточки на контрактном 404.
  await page.route('**/api/v1/sandboxes/no-such-sandbox', (route) =>
    route.fulfill({
      status: 404,
      contentType: 'application/json',
      body: JSON.stringify({
        code: 'sandbox.not_found',
        params: { name: 'no-such-sandbox' },
        technical: 'sandbox no-such-sandbox not found',
        details: [],
        hints: [],
        output: '',
      }),
    }),
  )
  await page.goto('/sandboxes/no-such-sandbox')
  await expect(page.getByText(t.notFound)).toBeVisible()
  const toList = page.getByRole('button', { name: t.toList })
  await expect(toList).toBeVisible()
  await toList.click()
  await expect(page).toHaveURL(/\/sandboxes$/)
})

test('мастер открывается и показывает проверку имени', async ({ page }) => {
  const t = text()
  await page.goto('/sandboxes/new')
  await expect(
    page.getByRole('heading', { name: t.wizardTitle, level: 1 }),
  ).toBeVisible()
  await expect(page.getByText(t.shellNote)).toHaveCount(0)

  const name = page.getByLabel(t.nameLabel)
  await name.fill('x')
  await expect(page.getByText(t.lengthError)).toBeVisible()
  await name.fill('dotnet10')
  await expect(page.getByText(t.takenError)).toBeVisible()
  await expect(
    page.getByRole('button', { name: t.create, exact: true }),
  ).toBeDisabled()
  await expect(
    page.getByText(
      /Демо-режим: создание песочницы|Demo mode: creating sandboxes/,
    ),
  ).toBeVisible()
})
