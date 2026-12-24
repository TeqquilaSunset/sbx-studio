// Сеть пакета 3.2 на настоящем ядре в демо-режиме (FR-NET-09, FR-NET-04,
// FR-NET-08, FR-NET-11, FR-NET-10): проверка «что если» и входящие
// разрешения — на вкладке «Доступ» (?tab=access); ответ в демо недоступен,
// индикатор показывает счётчик; профили управления — на вкладке «Группы»
// (?tab=groups), без удалённого управления пусты; смена режима в демо
// недоступна.

import { expect, test } from '@playwright/test'

import { lang, skipWithoutCore } from './helpers'

// Режим-заглушка собирает весь каталог e2e: без ядра сценарий пропускается
skipWithoutCore(test)

const STRINGS = {
  ru: {
    checkTitle: 'Проверка доступа («что если»)',
    target: 'Адрес',
    sandbox: /Песочница/,
    submit: 'Проверить',
    deniedImplicit: 'запрещено по умолчанию',
    allowed: 'разрешено',
    ruleLink: 'Открыть карточку правила',
    editableYes: 'изменяемое',
    approvalsTitle: 'Входящие разрешения',
    approvalsTable: 'Ожидающие запросы доступа',
    approvalsOpen: 'Открыть',
    approvalsCard: 'Запрос доступа',
    approvalsDemo: /Демо-режим: ответ недоступен/,
    profilesEmpty: 'Удалённое управление не настроено',
    modeDemo: /Демо-режим: режим глобальной политики не меняется/,
  },
  en: {
    checkTitle: 'Access check (“what if”)',
    target: 'Address',
    sandbox: /Sandbox/,
    submit: 'Check',
    deniedImplicit: 'denied by default',
    allowed: 'allowed',
    ruleLink: 'Open the rule details',
    editableYes: 'editable',
    approvalsTitle: 'Incoming approvals',
    approvalsTable: 'Access requests waiting for a reply',
    approvalsOpen: 'Open',
    approvalsCard: 'Access request',
    approvalsDemo: /Demo mode: responding is unavailable/,
    profilesEmpty: 'Remote management is not configured',
    modeDemo: /Demo mode: the global policy mode cannot be changed/,
  },
} as const

test('сеть в демо: проверка «что если» по записям CLI и карточка правила', async ({
  page,
}) => {
  const t = STRINGS[lang()]
  await page.goto('/network?tab=access')
  const widget = page.getByRole('group', { name: t.checkTitle })
  await expect(widget).toBeVisible()
  const result = page.getByTestId('what-if-result')

  // Отказ по умолчанию: нет разрешающего правила (запись policy-check-network-global)
  await widget.getByLabel(t.target).fill('api.openai.com')
  await widget.getByRole('button', { name: t.submit }).click()
  await expect(result).toContainText(t.deniedImplicit)
  await expect(result).toContainText('api.openai.com:443')
  await expect(result.getByRole('button', { name: t.ruleLink })).toHaveCount(0)

  // В контексте песочницы dotnet10 цель из её правил разрешена: сработавшее
  // правило — ссылкой на карточку (запись policy-check-network-allowed)
  await widget.getByLabel(t.sandbox).selectOption('dotnet10')
  await widget.getByLabel(t.target).fill('api.nuget.org')
  await widget.getByRole('button', { name: t.submit }).click()
  await expect(result).toContainText(t.allowed)
  await result.getByRole('button', { name: t.ruleLink }).click()
  const card = page.getByTestId('rule-details')
  await expect(card).toContainText('api.nuget.org:443')
  await expect(card).toContainText('dotnet10')
  await expect(card).toContainText(t.editableYes)
})

test('сеть в демо: входящие разрешения, профили управления и блок режима', async ({
  page,
}) => {
  const t = STRINGS[lang()]
  await page.goto('/network?tab=access')

  // Демо-данные ядра: два ожидающих запроса, в индикаторе верхней строки — счётчик
  await expect(page.getByTestId('approvals-indicator')).toContainText('2')
  await expect(
    page.getByRole('heading', { name: t.approvalsTitle }),
  ).toBeVisible()
  const table = page.getByRole('table', { name: t.approvalsTable })
  await expect(table.locator('tbody tr')).toHaveCount(2)
  await expect(table).toContainText('demo-tls')
  await expect(table).toContainText('api.example.com:443')

  // Карточка запроса: в демо ответ недоступен — кнопок вариантов нет
  await table.getByRole('button', { name: t.approvalsOpen }).first().click()
  const dialog = page.getByRole('dialog', { name: t.approvalsCard })
  await expect(dialog).toContainText('demo-tls')
  await expect(dialog.getByText(t.approvalsDemo)).toBeVisible()
  await expect(
    dialog.getByRole('button', { name: /Разрешить|Allow/ }),
  ).toHaveCount(0)

  // Профили управления — на вкладке «Группы»: без удалённого управления
  // пусты; режим в демо не меняется (виден в шапке на любой вкладке)
  await expect(page.getByText(t.modeDemo)).toBeVisible()
  await page.goto('/network?tab=groups')
  await expect(page.getByText(t.profilesEmpty)).toBeVisible()
  await expect(page.getByText(t.modeDemo)).toBeVisible()
})
