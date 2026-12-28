// Сквозные сценарии ключей пакета 3.8 на режиме-заглушке (VITE_API_MODE=mock):
// редактируемая заглушка (window.sbxMockEnvironment = 'editable') держит
// каталог сервисов, переменные окружения и импорт в памяти и проигрывает
// операции шагами. Тесты идут без настоящего ядра: каталог встроенных
// сервисов, ключи в окружении хоста и пакетная настройка из файла.

import { expect, test } from '@playwright/test'

test.use({ locale: 'ru-RU' })

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    ;(window as unknown as { sbxMockEnvironment?: string }).sbxMockEnvironment =
      'editable'
  })
})

test.describe('Ключи 3.8 — заглушка', () => {
  test('каталог сервисов: запись сервисного ключа и OAuth со ссылкой входа', async ({
    page,
  }) => {
    await page.goto('/environment/keys')
    await expect(
      page.getByRole('heading', { name: 'Ключи', level: 1 }),
    ).toBeVisible()

    const panel = page.getByRole('region', { name: 'Сервисный ключ' })
    await expect(panel).toBeVisible()
    await panel.getByLabel('Сервис', { exact: true }).selectOption('openai')
    // у openai есть и OAuth, и пометка каталога в списке выбора
    await expect(panel.getByLabel('Сервис', { exact: true })).toContainText(
      'OAuth',
    )

    // обычная запись сервисного ключа из значения
    const form = panel.getByRole('form', { name: 'Сервисный ключ' })
    await form
      .getByLabel('Значение', { exact: true })
      .fill('sk-e2e-service-MARKER-1')
    await form.getByRole('button', { name: 'Записать ключ' }).click()
    await expect(panel.getByText('Ключ сервиса openai записан.')).toBeVisible({
      timeout: 8000,
    })
    await expect(page.locator('body')).not.toContainText(
      'sk-e2e-service-MARKER-1',
    )

    // OAuth: ссылка на страницу входа появляется после операции
    await panel.getByRole('button', { name: 'Войти по OAuth' }).click()
    const link = page.getByRole('link', {
      name: 'Открыть страницу входа openai',
    })
    await expect(link).toBeVisible({ timeout: 8000 })
    const href = await link.getAttribute('href')
    expect(href).toMatch(/^https:\/\//)
    await expect(panel.getByText(/sbx secret set openai --oauth/)).toBeVisible()
  })

  test('окружение хоста: перечень без значений, импорт выбранных с подтверждением', async ({
    page,
  }) => {
    await page.goto('/environment/keys')
    const section = page.getByRole('region', {
      name: 'Ключи в окружении хоста',
    })
    await expect(section).toBeVisible()
    // перечень без значений: переменные и сервисы, не сами значения
    await expect(section).toContainText('ANTHROPIC_API_KEY')
    await expect(section).toContainText('GITHUB_TOKEN')

    await section
      .getByRole('checkbox', { name: 'Выбрать переменную GITHUB_TOKEN' })
      .check()
    await section
      .getByRole('button', { name: 'Импортировать выбранные' })
      .click()

    const confirm = page.getByRole('dialog', {
      name: 'Импортировать переменные окружения?',
    })
    await expect(confirm).toBeVisible()
    await expect(confirm).toContainText('GITHUB_TOKEN → ключ сервиса github')
    await confirm.getByRole('button', { name: 'Импортировать' }).click()

    await expect(
      section.getByText('Записано: 1. Пропущено: 0. Не удалось: 0.'),
    ).toBeVisible({ timeout: 8000 })
    // после импорта в перечне помечено «записан»
    await expect(
      section.getByRole('row', { name: /GITHUB_TOKEN/ }),
    ).toContainText('записан')
  })

  test('пакетная настройка из файла: предпросмотр без значений и импорт', async ({
    page,
  }) => {
    await page.goto('/environment/keys')
    await page
      .getByRole('button', { name: 'Пакетная настройка из файла…' })
      .click()

    const dialog = page.getByRole('dialog', {
      name: 'Пакетная настройка из файла',
    })
    await expect(dialog).toBeVisible()
    await dialog
      .getByLabel('Файл или текст')
      .fill(
        [
          'api.example.com E2E_FILE_KEY=one-e2e-value-MARKER',
          'other.example.net E2E_OTHER_KEY=two-e2e-value-MARKER',
        ].join('\n'),
      )
    await dialog.getByRole('button', { name: 'Предпросмотр' }).click()

    const table = dialog.getByRole('table', {
      name: 'Предпросмотр: переменная → хосты',
    })
    await expect(table).toBeVisible()
    await expect(table).toContainText('E2E_FILE_KEY')
    await expect(table).toContainText('E2E_OTHER_KEY')
    await expect(table).toContainText('api.example.com')
    await expect(table).toContainText('новая')
    // значения в предпросмотре не показываются
    await expect(table).not.toContainText('one-e2e-value-MARKER')
    await expect(table).not.toContainText('two-e2e-value-MARKER')

    await dialog.getByRole('button', { name: 'Импортировать' }).click()
    await expect(dialog).toBeHidden({ timeout: 8000 })
    await expect(
      page.getByText('Записано: 2. Пропущено: 0. Не удалось: 0.'),
    ).toBeVisible({
      timeout: 8000,
    })

    // записи в списке пользовательских ключей, значений нигде нет
    const customTable = page.getByRole('table', { name: 'Пользовательские' })
    await expect(customTable).toContainText('E2E_FILE_KEY')
    await expect(customTable).toContainText('E2E_OTHER_KEY')
    await expect(customTable).toContainText('api.example.com')
    await expect(customTable).toContainText('other.example.net')
    await expect(page.locator('body')).not.toContainText('one-e2e-value-MARKER')
    await expect(page.locator('body')).not.toContainText('two-e2e-value-MARKER')
  })
})
