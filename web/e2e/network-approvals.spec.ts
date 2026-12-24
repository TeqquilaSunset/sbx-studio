// Сквозные сценарии входящих разрешений (T-3.2.1, FR-NET-08) на
// режиме-заглушке. Сценарий approvals через тестовый хук
// window.sbxMockEnvironment: список стартует пустым, тестовый хук
// window.sbxMock.pushApproval приносит запрос событием approval.updated —
// как это делает ядро с опросом `policy approval ls`; затем индикатор →
// карточка → ответ «Разрешить». Демо-сценарий по умолчанию показывает два
// демо-запроса без ответа.

import { expect, test, type Page } from '@playwright/test'

// NFR-L10N-01: язык интерфейса по умолчанию — язык ОС; в этих сценариях
// локаль браузера зафиксирована как русская, тексты проверяются на русском.
test.use({ locale: 'ru-RU' })

type MockHook = {
  pushApproval?: (approvalId: string) => Promise<void>
}

async function openApprovalsScenario(page: Page, path: string): Promise<void> {
  await page.addInitScript(() => {
    ;(window as unknown as { sbxMockEnvironment?: string }).sbxMockEnvironment =
      'approvals'
  })
  await page.goto(path)
}

async function pushApproval(page: Page, approvalId: string): Promise<void> {
  await page.evaluate((id) => {
    const hook = (window as unknown as { sbxMock?: MockHook }).sbxMock
    if (!hook?.pushApproval) {
      throw new Error('mock: pushApproval hook is unavailable')
    }
    return hook.pushApproval(id)
  }, approvalId)
}

test.describe('Входящие разрешения (T-3.2.1, FR-NET-08)', () => {
  test('событие приносит запрос: индикатор → карточка → ответ «Разрешить»', async ({
    page,
  }) => {
    await openApprovalsScenario(page, '/network?tab=access')

    // Старт: список пуст, индикатора нет
    await expect(
      page.getByRole('heading', { name: 'Входящие разрешения' }),
    ).toBeVisible()
    await expect(page.getByText('Ожидающих запросов нет')).toBeVisible()
    await expect(page.getByTestId('approvals-indicator')).toHaveCount(0)

    // Запрос приходит событием approval.updated: индикатор со счётчиком
    await pushApproval(page, 'network:demo-1')
    const indicator = page.getByTestId('approvals-indicator')
    await expect(indicator).toBeVisible()
    await expect(indicator).toHaveAccessibleName(
      'Ожидает разрешения: 1 — открыть раздел сети',
    )

    // Список на /network: строка с песочницей и адресом
    const row = page.getByRole('row', { name: /demo-tls/ })
    await expect(row).toBeVisible()
    await expect(row).toContainText('api.example.com:443')

    // Карточка запроса: подробности и варианты ответа
    await row.getByRole('button', { name: 'Открыть' }).click()
    const dialog = page.getByRole('dialog', { name: 'Запрос доступа' })
    await expect(dialog).toBeVisible()
    await expect(
      dialog.getByText('Песочница demo-tls просит доступ'),
    ).toBeVisible()

    // Ответ «Разрешить» идёт операцией policy.approval (шаги «Ответ демону»
    // → «Проверка списка запросов» в панели шагов — модульные тесты); в
    // сквозном сценарии операция проходит быстро: карточка закрывается,
    // запрос исчезает из списка, индикатор гаснет
    await dialog.getByRole('button', { name: 'Разрешить' }).click()
    await expect(dialog).toHaveCount(0, { timeout: 10_000 })
    await expect(
      page.getByText('Ответ отправлен, запрос снят с ожидания.'),
    ).toBeVisible()
    await expect(page.getByRole('row', { name: /demo-tls/ })).toHaveCount(0)
    await expect(page.getByTestId('approvals-indicator')).toHaveCount(0)
    await expect(page.getByText('Ожидающих запросов нет')).toBeVisible()
  })

  test('индикатор со счётчиком открывается с любого экрана и ведёт на /network', async ({
    page,
  }) => {
    await openApprovalsScenario(page, '/images')

    // Список в сценарии стартует пустым: запрос приходит событием
    await pushApproval(page, 'network:demo-1')
    const indicator = page.getByTestId('approvals-indicator')
    await expect(indicator).toBeVisible()
    await indicator.click()
    await expect(page).toHaveURL(/\/network$/)
    await page.getByRole('tab', { name: 'Доступ' }).click()
    await expect(
      page.getByRole('heading', { name: 'Входящие разрешения' }),
    ).toBeVisible()
  })

  test('демо-режим: два демо-запроса читаются, ответ недоступен', async ({
    page,
  }) => {
    // По умолчанию режим-заглушка работает как демо-ядро: два запроса
    await page.goto('/')

    const indicator = page.getByTestId('approvals-indicator')
    await expect(indicator).toBeVisible()
    await expect(indicator).toHaveAccessibleName(
      'Ожидает разрешения: 2 — открыть раздел сети',
    )
    await indicator.click()
    await expect(page).toHaveURL(/\/network$/)
    await page.getByRole('tab', { name: 'Доступ' }).click()
    await expect(
      page.getByRole('heading', { name: 'Входящие разрешения' }),
    ).toBeVisible()

    await expect(
      page.getByText(
        'Демо-режим: ответ недоступен — список запросов можно просмотреть.',
      ),
    ).toBeVisible()
    // Адрес в ячейке таблицы разрешений (подсказка формы правил тоже
    // упоминает пример домена — сравнение по роли ячейки)
    await expect(
      page.getByRole('cell', { name: 'api.example.com:443' }),
    ).toBeVisible()
    await expect(
      page.getByRole('cell', { name: 'GET blocked.example.com:443/v1/data' }),
    ).toBeVisible()

    // Карточка открывается, кнопок ответа нет — только закрытие
    const row = page.getByRole('row', { name: /demo-tls/ })
    await row.getByRole('button', { name: 'Открыть' }).click()
    const dialog = page.getByRole('dialog', { name: 'Запрос доступа' })
    await expect(dialog).toBeVisible()
    await expect(
      dialog.getByText(
        'Демо-режим: ответ недоступен — список запросов можно просмотреть.',
      ),
    ).toBeVisible()
    await expect(dialog.getByRole('button', { name: 'Разрешить' })).toHaveCount(
      0,
    )
    await expect(dialog.getByRole('button', { name: 'Отклонить' })).toHaveCount(
      0,
    )
  })
})
