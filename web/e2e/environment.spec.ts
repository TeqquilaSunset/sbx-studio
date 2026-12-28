// Сквозные сценарии окружения на режиме-заглушке (VITE_API_MODE=mock):
// редактируемая заглушка (window.sbxMockEnvironment = 'editable') держит
// сертификаты и ключи в памяти и проигрывает операции шагами с задержкой.
// Тесты идут без настоящего ядра.

import { expect, test } from '@playwright/test'

test.use({ locale: 'ru-RU' })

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

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    ;(window as unknown as { sbxMockEnvironment?: string }).sbxMockEnvironment =
      'editable'
  })
})

test.describe('Окружение — заглушка', () => {
  test('сертификаты: импорт → список → просмотр → удаление', async ({
    page,
  }) => {
    await page.goto('/environment/certificates')
    await expect(
      page.getByRole('heading', { name: 'Сертификаты', level: 1 }),
    ).toBeVisible()
    await expect(page.locator('[data-certificate="demo-ca"]')).toBeVisible()

    await page.getByRole('button', { name: 'Импортировать' }).first().click()
    const dialog = page.getByRole('dialog', { name: 'Импорт сертификата' })
    await expect(dialog).toBeVisible()
    await dialog.getByLabel('Имя в хранилище').fill('e2e-test-ca')
    await dialog.getByLabel('Файл или текст сертификата').fill(TEST_PEM)
    await dialog.getByRole('button', { name: 'Импортировать' }).click()
    await expect(dialog).toHaveCount(0)

    const row = page.locator('[data-certificate="e2e-test-ca"]')
    await expect(row).toBeVisible()
    await row.getByRole('button', { name: 'Просмотреть' }).click()
    const card = page.getByRole('region', {
      name: 'Сертификат: e2e-test-ca',
    })
    await expect(card).toBeVisible()
    await expect(card.getByText('Цепочка сертификатов')).toBeVisible()
    await expect(card.getByText(/BEGIN CERTIFICATE/)).toBeVisible()

    await row.getByRole('button', { name: 'Удалить' }).click()
    const confirm = page.getByRole('dialog', {
      name: 'Удалить сертификат e2e-test-ca?',
    })
    await confirm.getByRole('button', { name: 'Удалить' }).click()
    await expect(row).toHaveCount(0, { timeout: 4000 })
    await expect(page.getByText('Сертификат e2e-test-ca удалён')).toBeVisible()
  })

  test('ключи: добавление ключа операцией → список, значение очищено', async ({
    page,
  }) => {
    await page.goto('/environment/keys')
    await expect(
      page.getByRole('heading', { name: 'Ключи', level: 1 }),
    ).toBeVisible()
    await expect(page.getByText('sbxstudio-probe-ch03')).toBeVisible()

    await page.getByRole('button', { name: 'Добавить ключ' }).click()
    // Поля ищем в форме добавления: у сервисного ключа свои похожие поля
    const form = page.getByRole('form', { name: 'Новый ключ' })
    await form.getByLabel('Хосты').fill('api.example.com, *.example.org')
    await form.getByLabel('Имя переменной', { exact: true }).fill('E2E_API_KEY')
    await form.getByLabel('Заголовок').fill('X-Api-Key')
    await form.getByLabel('Значение', { exact: true }).fill('sk-e2e-MARKER-123')
    await form.getByRole('button', { name: 'Сохранить', exact: true }).click()

    await expect(
      page.getByText(/Ключ записан в хранилище sbx: E2E_API_KEY/),
    ).toBeVisible({ timeout: 8000 })
    const customTable = page.getByRole('table', {
      name: 'Пользовательские',
    })
    await expect(customTable).toContainText('E2E_API_KEY')
    await expect(customTable).toContainText('api.example.com, *.example.org')
    await expect(form.getByLabel('Значение', { exact: true })).toHaveValue('')
    await expect(page.locator('body')).not.toContainText('sk-e2e-MARKER-123')
  })
})
