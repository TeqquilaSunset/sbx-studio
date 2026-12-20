// Окружение на настоящем ядре в демо-режиме (SC-15, SC-16, SC-25,
// FR-ENV, FR-SEC, FR-CRT): импорт и удаление тестового сертификата через
// хранилище библиотеки, список и карточка сертификата, переменные образа
// с редактором и вставкой KEY=VALUE, вкладки «Переменные» и «Сертификаты»
// карточки песочницы. Действия с ключами в демо скрыты с пояснением.

import { expect, test } from '@playwright/test'

import { lang, skipWithoutCore } from './helpers'

skipWithoutCore(test)

// Самоподписанный тестовый центр (только открытая часть, без закрытого ключа)
const TEST_PEM = `-----BEGIN CERTIFICATE-----
MIIC/zCCAeegAwIBAgIUICfHlSKgZOczHKEIcOWse3OQnpwwDQYJKoZIhvcNAQEL
BQAwLzEUMBIGA1UEAwwLRTJFIFRlc3QgQ0ExFzAVBgNVBAoMDnNieC1zdHVkaW8g
ZTJlMB4XDTI2MTIxNTEzMjk0MFoXDTM2MTIxMzEzMjk0MFowLzEUMBIGA1UEAwwL
RTJFIFRlc3QgQ0ExFzAVBgNVBAoMDnNieC1zdHVkaW8gZTJlMIIBIjANBgkqhkiG
9w0BAQEFAAOCAQ8AMIIBCgKCAQEAwfc5H+Mjs5z8lmWVisxN8LNXvTr8nyMvOa3p
FHh94oVshT5G2JT8YuNHCCC+pln46kIQ0wqVjOe9puZRz0i85VuRm39o1SscTA5h
6inz0iquFNLKOvm9pFnhrmyX5wVUisK8p9CE3sVubWkA0lGtKwphqFkGcNJPuEZw
avnkO/R3cgweSL6DIFPJEuY3G901UbldSbB8ZGI94T4va3ixDEMrbau82feBl0AO
Q8uVXPbQPPVi6iIYN6QsvsSPZbCiTUgg8EP7O2BEWk5YmYpZDcYWc/RjaqR7O1tD
WllBsUDp9uZPzkUnV8/kwiTjGqN4L3bQD6ML54MUU2gIpqGLbwIDAQABoxMwETAP
BgNVHRMBAf8EBTADAQH/MA0GCSqGSIb3DQEBCwUAA4IBAQBwyckaMNkSRlNFLxbL
EgfR80XQi7E/AQLyjvNaiR/LcDumU5993Gkr5sZGl06TGHXqNCjnGPsUPU8fR73n
AdJNwMdFHI5uytnPAta8VtJc+RhFOiujq/EsjB3RxUDgOLTvOakG4YhUpuDF0tw+
iY6187zWhjlhiOW3lr0igPgcrSOzUW6JfI40T/bcEnY+30U+2K10t9j0rIiHT++R
6fiIPvNUB9bupQksBCHNA25mDE9MyqVPJYkW2muHolQek2tsYP/qGW3Brmkf0+QW
yarwF05nFivWUNw4CUFpJBM/gaVbwekJjIVwYr6rqL+XZH+1cZxY84O1wX9Ds3Wj
erpw
-----END CERTIFICATE-----
`

