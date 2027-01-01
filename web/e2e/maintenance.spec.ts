// Сквозной сценарий обслуживания sbx (T-3.6.5, T-3.6.8, T-3.6.6) на
// режиме-заглушке: редактируемый сценарий window.sbxMockEnvironment=
// 'editable' (демо выключено), у обновления — хук sbxMockUpdateAvailable
// для сценария «обновления нет». Подтверждение выхода, обновление (успех
// и «обновления нет»), мастер сброса до слова-подтверждения и успех с
// переходом на мастер первого запуска.

import { expect, test, type Page } from '@playwright/test'

// NFR-L10N-01: язык интерфейса по умолчанию — язык ОС; здесь — русский.
test.use({ locale: 'ru-RU' })

async function openEditable(
  page: Page,
  path: string,
  updateAvailable = true,
): Promise<void> {
  await page.addInitScript((up) => {
    const w = window as unknown as {
      sbxMockEnvironment?: string
      sbxMockUpdateAvailable?: boolean
    }
    w.sbxMockEnvironment = 'editable'
    w.sbxMockUpdateAvailable = up
  }, updateAvailable)
  await page.goto(path)
}

async function confirmDialog(
  page: Page,
  title: string,
  button: string,
): Promise<void> {
  const dialog = page.getByRole('dialog', { name: title })
  await expect(dialog).toBeVisible()
  await dialog.getByRole('button', { name: button }).click()
}

test.describe('Обслуживание sbx (T-3.6.5, T-3.6.8, T-3.6.6)', () => {
  test('выход из Docker: подтверждение второго класса и операция на месте', async ({
    page,
  }) => {
    await openEditable(page, '/diagnostics')

    const card = page.getByTestId('maintenance-card')
    await expect(card.getByText('Обслуживание sbx')).toBeVisible()

    await card.getByRole('button', { name: 'Выйти из Docker' }).click()
    const dialog = page.getByRole('dialog', { name: 'Выйти из Docker?' })
    await expect(dialog).toBeVisible()
    await expect(dialog.getByText('Пропадёт')).toBeVisible()
    await expect(
      dialog.getByRole('listitem').filter({ hasText: 'Работающих песочниц' }),
    ).toBeVisible()
    await expect(
      dialog.getByText(
        'Вход в Docker будет отозван — понадобится войти снова.',
      ),
    ).toBeVisible()

    // Отмена не подаёт операцию
    await dialog.getByRole('button', { name: 'Отменить' }).click()
    await expect(dialog).toHaveCount(0)

    await card.getByRole('button', { name: 'Выйти из Docker' }).click()
    await confirmDialog(page, 'Выйти из Docker?', 'Выйти из Docker')
    await expect(card.getByText('Выход из Docker выполнен')).toBeVisible({
      timeout: 10_000,
    })
  })

  test('обновление sbx: успех с новыми версиями из шага verify', async ({
    page,
  }) => {
    await openEditable(page, '/diagnostics')

    const card = page.getByTestId('maintenance-card')
    await card.getByRole('button', { name: 'Обновить sbx' }).click()
    const dialog = page.getByRole('dialog', { name: 'Обновить sbx?' })
    await expect(
      dialog.getByText(/Будет поставлено то обновление/),
    ).toBeVisible()
    await dialog.getByRole('button', { name: 'Обновить sbx' }).click()

    await expect(card.getByText('sbx обновлён')).toBeVisible({
      timeout: 10_000,
    })
    await expect(
      card.getByText('Новая версия sbx: клиент v0.57.0, демон v0.57.0.'),
    ).toBeVisible()
  })

  test('обновления нет: карточка с выводом CLI, изменений нет', async ({
    page,
  }) => {
    await openEditable(page, '/diagnostics', false)

    const card = page.getByTestId('maintenance-card')
    await card.getByRole('button', { name: 'Обновить sbx' }).click()
    await confirmDialog(page, 'Обновить sbx?', 'Обновить sbx')

    await expect(
      card.getByText('Обновить sbx не удалось: команда завершилась с кодом 1.'),
    ).toBeVisible({ timeout: 10_000 })

    // Вывод CLI — в развороте
    const output = card.getByText('error: no update has been downloaded')
    await expect(output).toBeHidden()
    await card.getByText('Вывод команды').click()
    await expect(output).toBeVisible()
  })

  test('сброс sbx: мастер до слова-подтверждения, кнопка без слова недоступна', async ({
    page,
  }) => {
    await openEditable(page, '/diagnostics')

    const card = page.getByTestId('maintenance-card')
    await card.getByRole('button', { name: 'Сбросить sbx' }).click()

    // Шаг 1: живые факты из списков и «Доктора»
    const step1 = page.getByTestId('reset-step-1')
    await expect(step1).toBeVisible()
    await expect(
      step1.getByText('Будут удалены остановленные песочницы: 2.'),
    ).toBeVisible()
    await expect(
      step1.getByText('Будет удалён сохранённый ключ: 1.'),
    ).toBeVisible()
    await expect(
      step1.getByText(
        'Настройка SSH для редакторов будет убрана (сейчас: настроен).',
      ),
    ).toBeVisible()
    await expect(
      step1.getByText('Будут удалены политика сети и локальные шаблоны.'),
    ).toBeVisible()
    await expect(
      step1.getByRole('link', { name: 'Сохранить шаблоны в тары' }),
    ).toBeVisible()

    // Переключатель сохранения ключей меняет перечень
    await step1
      .getByRole('switch', { name: 'Сохранить сохранённые ключи' })
      .click()
    await expect(
      step1.getByText('Сохранённые ключи останутся — сброс их не тронет.'),
    ).toBeVisible()

    // Шаг 2: слово-подтверждение
    await page.getByRole('button', { name: 'Продолжить' }).click()
    const step2 = page.getByTestId('reset-step-2')
    await expect(step2).toBeVisible()
    const confirm = page
      .getByRole('dialog', { name: 'Сбросить sbx' })
      .getByRole('button', { name: 'Сбросить sbx' })
    await expect(confirm).toBeDisabled()

    await page.getByTestId('reset-confirm-input').fill('удалить всё')
    await expect(confirm).toBeDisabled()
  })

  test('сброс sbx: подтверждение словом, операция и переход на онбординг', async ({
    page,
  }) => {
    await openEditable(page, '/diagnostics')

    const card = page.getByTestId('maintenance-card')
    await card.getByRole('button', { name: 'Сбросить sbx' }).click()
    await page.getByTestId('reset-step-1').waitFor()
    await page.getByRole('button', { name: 'Продолжить' }).click()
    await page.getByTestId('reset-step-2').waitFor()

    // Слово-подтверждение — без учёта регистра и крайних пробелов
    await page.getByTestId('reset-confirm-input').fill('  СБРОСИТЬ ')
    const confirm = page
      .getByRole('dialog', { name: 'Сбросить sbx' })
      .getByRole('button', { name: 'Сбросить sbx' })
    await expect(confirm).toBeEnabled()
    await confirm.click()

    // После успеха — мастер первого запуска: интерфейс уходит с «Доктора»,
    // поэтому итог операции может быть виден одно мгновение — проверяем URL
    await page.waitForURL('**/onboarding', { timeout: 10_000 })
    await expect(page).toHaveURL(/\/onboarding$/)
  })
})
