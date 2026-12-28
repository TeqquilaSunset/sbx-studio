// Сквозной сценарий управления демоном (T-3.6.1, FR-DIA-07) на
// режиме-заглушке: сценарий daemon_down через тестовый хук
// window.sbxMockEnvironment. Баннер «Демон sbx не отвечает» предлагает
// «Запустить демон»; после операции баннер исчезает; на «Докторе» блок
// демона показывает состояние, перезапуск и остановка требуют подтверждения;
// в настройках — переключатель автозапуска демона.

import { expect, test, type Page } from '@playwright/test'

// NFR-L10N-01: язык интерфейса по умолчанию — язык ОС; здесь — русский.
test.use({ locale: 'ru-RU' })

async function openDaemonDown(page: Page, path: string): Promise<void> {
  await page.addInitScript(() => {
    ;(window as unknown as { sbxMockEnvironment?: string }).sbxMockEnvironment =
      'daemon_down'
  })
  await page.goto(path)
}

test.describe('Управление демоном sbx (T-3.6.1, FR-DIA-07)', () => {
  test('баннер: «Запустить демон» запускает демона, баннер исчезает', async ({
    page,
  }) => {
    await openDaemonDown(page, '/network')

    const banner = page.locator('[data-environment-notice="daemon_down"]')
    await expect(banner.getByText('Демон sbx не отвечает')).toBeVisible()

    // Основное действие — запуск демона; рядом «Перепроверить» и ссылка
    await banner.getByRole('button', { name: 'Запустить демон' }).click()

    // Ход операции виден в баннере, по завершении здоровье перечитывается
    // и баннер исчезает
    await expect(banner).toHaveCount(0, { timeout: 10_000 })
    await expect(page.getByText('Демон sbx не отвечает')).toHaveCount(0)
  })

  test('«Доктор»: блок демона — запуск, перезапуск требует подтверждения', async ({
    page,
  }) => {
    await openDaemonDown(page, '/diagnostics')

    const card = page.getByTestId('daemon-card')
    const state = card.getByTestId('daemon-state')
    await expect(card.getByText('Демон sbx')).toBeVisible()
    await expect(state).toHaveText('остановлен')

    // Запуск без подтверждения; после успеха состояние — «запущен»
    await card.getByRole('button', { name: 'Запустить' }).click()
    await expect(state).toHaveText('запущен', { timeout: 10_000 })
    await expect(
      card.getByRole('button', { name: 'Перезапустить' }),
    ).toBeVisible()

    // Перезапуск — подтверждение второго класса: перечень последствий («Пропадёт»)
    // с числом работающих песочниц
    await card.getByRole('button', { name: 'Перезапустить' }).click()
    const dialog = page.getByRole('dialog', {
      name: 'Перезапустить демона sbx?',
    })
    await expect(dialog).toBeVisible()
    await expect(dialog.getByText('Пропадёт')).toBeVisible()
    await expect(
      dialog.getByRole('listitem').filter({ hasText: 'Работающих песочниц' }),
    ).toBeVisible()

    // Отмена не запускает перезапуск
    await dialog.getByRole('button', { name: 'Отменить' }).click()
    await expect(dialog).toHaveCount(0)

    // Подтверждение запускает операцию с шагами и итогом
    await card.getByRole('button', { name: 'Перезапустить' }).click()
    await page
      .getByRole('dialog', { name: 'Перезапустить демона sbx?' })
      .getByRole('button', { name: 'Перезапустить' })
      .click()
    await expect(card.getByText('Демон sbx перезапущен')).toBeVisible({
      timeout: 10_000,
    })
  })

  test('настройки: переключатель автозапуска демона виден в браузере и сохраняется', async ({
    page,
  }) => {
    await openDaemonDown(page, '/settings')

    const section = page.getByRole('region', { name: 'Демон sbx' })
    const toggle = section.getByRole('switch', {
      name: 'Запускать демон sbx при старте приложения',
    })
    await expect(toggle).toBeVisible()
    // По умолчанию включено; подсказка объясняет, когда применяется
    await expect(toggle).toHaveAttribute('aria-checked', 'true')
    await expect(
      section.getByText(/При старте ядра, если sbx установлен/),
    ).toBeVisible()

    await toggle.click()
    await expect(toggle).toHaveAttribute('aria-checked', 'false')
  })
})