const TEXT = {
  ru: {
    certificates: 'Сертификаты',
    importAction: 'Импортировать',
    importTitle: 'Импорт сертификата',
    nameLabel: 'Имя в хранилище',
    contentLabel: 'Файл или текст сертификата',
    view: 'Просмотреть',
    delete: 'Удалить',
    detailTitle: 'Сертификат: e2e-import-ca',
    deleteTitle: 'Удалить сертификат e2e-import-ca?',
    deleted: 'Сертификат e2e-import-ca удалён',
    closeCard: 'Закрыть карточку',
    demoCaSubject: 'CN=sbx-studio Demo CA',
    imageLink: 'Образ demo-provider-cert',
    providerLink: 'Провайдер demo-cloud',
    variables: 'Переменные окружения',
    levels: /пересборк/,
    imageLabel: 'Образ',
    effectiveTable: 'Эффективные переменные образа demo-agent-tools',
    toolSource: 'инструмент dotnet',
    pasteLabel: 'Вставка строк KEY=VALUE',
    addLines: 'Добавить строки',
    nameRow: 'Имя переменной, строка 1',
    valueRow: 'Значение переменной, строка 1',
    saveVariables: 'Сохранить переменные',
    variablesSaved: /Переменные образа сохранены/,
    sandboxLabel: 'Песочница',
    stoppedEnv: /Песочница «dotnet10» остановлена/,
    keys: 'Ключи',
    demoKeys: /Демо-режим: запись ключей, импорт и OAuth недоступны/,
    addKey: 'Добавить ключ',
    cardTitle: 'Песочница: dotnet10',
    envTab: 'Переменные',
    certTab: 'Сертификаты',
    builtinTitle: 'Добавленные образом',
    manualTitle: 'До удаления песочницы',
    stoppedCerts:
      /Песочница dotnet10 остановлена — установка и удаление сертификатов недоступны/,
    installCert: 'Установить сертификат',
  },
  en: {
    certificates: 'Certificates',
    importAction: 'Import',
    importTitle: 'Import certificate',
    nameLabel: 'Store name',
    contentLabel: 'Certificate file or text',
    view: 'View',
    delete: 'Delete',
    detailTitle: 'Certificate: e2e-import-ca',
    deleteTitle: 'Delete certificate e2e-import-ca?',
    deleted: 'Certificate e2e-import-ca deleted',
    closeCard: 'Close card',
    demoCaSubject: 'CN=sbx-studio Demo CA',
    imageLink: 'Image demo-provider-cert',
    providerLink: 'Provider demo-cloud',
    variables: 'Environment variables',
    levels: /rebuild/i,
    imageLabel: 'Image',
    effectiveTable: 'Effective variables of image demo-agent-tools',
    toolSource: 'tool dotnet',
    pasteLabel: 'Paste KEY=VALUE lines',
    addLines: 'Add lines',
    nameRow: 'Variable name, row 1',
    valueRow: 'Variable value, row 1',
    saveVariables: 'Save variables',
    variablesSaved: /Image variables saved/,
    sandboxLabel: 'Sandbox',
    stoppedEnv: /Sandbox “dotnet10” is stopped/,
    keys: 'Secrets',
    demoKeys: /Demo mode: writing secrets, import and OAuth are unavailable/,
    addKey: 'Add secret',
    cardTitle: 'Sandbox: dotnet10',
    envTab: 'Variables',
    certTab: 'Certificates',
    builtinTitle: 'Added by the image',
    manualTitle: 'Until the sandbox is deleted',
    stoppedCerts:
      /Sandbox dotnet10 is stopped — installing and removing certificates is unavailable/,
    installCert: 'Install certificate',
  },
} as const

function text() {
  return TEXT[lang()]
}

