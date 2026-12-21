// Сквозные сценарии проверки сети (T-3.2.2, T-3.2.3, T-3.2.5) на
// режиме-заглушке: проверка «что если» — разрешение по правилу демо-песочницы
// и отказ по умолчанию со ссылкой на карточку правила; карточка подробностей
// правила из таблицы; профили управления без удалённого управления.

import { expect, test } from '@playwright/test'

// NFR-L10N-01: язык интерфейса по умолчанию — язык ОС; в этих сценариях
// локаль браузера зафиксирована как русская, тексты проверяются на русском.
test.use({ locale: 'ru-RU' })

test.describe('Проверка «что если»', () => {
  test('цель из правил песочницы разрешена, карточка правила открывается по ссылке', async ({
    page,
  }) => {
    await page.goto('/network')
    await expect(
      page.getByRole('heading', { name: 'Проверка доступа («что если»)' }),
    ).toBeVisible()

    await page.getByLabel('Адрес').fill('api.nuget.org')
    await page.getByLabel('Песочница (необязательно)').selectOption('dotnet10')
    await page.getByRole('button', { name: 'Проверить' }).click()

    const result = page.getByTestId('what-if-result')
    await expect(result.getByText('разрешено')).toBeVisible()
    await expect(
      result.getByText('540d9247-af5f-4ad3-8707-b8433336fed4'),
    ).toBeVisible()
    await expect(result.getByText('песочница dotnet10')).toBeVisible()

    await result
      .getByRole('button', { name: 'Открыть карточку правила' })
      .click()
    // Заголовок «Правило <id>» — имя диалога карточки; состав — в теле
    const card = page.getByRole('dialog', {
      name: 'Правило 540d9247-af5f-4ad3-8707-b8433336fed4',
    })
    await expect(card).toBeVisible()
    const body = card.getByTestId('rule-details')
    await expect(body.getByText('изменяемое — можно удалить')).toBeVisible()
    await expect(body.getByText('sandbox:dotnet10')).toBeVisible()
    // Демо-режим: правила не меняются — действия удаления нет
    await expect(card.getByRole('button', { name: 'Удалить' })).toHaveCount(0)
  })

  test('прочая цель запрещена по умолчанию с причиной без ссылки на правило', async ({
    page,
  }) => {
    await page.goto('/network')

    await page.getByLabel('Адрес').fill('blocked.example.com:443')
    await page.getByRole('button', { name: 'Проверить' }).click()

    const result = page.getByTestId('what-if-result')
    await expect(
      result.getByText('запрещено по умолчанию — нет разрешающего правила'),
    ).toBeVisible()
    await expect(
      result.getByText('No matching allow rule (default deny)'),
    ).toBeVisible()
    await expect(
      result.getByRole('button', { name: 'Открыть карточку правила' }),
    ).toHaveCount(0)
  })
})

test.describe('Карточка правила из таблицы', () => {
  test('переход со «Сети» в карточку и неизменяемое правило кита: пояснение без действия удаления', async ({
    page,
  }) => {
    await page.goto('/network')
    await expect(
      page.getByRole('heading', { name: 'Правила песочницы' }),
    ).toBeVisible()

    // Правила с 21.12.2026 живут в карточке песочницы (T-3.11.9): строка
    // перехода открывает карточку сразу на вкладке «Сеть»
    const rulesRegion = page.getByRole('region', { name: 'Правила песочницы' })
    const open = rulesRegion.getByRole('button', { name: 'Открыть правила' })
    await expect(open).toBeDisabled()
    await rulesRegion.getByLabel('Песочница').selectOption('sbx-kit-builder')
    await open.click()
    await expect(page).toHaveURL(/\/sandboxes\/sbx-kit-builder\?tab=network$/)
    await expect(
      page.getByRole('heading', { name: 'Песочница: sbx-kit-builder' }),
    ).toBeVisible()
    const table = page.getByRole('table', {
      name: 'Правила сети песочницы sbx-kit-builder',
    })
    await expect(table).toBeVisible()

    const row = table.getByRole('row', { name: /\*\*/ })
    await row.getByRole('button', { name: 'Подробности правила **' }).click()

    const card = page.getByRole('dialog', { name: /Правило kit:/ })
    await expect(card).toBeVisible()
    const body = card.getByTestId('rule-details')
    // «кит» — источник; точное совпадение, чтобы не задеть пояснение про кит
    await expect(body.getByText('кит', { exact: true })).toBeVisible()
    await expect(body.getByText('неизменяемое — удалить нельзя')).toBeVisible()
    await expect(
      body.getByText(
        'Правило пришло с китом или задано политикой по умолчанию: удалить его из приложения нельзя.',
      ),
    ).toBeVisible()
    await expect(card.getByRole('button', { name: 'Удалить' })).toHaveCount(0)
  })
})

test.describe('Профили управления', () => {
  test('без удалённого управления — пустое состояние', async ({ page }) => {
    await page.goto('/network')
    await expect(
      page.getByRole('heading', { name: 'Профили управления' }),
    ).toBeVisible()
    await expect(
      page.getByText('Удалённое управление не настроено'),
    ).toBeVisible()
    await expect(
      page.getByText(
        'Когда sbx подключится к профилям управления, они появятся здесь — с пометкой источника.',
      ),
    ).toBeVisible()
  })
})
