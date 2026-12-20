// Сквозные сценарии режима глобальной политики (T-3.2.4, FR-NET-10) на
// режиме-заглушке: режим виден у бейджа; в демо действия смены режима и
// применения правил скрыты с пояснением; ограниченный режим — баннер вместо
// разделов сети (проверка «что если», правила, профили не показываются).

import { expect, test } from '@playwright/test'

// NFR-L10N-01: язык интерфейса по умолчанию — язык ОС; в этих сценариях
// локаль браузера зафиксирована как русская, тексты проверяются на русском.
test.use({ locale: 'ru-RU' })

test.describe('Режим глобальной политики в демо-режиме', () => {
  test('режим показан, действия смены и применения скрыты с пояснением', async ({
    page,
  }) => {
    await page.goto('/network')
    await expect(page.getByRole('heading', { name: 'Сеть' })).toBeVisible()

    // Подпись у бейджа и сам бейдж режима (заглушка: запрет по умолчанию)
    await expect(page.getByText('Глобальная политика:')).toBeVisible()
    await expect(page.getByText('запрет по умолчанию')).toBeVisible()

    // Демо-режим: действия меняют настоящий sbx — их нет, есть пояснение
    await expect(
      page.getByText(
        'Демо-режим: режим глобальной политики не меняется — действие меняет настоящий sbx.',
      ),
    ).toBeVisible()
    await expect(
      page.getByRole('button', { name: 'Сменить режим…' }),
    ).toHaveCount(0)
    await expect(
      page.getByRole('button', { name: 'Применить правила сейчас' }),
    ).toHaveCount(0)
  })
})

test.describe('Ограниченный режим без sbx', () => {
  test('разделы сети скрыты — баннер объясняет, что нужно sbx', async ({
    page,
  }) => {
    await page.addInitScript(() => {
      ;(
        window as unknown as { sbxMockEnvironment?: string }
      ).sbxMockEnvironment = 'no_sbx'
    })
    await page.goto('/network')

    await expect(
      page.getByText('sbx не найден на этой машине').first(),
    ).toBeVisible()
    // Разделы, которым нужен sbx, не показываются — в том числе «что если»,
    // профили и действия режима
    await expect(
      page.getByRole('heading', { name: 'Проверка доступа («что если»)' }),
    ).toHaveCount(0)
    await expect(
      page.getByRole('heading', { name: 'Профили управления' }),
    ).toHaveCount(0)
    await expect(
      page.getByRole('button', { name: 'Сменить режим…' }),
    ).toHaveCount(0)
  })
})
