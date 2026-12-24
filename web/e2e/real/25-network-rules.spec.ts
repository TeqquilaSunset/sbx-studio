import { expect, test } from '@playwright/test'

// Сеть: правила песочницы, журнал отсечённых, фильтр шума и политика
// (T-2.6, FR-NET-04…07, FR-NET-10) на настоящем ядре в демо-режиме.
// Записи policy-log.json и policy-ls.json — источник данных. Правила с
// 21.12.2026 (T-3.11.9) открываются в карточке песочницы (вкладка «Сеть»,
// T-3.12.29 убрал переход со «Сети»): inspect сборщика китов — синтетическая
// запись inspect-sbx-kit-builder.json; журнал — на вкладке «Журнал» (?tab=log).

import { lang, skipWithoutCore } from './helpers'

skipWithoutCore(test)

const strings =
  lang() === 'en'
    ? {
        pageTitle: 'Network',
        globalPolicy: 'Global policy:',
        policyDenyAll: 'deny by default',
        builderCard: 'Sandbox: sbx-kit-builder',
        builderTable: 'Network rules of sandbox sbx-kit-builder',
        anyResource: /\*\*/,
        immutable: /rule is immutable/i,
        addRule: 'Add rule',
        rulesDemoReadOnly:
          'Demo mode: rules are read-only — adding and removing is unavailable, recorded rules are shown.',
        logTitle: 'Blocked log',
        filterLabel: 'Text filter',
        blockedHost: 'example.com:443',
        defaultDenyHost: 'default-deny.sbxstudio.invalid:443',
        noiseHost: '0.0.0.0:4096',
        showHidden: /Show hidden \(7847\)/,
        allowAction: 'Allow…',
        logDemoReadOnly:
          'Demo mode: rules are read-only — Allow is unavailable.',
      }
    : {
        pageTitle: 'Сеть',
        globalPolicy: 'Глобальная политика:',
        policyDenyAll: 'запрет по умолчанию',
        builderCard: 'Песочница: sbx-kit-builder',
        builderTable: 'Правила сети песочницы sbx-kit-builder',
        anyResource: /\*\*/,
        immutable: /Правило неизменяемо/,
        addRule: 'Добавить правило',
        rulesDemoReadOnly:
          'Демо-режим: правила не меняются — добавление и удаление недоступно, показаны записанные правила.',
        logTitle: 'Журнал отсечённых',
        filterLabel: 'Фильтр по тексту',
        blockedHost: 'example.com:443',
        defaultDenyHost: 'default-deny.sbxstudio.invalid:443',
        noiseHost: '0.0.0.0:4096',
        showHidden: /Показать скрытые \(7847\)/,
        allowAction: 'Разрешить…',
        logDemoReadOnly:
          'Демо-режим: правила не меняются — действие «Разрешить» недоступно.',
      }

test('сеть: политика, правила песочницы, журнал отсечённых и шум', async ({
  page,
}) => {
  await page.goto('/network')
  await expect(
    page.getByRole('heading', { name: strings.pageTitle, exact: true }),
  ).toBeVisible()
  await expect(page.getByText(strings.globalPolicy)).toBeVisible()
  await expect(page.getByText(strings.policyDenyAll)).toBeVisible()

  // Правила песочницы с 21.12.2026 (T-3.11.9) — в карточке песочницы на
  // вкладке «Сеть»; перехода со «Сети» с 22.12.2026 (T-3.12.29) нет
  await page.goto('/sandboxes/sbx-kit-builder?tab=network')
  await expect(
    page.getByRole('heading', { name: strings.builderCard }),
  ).toBeVisible()

  // Записи из policy-ls.json: неизменяемое сетевое правило «**» сборщика китов
  const rulesTable = page.getByRole('table', { name: strings.builderTable })
  await expect(rulesTable.getByText(strings.anyResource)).toBeVisible()
  await expect(rulesTable.getByText(strings.immutable)).toBeVisible()
  await expect(page.getByText(strings.rulesDemoReadOnly)).toBeVisible()
  await expect(
    page.getByRole('button', { name: strings.addRule }),
  ).toBeDisabled()

  // Журнал отсечённых — вкладка «Журнал» экрана «Сеть»: записи из
  // policy-log.json, шум скрыт
  await page.goto('/network?tab=log')
  const logSection = page.locator(
    'section[aria-labelledby="blocked-log-heading"]',
  )
  await expect(
    logSection.getByRole('heading', { name: strings.logTitle }),
  ).toBeVisible()
  const blockedTable = logSection.getByRole('table', {
    name: strings.logTitle,
  })
  await expect(
    blockedTable.getByRole('row', { name: new RegExp(strings.blockedHost) }),
  ).toBeVisible()
  await expect(
    blockedTable.getByRole('row', {
      name: new RegExp(strings.defaultDenyHost.replaceAll('.', '\\.')),
    }),
  ).toBeVisible()
  await expect(blockedTable.getByText(strings.noiseHost)).toHaveCount(0)
  await expect(logSection.getByText(strings.logDemoReadOnly)).toBeVisible()
  await expect(
    blockedTable.getByRole('button', { name: strings.allowAction }).first(),
  ).toBeDisabled()

  // Переключатель скрытых показывает шум и его количество
  const toggle = logSection.getByRole('switch', { name: strings.showHidden })
  await expect(toggle).toHaveAttribute('aria-checked', 'false')
  await toggle.click()
  await expect(toggle).toHaveAttribute('aria-checked', 'true')
  await expect(
    blockedTable.getByRole('row', {
      name: new RegExp(strings.noiseHost.replaceAll('.', '\\.')),
    }),
  ).toBeVisible()

  // Фильтр по тексту сужает таблицу
  const filter = logSection.getByLabel(strings.filterLabel)
  await filter.fill('example.com')
  await expect(
    blockedTable.getByRole('row', { name: /example\.com:443/ }),
  ).toBeVisible()
  await expect(
    blockedTable.getByRole('row', {
      name: new RegExp(strings.defaultDenyHost.replaceAll('.', '\\.')),
    }),
  ).toHaveCount(0)
  await filter.fill('default-deny')
  await expect(
    blockedTable.getByRole('row', {
      name: new RegExp(strings.defaultDenyHost.replaceAll('.', '\\.')),
    }),
  ).toBeVisible()
  await expect(
    blockedTable.getByRole('row', { name: /example\.com:443/ }),
  ).toHaveCount(0)
})
