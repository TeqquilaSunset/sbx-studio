import { expect, test } from '@playwright/test'

// Сеть: правила песочницы, журнал отсечённых, фильтр шума и политика
// (T-2.6, FR-NET-04…07, FR-NET-10) на настоящем ядре в демо-режиме.
// Записи policy-log.json и policy-ls.json — источник данных.

import { lang, skipWithoutCore } from './helpers'

skipWithoutCore(test)

const strings =
  lang() === 'en'
    ? {
        pageTitle: 'Network',
        globalPolicy: 'Global policy:',
        policyDenyAll: 'deny by default',
        rulesTitle: 'Sandbox rules',
        sandboxLabel: 'Sandbox',
        resources: 'api.nuget.org:443',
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
        rulesTitle: 'Правила песочницы',
        sandboxLabel: 'Песочница',
        resources: 'api.nuget.org:443',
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

  // Правила песочницы: записи из policy-ls.json, неизменяемое правило кита
  const rulesSection = page.locator(
    'section[aria-labelledby="sandbox-rules-heading"]',
  )
  await expect(
    rulesSection.getByRole('heading', { name: strings.rulesTitle }),
  ).toBeVisible()
  await expect(rulesSection.getByText(strings.resources).first()).toBeVisible()
  await expect(rulesSection.getByText(strings.rulesDemoReadOnly)).toBeVisible()
  await expect(
    rulesSection.getByRole('button', { name: strings.addRule }),
  ).toBeDisabled()

  const sandboxSelect = rulesSection.getByLabel(strings.sandboxLabel, {
    exact: true,
  })
  await sandboxSelect.selectOption('sbx-kit-builder')
  await expect(rulesSection.getByText(strings.immutable)).toBeVisible()

  // Журнал отсечённых: записи из policy-log.json, шум скрыт по умолчанию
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