test('сертификаты: список demo-ca, импорт тестового, карточка и удаление', async ({
  page,
}) => {
  const t = text()
  await page.goto('/environment/certificates')
  await expect(
    page.getByRole('heading', { name: t.certificates, level: 1 }),
  ).toBeVisible()

  const demoRow = page.locator('[data-certificate="demo-ca"]')
  await expect(demoRow).toBeVisible()
  await expect(demoRow).toContainText(t.demoCaSubject)
  await expect(demoRow.getByRole('link', { name: t.imageLink })).toBeVisible()
  await expect(
    demoRow.getByRole('link', { name: t.providerLink }),
  ).toBeVisible()

  await page.getByRole('button', { name: t.importAction }).first().click()
  const dialog = page.getByRole('dialog', { name: t.importTitle })
  await expect(dialog).toBeVisible()
  await dialog.getByLabel(t.nameLabel).fill('e2e-import-ca')
  await dialog.getByLabel(t.contentLabel).fill(TEST_PEM)
  await dialog.getByRole('button', { name: t.importAction }).click()
  await expect(dialog).toHaveCount(0, { timeout: 10_000 })

  const row = page.locator('[data-certificate="e2e-import-ca"]')
  await expect(row).toBeVisible()
  await row.getByRole('button', { name: t.view }).click()
  const card = page.getByRole('region', { name: t.detailTitle })
  await expect(card).toBeVisible()
  await expect(card.getByText(/E2E Test CA/).first()).toBeVisible()
  await expect(card.getByText(/BEGIN CERTIFICATE/)).toBeVisible()
  await card.getByRole('button', { name: t.closeCard }).click()

  await row.getByRole('button', { name: t.delete }).click()
  const confirm = page.getByRole('dialog', { name: t.deleteTitle })
  await confirm.getByRole('button', { name: t.delete }).click()
  await expect(row).toHaveCount(0, { timeout: 10_000 })
  await expect(page.getByText(t.deleted)).toBeVisible()
})

test('переменные: схема уровней, эффективные переменные, редактор KEY=VALUE и песочница', async ({
  page,
}) => {
  const t = text()
  await page.goto('/environment/variables')
  await expect(
    page.getByRole('heading', { name: t.variables, level: 1 }),
  ).toBeVisible()
  await expect(page.getByText(t.levels).first()).toBeVisible()

  await page
    .getByLabel(t.imageLabel, { exact: true })
    .selectOption('demo-agent-tools')
  const table = page.getByRole('table', { name: t.effectiveTable })
  await expect(table).toBeVisible()
  await expect(table).toContainText('DOTNET_NOLOGO')
  await expect(table).toContainText(t.toolSource)

  await page.getByLabel(t.pasteLabel).fill('E2E_FLAG=one=two')
  await page.getByRole('button', { name: t.addLines }).click()
  await expect(page.getByLabel(t.nameRow)).toHaveValue('E2E_FLAG')
  await expect(page.getByLabel(t.valueRow)).toHaveValue('one=two')
  await page.getByRole('button', { name: t.saveVariables }).click()
  await expect(page.getByText(t.variablesSaved)).toBeVisible({
    timeout: 10_000,
  })
  await expect(table).toContainText('E2E_FLAG', { timeout: 10_000 })

  await page
    .getByLabel(t.sandboxLabel, { exact: true })
    .selectOption('dotnet10')
  await expect(page.getByText(t.stoppedEnv).first()).toBeVisible({
    timeout: 10_000,
  })
})

test('ключи в демо: список из записи и пояснение, меняющие действия скрыты', async ({
  page,
}) => {
  const t = text()
  await page.goto('/environment/keys')
  await expect(
    page.getByRole('heading', { name: t.keys, level: 1 }),
  ).toBeVisible()
  await expect(page.getByText('sbxstudio-probe-ch03')).toBeVisible()
  await expect(page.getByText(t.demoKeys)).toBeVisible()
  await expect(page.getByRole('button', { name: t.addKey })).toHaveCount(0)
})

test('карточка песочницы: вкладки «Переменные» и «Сертификаты»', async ({
  page,
}) => {
  const t = text()
  await page.goto('/sandboxes/dotnet10')
  await expect(
    page.getByRole('heading', { name: t.cardTitle, level: 1 }),
  ).toBeVisible()

  await page.getByRole('tab', { name: t.envTab }).click()
  await expect(page.getByText(t.stoppedEnv).first()).toBeVisible({
    timeout: 10_000,
  })

  await page.getByRole('tab', { name: t.certTab }).click()
  await expect(
    page.getByRole('heading', { name: t.builtinTitle }),
  ).toBeVisible()
  await expect(page.getByRole('heading', { name: t.manualTitle })).toBeVisible()
  await expect(page.getByText(t.stoppedCerts)).toBeVisible({
    timeout: 10_000,
  })
  await expect(page.getByRole('button', { name: t.installCert })).toHaveCount(0)
})
