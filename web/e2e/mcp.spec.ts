// Сквозные сценарии MCP-серверов (SC-27, T-3.7.8, FR-MCP-01…06) на
// режиме-заглушке. Демо-сценарий показывает три регистрации и карточку со
// скрытыми меняющими действиями; редактируемая заглушка проходит регистрацию,
// подключение к созданной песочнице, отключение и удаление с вводом имени.
// Состояние заглушки живёт в памяти страницы: переходы — только по ссылкам
// приложения, без перезагрузки.

import { expect, test, type Page } from '@playwright/test'

test.use({ locale: 'ru-RU' })

test.describe('MCP-серверы — демо-заглушка', () => {
  test('три демо-сервера, карточка и скрытые меняющие действия', async ({
    page,
  }) => {
    await page.goto('/integrations/mcp')
    await expect(
      page.getByRole('heading', { name: 'MCP-серверы', level: 1 }),
    ).toBeVisible()
    await expect(
      page.getByText(
        'Регистрация, подключение, авторизация и удаление MCP-серверов недоступны без настоящего sbx.',
      ),
    ).toBeVisible()

    const remote = page.getByRole('row', { name: /demo-remote/ })
    await expect(remote).toBeVisible()
    await expect(remote).toContainText('адрес')
    await expect(remote).toContainText('https://mcp.example.test/mcp')
    await expect(remote).toContainText('нужна авторизация')
    await expect(remote).toContainText('недоступен')
    await expect(remote).toContainText('sbx mcp auth demo-remote')
    await expect(
      remote.getByRole('button', { name: 'Подробнее' }),
    ).toBeVisible()
    await expect(
      remote.getByRole('button', { name: 'Подключить к песочнице…' }),
    ).toHaveCount(0)
    await expect(
      remote.getByRole('button', { name: 'Удалить', exact: true }),
    ).toHaveCount(0)

    const fetch = page.getByRole('row', { name: /demo-fetch/ })
    await expect(fetch).toContainText('не требуется')
    await expect(fetch).toContainText('доступен')

    const local = page.getByRole('row', { name: /demo-local/ })
    await expect(local).toContainText('команда')
    await expect(local).toContainText(
      'npx @modelcontextprotocol/server-filesystem',
    )

    await remote.getByRole('button', { name: 'Подробнее' }).click()
    const dialog = page.getByRole('dialog', {
      name: 'MCP-сервер: demo-remote',
    })
    await expect(dialog).toBeVisible()
    await expect(dialog).toContainText('Требует OAuth')
    await expect(dialog).toContainText('https://mcp.example.test/mcp')
    await expect(
      dialog.getByText('Демо-режим: меняющие действия недоступны.'),
    ).toBeVisible()
    await expect(
      dialog.getByRole('button', { name: 'Подключить к песочнице…' }),
    ).toHaveCount(0)
    await page.keyboard.press('Escape')
    await expect(dialog).toHaveCount(0)
  })
})

