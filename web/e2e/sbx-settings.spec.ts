// Сквозной сценарий «Настройки sbx» (T-3.6.9…T-3.6.11, FR-SET-01…05, SC-22)
// на режиме-заглушке: экран вместо заглушки, карточки частых настроек и
// таблица с фильтрами, изменение настройки (bool и строка прокси) до успеха,
// сброс переопределения, проверка пути к реестру, демо-режим только для
// чтения и состояние «демон не работает» с запуском демона.
// Действия меняют состояние заглушки — редактируемый сценарий e2e
// (window.sbxMockEnvironment = 'editable').

import { expect, test, type Page } from '@playwright/test'

// NFR-L10N-01: язык интерфейса по умолчанию — язык ОС; здесь — русский.
test.use({ locale: 'ru-RU' })

async function openEditable(page: Page, path = '/settings/sbx'): Promise<void> {
  await page.addInitScript(() => {
    ;(window as unknown as { sbxMockEnvironment?: string }).sbxMockEnvironment =
      'editable'
  })
  await page.goto(path)
}

test.describe('Настройки sbx (SC-22, FR-SET-01…05)', () => {
  test('экран вместо заглушки: заголовок, карточки и таблица', async ({
    page,
  }) => {
    await openEditable(page)

    await expect(
      page.getByRole('heading', { name: 'Настройки sbx' }),
    ).toBeVisible()

    // Карточки частых настроек в порядке ответа
    await expect(page.getByText('Частые настройки')).toBeVisible()
    await expect(page.getByTestId('sbx-card-proxy')).toBeVisible()
    await expect(page.getByTestId('sbx-card-telemetry')).toBeVisible()
    await expect(page.getByTestId('sbx-card-kit_sources')).toBeVisible()

    // Таблица остальных настроек с поиском; проба пути к реестру — на «Докторе» (T-3.12.32)
    await expect(
      page.getByRole('region', { name: 'Остальные настройки' }),
    ).toBeVisible()
    await expect(page.getByTestId('sbx-registry-path')).toHaveCount(0)
    // Маскированное значение показывается маской в карточке прокси
    await expect(
      page
        .getByTestId('sbx-card-proxy')
        .getByRole('textbox', { name: 'proxy' }),
    ).toHaveValue('http://svc-user:••••••@corp-proxy.local:3128')
  })

  test('поиск по тексту; ключи карточек в таблице не повторяются; заблокированная настройка без правки', async ({
    page,
  }) => {
    await openEditable(page)

    const table = page.getByRole('region', {
      name: 'Остальные настройки',
    })
    // Ключ карточки телеметрии в таблице не показывается
    await expect(
      table.getByRole('row', { name: /telemetry\.disabled/ }),
    ).toHaveCount(0)
    await expect(
      table.getByRole('row', { name: /builder\.parallel_jobs/ }),
    ).toBeVisible()

    // Заблокированная источником env строка: «Изменить» выключено с пояснением
    const lockedRow = table.getByRole('row', { name: /sandbox\.image/ })
    await expect(
      lockedRow.getByRole('button', { name: 'Изменить' }),
    ).toBeDisabled()

    await page
      .getByPlaceholder('Поиск по ключу или описанию')
      .fill('builder.parallel')
    await expect(
      table.getByRole('row', { name: /daemon\.metrics/ }),
    ).toHaveCount(0)
    await expect(
      table.getByRole('row', { name: /builder\.parallel_jobs/ }),
    ).toBeVisible()
  })

  test('изменение bool: операция до успеха, переключатель карточки и баннер перезапуска', async ({
    page,
  }) => {
    await openEditable(page)

    const table = page.getByRole('region', {
      name: 'Остальные настройки',
    })
    await table
      .getByRole('row', { name: /daemon\.metrics/ })
      .getByRole('button', { name: 'Изменить' })
      .click()

    const dialog = page.getByTestId('sbx-edit-dialog')
    await expect(dialog).toBeVisible()
    await dialog.getByRole('switch').click()
    // Кнопки диалога — в футере, вне блока содержимого
    await page.getByRole('button', { name: 'Сохранить' }).click()

    // Ход операции на месте и итог
    await expect(
      page.getByText('Настройка daemon.metrics изменена'),
    ).toBeVisible({ timeout: 10_000 })

    // Настройка требует перезапуска демона — баннер с кнопкой
    await expect(page.getByText('Требуется перезапуск демона')).toBeVisible()
    await expect(
      page.getByRole('button', { name: 'Перезапустить демон' }),
    ).toBeVisible()
  })

  test('изменение прокси из карточки: предупреждения об открытом хранении и маске', async ({
    page,
  }) => {
    await openEditable(page)

    const card = page.getByTestId('sbx-card-proxy')
    // Предупреждение о хранении адреса на диске в открытом виде — под карточкой прокси
    await expect(
      card.getByText('sbx хранит адрес прокси на диске в открытом виде.'),
    ).toBeVisible()
    // Ключ прокси показан в карточке и в таблице остальных настроек не повторяется
    await expect(
      page
        .getByRole('region', { name: 'Остальные настройки' })
        .getByRole('row', { name: /^proxy\b/ }),
    ).toHaveCount(0)

    const field = card.getByRole('textbox', { name: 'proxy' })
    await field.fill('http://new-user:pw-secret@other-proxy.local:3128')
    await card.getByRole('button', { name: 'Подтвердить' }).click()

    const dialog = page.getByRole('dialog')
    // Учётные данные в новом значении — предупреждение о маске в таблице
    await expect(
      dialog.getByText(/в таблице значение будет показано маской/),
    ).toBeVisible()
    await dialog.getByRole('button', { name: 'Сохранить' }).click()

    await expect(page.getByText('Настройка proxy изменена')).toBeVisible({
      timeout: 10_000,
    })
    // После операции значение в карточке — с маской
    await expect(
      page
        .getByTestId('sbx-card-proxy')
        .getByRole('textbox', { name: 'proxy' }),
    ).toHaveValue('http://new-user:••••••@other-proxy.local:3128')
  })

  test('сброс переопределения с подтверждением', async ({ page }) => {
    await openEditable(page)

    const table = page.getByRole('region', {
      name: 'Остальные настройки',
    })
    await table
      .getByRole('row', { name: /builder\.parallel_jobs/ })
      .getByRole('button', { name: 'Сбросить' })
      .click()

    const dialog = page.getByRole('dialog', {
      name: 'Сбросить настройку builder.parallel_jobs?',
    })
    await expect(dialog).toBeVisible()
    await dialog.getByRole('button', { name: 'Сбросить' }).click()

    await expect(
      page.getByText('Настройка builder.parallel_jobs сброшена'),
    ).toBeVisible({ timeout: 10_000 })
  })

  test('проверка пути к реестру на «Докторе»: путь здоров, реестр ответил 401', async ({
    page,
  }) => {
    await openEditable(page, '/diagnostics')

    await page.getByRole('button', { name: 'Проверить путь к реестру' }).click()
    const result = page.getByTestId('sbx-registry-result')
    await expect(
      result.getByText('Путь здоров: реестр ответил 401'),
    ).toBeVisible()
    await expect(result.getByText('Код ответа: 401')).toBeVisible()
    await expect(result.getByText(/Время проверки: \d+ мс/)).toBeVisible()
  })

  test('демон не работает: баннер с «Запустить демон», таблица скрыта, после запуска — таблица', async ({
    page,
  }) => {
    await page.addInitScript(() => {
      ;(
        window as unknown as { sbxMockEnvironment?: string }
      ).sbxMockEnvironment = 'daemon_down'
    })
    await page.goto('/settings/sbx')

    const banner = page.locator('[data-environment-notice="daemon_down"]')
    await expect(banner.getByText('Демон sbx не отвечает')).toBeVisible()
    await expect(
      page.getByRole('region', { name: 'Остальные настройки' }),
    ).toHaveCount(0)

    await banner.getByRole('button', { name: 'Запустить демон' }).click()

    // После запуска баннер исчезает, таблица загружается
    await expect(banner).toHaveCount(0, { timeout: 15_000 })
    await expect(
      page.getByRole('region', { name: 'Остальные настройки' }),
    ).toBeVisible({ timeout: 15_000 })
    await expect(
      page.getByRole('row', { name: /builder\.parallel_jobs/ }),
    ).toBeVisible()
  })

  test('демо-режим: только чтение, пробы пути к реестру на экране нет', async ({
    page,
  }) => {
    // Сценарий по умолчанию — демо (demo: true в статусе)
    await page.goto('/settings/sbx')

    // Оговорка демо-режима одна — над разделами страницы
    await expect(page.getByTestId('sbx-settings-demo-note')).toBeVisible()
    await expect(page.getByText(/Демо-режим: таблицу и карточки/)).toHaveCount(
      1,
    )
    const table = page.getByRole('region', {
      name: 'Остальные настройки',
    })
    await expect(
      table
        .getByRole('row', { name: /builder\.parallel_jobs/ })
        .getByRole('button', {
          name: 'Изменить',
        }),
    ).toBeDisabled()
    await expect(page.getByTestId('sbx-registry-path')).toHaveCount(0)
  })

  test('демо-режим: на «Докторе» проба пути к реестру скрыта с пояснением', async ({
    page,
  }) => {
    await page.goto('/diagnostics')

    await expect(
      page.getByText(/В демо-режиме сетевые пробы не выполняются/),
    ).toBeVisible()
    await expect(
      page.getByRole('button', { name: 'Проверить путь к реестру' }),
    ).toHaveCount(0)
  })
})
