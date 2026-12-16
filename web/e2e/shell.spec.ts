import { expect, test } from '@playwright/test'

// NFR-L10N-01: язык интерфейса по умолчанию — язык ОС; в этих сценариях
// локаль браузера зафиксирована как русская, тексты проверяются на русском.
test.use({ locale: 'ru-RU' })

// Сквозной сценарий на режиме-заглушке (VITE_API_MODE=mock, см. playwright.config.ts):
// открыть «/», открыть панель операций, отменить операцию, увидеть «прерывается».

test('панель операций: отмена долгой операции даёт статус «прерывается»', async ({
  page,
}) => {
  await page.goto('/')

  // Метка демо-режима в верхней строке (на обзоре — та же надпись)
  await expect(page.getByTitle('Демо: без настоящего sbx')).toBeVisible()

  // Открыть панель операций
  await page.getByTestId('operations-toggle').click()
  const dialog = page.getByRole('dialog', { name: 'Операции' })
  await expect(dialog).toBeVisible()

  // Долгая операция выполняется и отменяется
  await expect(dialog.getByText('Проверка библиотеки')).toBeVisible()
  await dialog
    .getByRole('button', { name: 'Отменить операцию Проверка библиотеки' })
    .click()
  await expect(dialog.getByText('прерывается')).toBeVisible()

  // После льготного времени — «прервано»
  await expect(dialog.getByText('прервано')).toBeVisible({ timeout: 10_000 })

  // Клик по операции открывает журнал
  await dialog
    .getByRole('button', {
      name: 'Открыть журнал операции Проверка библиотеки',
    })
    .click()
  await expect(
    page.getByRole('heading', { name: 'Проверка библиотеки' }),
  ).toBeVisible()
  await expect(
    page.getByRole('region', { name: 'Журнал операции' }),
  ).toBeVisible()
})

test('палитра команд: Ctrl+K открывает, Esc закрывает, переход по разделу', async ({
  page,
}) => {
  await page.goto('/')
  // Интерфейс должен успеть смонтироваться: под нагрузкой машины Ctrl+K приходил раньше
  await expect(page.getByRole('heading', { name: 'Обзор' })).toBeVisible()

  await page.keyboard.press('Control+k')
  const palette = page.getByRole('dialog', { name: 'Открыть палитру команд' })
  await expect(palette).toBeVisible()

  // Esc закрывает палитру
  await page.keyboard.press('Escape')
  await expect(palette).not.toBeVisible()

  // Переход по разделу через палитру
  await page.keyboard.press('Control+k')
  await expect(palette).toBeVisible()
  await page.keyboard.type('Запуски')
  await page.keyboard.press('Enter')
  await expect(page).toHaveURL(/\/runs$/)
  await expect(
    page.getByRole('heading', { name: 'Запуски', level: 1 }),
  ).toBeVisible()
})
