// Сквозные сценарии сетевых групп (T-1.8.2): создание с ошибочной записью
// и исправлением, отказ в удалении используемой группы, проход клавиатурой.
// Тесты идут на режиме-заглушке (VITE_API_MODE=mock), без настоящего ядра.

import { expect, test } from '@playwright/test'

// NFR-L10N-01: язык интерфейса по умолчанию — язык ОС; в этих сценариях
// локаль браузера зафиксирована как русская, тексты проверяются на русском.
test.use({ locale: 'ru-RU' })

test.describe('Сетевые группы', () => {
  test('создание группы: ошибочная запись подсвечена, после исправления сохраняется', async ({
    page,
  }) => {
    await page.goto('/network')
    await expect(
      page.getByRole('heading', { name: 'Сетевые группы' }),
    ).toBeVisible()

    await page.getByRole('button', { name: 'Создать группу' }).click()
    await page.getByLabel('Имя файла').fill('e2e-group')
    await page
      .getByRole('dialog', { name: 'Новая сетевая группа' })
      .getByRole('button', { name: 'Создать', exact: true })
      .click()

    await expect(page.getByText('groups/e2e-group.yaml')).toBeVisible()
    await page.getByLabel('Название').fill('Сквозная группа')

    // Только что добавленная пустая строка хоста ещё не показывает ошибку
    await expect(page.getByText(/Запись пустая/)).toHaveCount(0)

    const host = page.getByLabel('Хост, строка 1')
    await host.fill('https://bad.example')
    await expect(page.getByText(/Схема в записи не нужна/)).toBeVisible()
    const bar = page.getByTestId('form-action-bar')
    const save = bar.getByRole('button', { name: 'Сохранить', exact: true })
    await expect(save).toBeDisabled()

    await host.fill('bad.example')
    await expect(page.getByText(/Схема в записи не нужна/)).toBeHidden()
    await expect(save).toBeEnabled()
    await save.click()

    await page.getByRole('button', { name: 'Назад к списку групп' }).click()
    await expect(
      page.getByRole('cell', { name: /Сквозная группа/ }),
    ).toBeVisible()
    await expect(page.getByRole('cell', { name: /e2e-group/ })).toBeVisible()
  })

  test('используемую группу удалить нельзя: показывается, кто ссылается', async ({
    page,
  }) => {
    await page.goto('/network')
    await page
      .getByRole('row', { name: /OpenCode/ })
      .getByRole('button', { name: 'Открыть' })
      .click()
    await expect(page.getByText('groups/opencode.yaml')).toBeVisible()

    await page.getByRole('button', { name: 'Удалить', exact: true }).click()
    const dialog = page.getByRole('dialog', {
      name: 'Удаление группы opencode',
    })
    await dialog
      .getByLabel('Введите имя группы opencode для подтверждения')
      .fill('opencode')
    await dialog.getByRole('button', { name: 'Удалить', exact: true }).click()

    await expect(page.getByText(/Группа opencode используется/)).toBeVisible()
    await expect(
      page.getByText(/Ссылка в images\/opencode\.yaml/),
    ).toBeVisible()
    // Группа осталась в списке
    await page.getByRole('button', { name: 'Назад к списку групп' }).click()
    await expect(page.getByRole('row', { name: /OpenCode/ })).toBeVisible()
  })

  test('полный проход клавиатурой: фокус виден, список открывается и сохраняется', async ({
    page,
  }) => {
    await page.goto('/network')
    await expect(
      page.getByRole('heading', { name: 'Сетевые группы' }),
    ).toBeVisible()

    // Первый Tab — ссылка «Пропустить навигацию», рамка фокуса видна
    await page.keyboard.press('Tab')
    const skipLink = page.locator(':focus')
    await expect(skipLink).toBeVisible()
    expect(
      await skipLink.evaluate((element) => {
        return getComputedStyle(element).outlineStyle !== 'none'
      }),
    ).toBe(true)

    // Tab до кнопки «Создать группу» и активация с клавиатуры
    const createButton = page.getByRole('button', { name: 'Создать группу' })
    for (let step = 0; step < 40; step += 1) {
      if (await createButton.evaluate((element) => element.matches(':focus'))) {
        break
      }
      await page.keyboard.press('Tab')
    }
    expect(
      await createButton.evaluate((element) => element.matches(':focus')),
    ).toBe(true)
    await page.keyboard.press('Enter')

    const dialog = page.getByRole('dialog', { name: 'Новая сетевая группа' })
    await expect(dialog).toBeVisible()
    await dialog.getByLabel('Имя файла').fill('kb-group')
    await dialog.getByRole('button', { name: 'Создать', exact: true }).click()

    await expect(page.getByText('groups/kb-group.yaml')).toBeVisible()
    await page.getByLabel('Название').fill('Клавиатурная группа')
    await page.getByLabel('Хост, строка 1').fill('kb.example')
    await page.getByRole('button', { name: 'Добавить хост' }).click()
    await page.getByLabel('Хост, строка 2').fill('kb2.example')

    // «Сохранить» — последняя кнопка полосы действий, до неё можно дойти Tab
    const save = page
      .getByTestId('form-action-bar')
      .getByRole('button', { name: 'Сохранить', exact: true })
    for (let step = 0; step < 15; step += 1) {
      if (await save.evaluate((element) => element.matches(':focus'))) break
      await page.keyboard.press('Tab')
    }
    expect(await save.evaluate((element) => element.matches(':focus'))).toBe(
      true,
    )
    await page.keyboard.press('Enter')
    await expect(save).toBeDisabled()
    await page.getByRole('button', { name: 'Назад к списку групп' }).click()
    await expect(page.getByRole('cell', { name: /kb-group/ })).toBeVisible()
  })
})
