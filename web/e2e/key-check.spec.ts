// Сквозной сценарий проверки ключа на режиме-заглушке (VITE_API_MODE=mock,
// FR-SEC-05, T-3.8.1): кнопка «Проверить» в строке пользовательского ключа
// открывает диалог, без работающих песочниц объясняет причину, а после
// создания песочницы выполняет проверку — демо-вердикт по имени песочницы
// (badkey → invalid) и действие «Обновить значение ключа» к форме. Здесь же
// шаг мастера «Ключ модели» (FR-ONB-09): провайдеры, «Добавить ключ».
// Состояние заглушки живёт в памяти страницы: переходы внутри сценария —
// только по ссылкам приложения, без полной перезагрузки (page.goto).

import { expect, test, type Page } from '@playwright/test'

test.use({ locale: 'ru-RU' })

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    ;(window as unknown as { sbxMockEnvironment?: string }).sbxMockEnvironment =
      'editable'
  })
})

// На странице две формы с полем «Значение» (ключ и сервисный ключ) — поля
// ищутся в форме добавления ключа
const keyForm = (page: Page) => page.getByRole('form', { name: 'Новый ключ' })

async function addCustomKey(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Добавить ключ' }).click()
  const form = keyForm(page)
  await form.getByLabel('Хосты').fill('api.example.com')
  await form.getByLabel('Имя переменной').fill('E2E_KEY')
  await form.getByLabel('Значение', { exact: true }).fill('sk-e2e-check-value')
  await form.getByRole('button', { name: 'Сохранить', exact: true }).click()
  const row = page.getByRole('row', { name: /E2E_KEY/ })
  await expect(row).toBeVisible()
}

test.describe('Проверка ключа — заглушка', () => {
  test('без песочниц объяснение, с песочницей — вердикт и действие к форме', async ({
    page,
  }) => {
    await page.goto('/environment/keys')
    await addCustomKey(page)

    // Работающих песочниц нет: диалог объясняет и не даёт запустить
    await page.getByRole('button', { name: 'Проверить' }).click()
    const dialog = page.getByRole('dialog', {
      name: 'Проверка ключа: E2E_KEY',
    })
    await expect(
      dialog.getByText(
        'Работающих песочниц нет: проверка выполняется запросом из песочницы. Запустите песочницу и повторите проверку.',
      ),
    ).toBeVisible()
    await expect(
      dialog.getByRole('button', { name: 'Проверить' }),
    ).toBeDisabled()
    // Кнопка-крестик шапки диалога
    await dialog.getByLabel('Закрыть', { exact: true }).click()
    await expect(dialog).not.toBeVisible()

    // Создаём песочницу с именем-сценарием: badkey → вердикт invalid (401)
    await page.getByRole('link', { name: 'Песочницы' }).click()
    await page.getByRole('button', { name: 'Создать песочницу' }).click()
    await page
      .getByLabel('Шаблон')
      .selectOption('docker.io/library/dotnet10:1.0.0')
    await page.getByLabel('Имя песочницы').fill('e2e-badkey-check')
    await page.getByLabel('Основная папка').fill('C:/work/proj')
    await page.getByRole('button', { name: 'Создать', exact: true }).click()
    await expect(page).toHaveURL(/\/sandboxes\/e2e-badkey-check$/, {
      timeout: 10_000,
    })

    // Назад к ключам по ссылке раздела — без перезагрузки страницы
    await page.getByRole('link', { name: 'Ключи' }).click()
    await page.getByRole('button', { name: 'Проверить' }).click()
    const checkDialog = page.getByRole('dialog', {
      name: 'Проверка ключа: E2E_KEY',
    })
    await expect(checkDialog.getByLabel('Песочница')).toHaveValue(
      'e2e-badkey-check',
    )
    await checkDialog
      .getByRole('button', { name: 'Проверить', exact: true })
      .click()
    await expect(
      checkDialog.getByText(
        'Ключ неверен: сервер ответил кодом 401. Обновите значение ключа.',
      ),
    ).toBeVisible({ timeout: 10_000 })

    // Действие вердикта — к форме ключа с заполненными полями строки
    await checkDialog
      .getByRole('button', { name: 'Обновить значение ключа' })
      .click()
    await expect(checkDialog).not.toBeVisible()
    await expect(keyForm(page).getByLabel('Хосты')).toHaveValue(
      'api.example.com',
    )
    await expect(keyForm(page).getByLabel('Имя переменной')).toHaveValue(
      'E2E_KEY',
    )
  })

  test('шаг мастера «Ключ модели»: провайдеры, пропуск, «Добавить ключ»', async ({
    page,
  }) => {
    await page.goto('/onboarding')
    const nav = page.getByRole('navigation', { name: 'Шаги мастера' })
    await expect(nav.getByRole('button')).toHaveCount(10)
    await nav.getByRole('button', { name: 'Ключ модели' }).click()

    // Провайдеры демо-библиотеки: у обоих ключ не записан
    const providers = page.getByTestId('key-step-providers')
    await expect(providers.getByText('Демо-облако (demo-cloud)')).toBeVisible()
    await expect(providers.getByText('ключ не задан').first()).toBeVisible()
    expect(await providers.getByText('ключ не задан').count()).toBe(2)

    // Шаг необязательный: «Пропустить шаг» помечает его и двигает дальше
    await page.getByRole('button', { name: 'Пропустить шаг' }).click()
    await expect(nav.locator('[data-step-id="key"]')).toHaveAttribute(
      'data-status',
      'skipped',
      { timeout: 10_000 },
    )
    await expect(nav.locator('[data-step-id="profile"]')).toHaveAttribute(
      'aria-current',
      'step',
    )

    // Возврат на шаг: «Добавить ключ» ведёт в раздел ключей
    await nav.getByRole('button', { name: 'Ключ модели' }).click()
    await page.getByRole('button', { name: 'Добавить ключ' }).click()
    await expect(page).toHaveURL(/\/environment\/keys$/)
    await expect(
      page.getByRole('heading', { name: 'Ключи', level: 1 }),
    ).toBeVisible()
  })
})
