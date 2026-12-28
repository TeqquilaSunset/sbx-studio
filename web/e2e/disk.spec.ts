// Сквозные сценарии блока «место, скорость, журнал, архив» (пакет 3.6,
// T-3.6.2, T-3.6.3, T-3.6.4, T-3.6.7) на режиме-заглушке: сводки места
// в демо-режиме (очистка скрыта), замер скорости, диалог очистки до
// подтверждения и после (сценарии `disk` и `disk_changed`), смена
// уровня журнала демона (с T-3.11.11 карточка в «Настройках sbx»),
// диагностический архив с итогом.

import { expect, test, type Page } from '@playwright/test'

// NFR-L10N-01: язык интерфейса по умолчанию — язык ОС; здесь — русский.
test.use({ locale: 'ru-RU' })

async function withScenario(page: Page, path: string, scenario: string) {
  await page.addInitScript((value) => {
    ;(window as unknown as { sbxMockEnvironment?: string }).sbxMockEnvironment =
      value
  }, scenario)
  await page.goto(path)
}

test.describe('Место, скорость, журнал, архив (пакет 3.6)', () => {
  test('демо-режим: сводки места и том видны, очистка скрыта с пояснением', async ({
    page,
  }) => {
    await page.goto('/diagnostics')

    const disk = page.getByTestId('disk-card')
    await expect(disk.getByText('Занятое место')).toBeVisible()
    const summaries = disk.getByTestId('disk-summaries')
    await expect(summaries.getByText('Образы')).toBeVisible()
    await expect(summaries.getByText('Контейнеры')).toBeVisible()
    await expect(summaries.getByText('Тома')).toBeVisible()
    // Сводка без списка подробностей — строкой под карточками
    await expect(disk.getByTestId('disk-summary-line')).toContainText(
      'Кеш реестра китов:',
    )
    await expect(disk.getByTestId('disk-volume')).toContainText('свободно')
    // Развороты с подробностями
    await disk.getByText(/Образы \(/).click()
    await expect(disk.getByText('kit-demo0000demo:1.0.0')).toBeVisible()
    // Очистка в демо скрыта с пояснением
    await expect(
      disk.getByText(/В демо-режиме очистка недоступна/),
    ).toBeVisible()
    await expect(disk.getByRole('button', { name: 'Очистить' })).toHaveCount(0)
  })

  test('замер скорости: вердикт, скорость, объём и время пробы', async ({
    page,
  }) => {
    await page.goto('/diagnostics')

    const speed = page.getByTestId('speed-card')
    await speed.getByRole('button', { name: 'Измерить' }).click()
    const result = speed.getByTestId('speed-result')
    await expect(result.getByTestId('speed-verdict')).toHaveText('Качается')
    await expect(result.getByTestId('speed-value')).toContainText(
      'Скорость записи',
    )
    await expect(result).toContainText('Объём пробы')
    await expect(result).toContainText('Время пробы')
  })

  test('уровень журнала: в демо применение скрыто, оговорка одна над разделами', async ({
    page,
  }) => {
    // Карточка «Журнал демона» живёт в «Настройках sbx» (T-3.11.11)
    await page.goto('/settings/sbx')

    await expect(page.getByTestId('sbx-settings-demo-note')).toBeVisible()
    const card = page.getByTestId('log-level-card')
    await expect(card.getByText('Общий журнал')).toBeVisible()
    await expect(card.getByText(/демо-режим/i)).toHaveCount(0)
    await expect(card.getByRole('button', { name: 'Применить' })).toHaveCount(0)
    // Уровни всё же показаны (чтение в демо работает)
    const selects = card.getByRole('combobox')
    await expect(selects).toHaveCount(2)
  })

  test('диалог очистки: перечень с родом кандидатов, подтверждение и итог', async ({
    page,
  }) => {
    await withScenario(page, '/diagnostics', 'disk')

    const disk = page.getByTestId('disk-card')
    await disk.getByRole('button', { name: 'Очистить' }).click()

    const dialog = page.getByRole('dialog', { name: 'Очистка места' })
    await expect(
      dialog.getByText('sbx-kit-builder', { exact: true }),
    ).toBeVisible()
    await expect(dialog.getByText('сборщик китов sbx')).toBeVisible()
    await expect(
      dialog.getByText(/будет создан заново при следующей сборке/),
    ).toBeVisible()
    await expect(dialog.getByText('dotnet10', { exact: true })).toBeVisible()

    // Перечень показывается целиком, без флажков по кандидатам: один флажок
    // подтверждения второго класса — «Удалить перечисленное»
    await expect(
      dialog.locator('[data-cleanup-name] input[type="checkbox"]'),
    ).toHaveCount(0)
    await expect(
      dialog.getByText('Будут удалены все перечисленные объекты.'),
    ).toBeVisible()
    await expect(
      dialog.getByText(/SSH-подключения к удаляемым песочницам разорвутся/),
    ).toBeVisible()
    await dialog
      .getByRole('checkbox', { name: 'Удалить перечисленное' })
      .check()
    await dialog.getByRole('button', { name: 'Очистить' }).click()

    // Операция ведётся на месте; после успеха — итог
    await expect(disk.getByText('Очистка выполнена')).toBeVisible({
      timeout: 10_000,
    })
  })

  test('перечень изменился после просмотра: карточка и «Показать перечень заново»', async ({
    page,
  }) => {
    await withScenario(page, '/diagnostics', 'disk_changed')

    const disk = page.getByTestId('disk-card')
    await disk.getByRole('button', { name: 'Очистить' }).click()
    const dialog = page.getByRole('dialog', { name: 'Очистка места' })
    await dialog
      .getByRole('checkbox', { name: 'Удалить перечисленное' })
      .check()
    await dialog.getByRole('button', { name: 'Очистить' }).click()

    // Ничего не удалено — карточка с пояснением и кнопкой повтора
    await expect(disk.getByText('Перечень очистки изменился')).toBeVisible({
      timeout: 10_000,
    })
    await disk.getByRole('button', { name: 'Показать перечень заново' }).click()
    await expect(
      page.getByRole('dialog', { name: 'Очистка места' }),
    ).toBeVisible()
  })

  test('уровень журнала: смена прокси на debug применяется', async ({
    page,
  }) => {
    // Карточка «Журнал демона» живёт в «Настройках sbx» (T-3.11.11)
    await withScenario(page, '/settings/sbx', 'disk')

    const card = page.getByTestId('log-level-card')
    const selects = card.getByRole('combobox')
    await expect(selects).toHaveCount(2)
    // Второй выбор — прокси
    await selects.nth(1).selectOption('debug')
    await card.getByRole('button', { name: 'Применить' }).click()

    await expect(card.getByText('Уровень журнала обновлён')).toBeVisible({
      timeout: 10_000,
    })
    // После перечитывания заглушка отвечает новым уровнем
    await expect(selects.nth(1)).toHaveValue('debug', { timeout: 10_000 })
  })

  test('диагностический архив: состав, папка по умолчанию и итог с путём', async ({
    page,
  }) => {
    await page.goto('/diagnostics')

    const archive = page.getByTestId('archive-card')
    await archive.getByRole('button', { name: 'Собрать архив' }).click()

    const dialog = page.getByRole('dialog', { name: 'Диагностический архив' })
    await expect(dialog.getByText('Что включить')).toBeVisible()
    await expect(dialog.getByText('Журнал приложения')).toBeVisible()
    await expect(dialog.getByText(/Секреты и личные данные/)).toBeVisible()
    const destination = dialog.getByRole('textbox')
    await expect(destination).toHaveValue('C:/sbx-demo/Downloads')

    await dialog.getByRole('button', { name: 'Сохранить' }).click()
    const result = archive.getByTestId('archive-result')
    await expect(result).toContainText(/sbx-studio-diagnostics-.*\.zip/, {
      timeout: 10_000,
    })
    await expect(result).toContainText('файлов: 7')
    await expect(
      result.getByRole('button', { name: 'Копировать' }),
    ).toBeVisible()
  })
})