test.describe('MCP-серверы — редактируемая заглушка', () => {
  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => {
      ;(
        window as unknown as { sbxMockEnvironment?: string }
      ).sbxMockEnvironment = 'editable'
    })
  })

  async function createSandbox(page: Page, name: string): Promise<void> {
    await page.getByRole('link', { name: 'Песочницы' }).click()
    await expect(page).toHaveURL(/\/sandboxes$/)
    await page.getByRole('button', { name: 'Создать песочницу' }).click()
    await expect(
      page.getByRole('heading', { name: 'Мастер создания песочницы' }),
    ).toBeVisible()
    await page
      .getByLabel('Шаблон')
      .selectOption('docker.io/library/dotnet10:1.0.0')
    await page.getByLabel('Имя песочницы').fill(name)
    await page.getByLabel('Основная папка').fill('C:/work/proj')
    await page.getByRole('button', { name: 'Создать', exact: true }).click()
    await expect(page).toHaveURL(new RegExp(`/sandboxes/${name}$`), {
      timeout: 10_000,
    })
  }

  test('регистрация → подключение к песочнице → отключение → удаление', async ({
    page,
  }) => {
    await page.goto('/integrations/mcp')
    await expect(
      page.getByRole('heading', { name: 'MCP-серверы', level: 1 }),
    ).toBeVisible()

    // Регистрация по адресу
    await page.getByRole('button', { name: 'Зарегистрировать…' }).click()
    const addDialog = page.getByRole('dialog', {
      name: 'Регистрация MCP-сервера',
    })
    await expect(addDialog).toBeVisible()
    await addDialog.getByLabel('Имя').fill('e2e-mcp')
    await addDialog.getByLabel('URL').fill('https://mcp.example.test/e2e')
    await addDialog.getByRole('button', { name: 'Зарегистрировать' }).click()
    await expect(addDialog).toHaveCount(0, { timeout: 10_000 })

    const row = page.getByRole('row', { name: /e2e-mcp/ })
    await expect(row).toBeVisible()
    await expect(
      page.getByText('MCP-сервер «e2e-mcp» зарегистрирован'),
    ).toBeVisible()

    // Нужна работающая песочница: создаём её мастером, затем возвращаемся
    // в раздел MCP по ссылке боковой навигации (состояние заглушки живёт в памяти)
    await createSandbox(page, 'e2e-mcp-sandbox')
    await page.getByRole('link', { name: 'MCP-серверы' }).click()
    await expect(
      page.getByRole('heading', { name: 'MCP-серверы', level: 1 }),
    ).toBeVisible()
    await expect(row).toBeVisible()

    // Подключение к песочнице
    await row.getByRole('button', { name: 'Подключить к песочнице…' }).click()
    const loadDialog = page.getByRole('dialog', {
      name: 'Подключить MCP-сервер «e2e-mcp» к песочнице',
    })
    await expect(loadDialog).toBeVisible()
    await expect(
      loadDialog.getByText(
        'В работающей песочнице инструменты появятся сразу; остановленная получит сервер при следующем старте.',
      ),
    ).toBeVisible()
    await loadDialog.getByLabel('Песочница').selectOption('e2e-mcp-sandbox')
    await loadDialog
      .getByRole('button', { name: 'Подключить', exact: true })
      .click()
    await expect(loadDialog).toHaveCount(0, { timeout: 10_000 })
    await expect(
      page.getByText(
        'MCP-сервер «e2e-mcp» подключён к песочнице «e2e-mcp-sandbox»',
      ),
    ).toBeVisible()

    // Отключение от песочницы — только работающие песочницы в списке
    await row.getByRole('button', { name: 'Отключить от песочницы…' }).click()
    const unloadDialog = page.getByRole('dialog', {
      name: 'Отключить MCP-сервер «e2e-mcp» от песочницы',
    })
    await expect(unloadDialog).toBeVisible()
    await unloadDialog.getByLabel('Песочница').selectOption('e2e-mcp-sandbox')
    await unloadDialog
      .getByRole('button', { name: 'Отключить', exact: true })
      .click()
    await expect(unloadDialog).toHaveCount(0, { timeout: 10_000 })
    await expect(
      page.getByText(
        'MCP-сервер «e2e-mcp» отключён от песочницы «e2e-mcp-sandbox»',
      ),
    ).toBeVisible()

    // Удаление с подтверждением вводом имени
    await row.getByRole('button', { name: 'Удалить', exact: true }).click()
    const removeDialog = page.getByRole('dialog', {
      name: 'Удалить MCP-сервер «e2e-mcp»?',
    })
    await expect(removeDialog).toBeVisible()
    await expect(
      removeDialog.getByText(
        'Удаляется регистрация и сохранённая авторизация; секреты заголовков остаются; сервер остаётся подключённым к песочницам, где он загружен.',
      ),
    ).toBeVisible()
    await removeDialog
      .getByLabel('Введите имя сервера для подтверждения')
      .fill('e2e-mcp')
    await removeDialog
      .getByRole('button', { name: 'Удалить', exact: true })
      .click()
    await expect(row).toHaveCount(0, { timeout: 10_000 })
    await expect(page.getByText('MCP-сервер «e2e-mcp» удалён')).toBeVisible()
  })
})
