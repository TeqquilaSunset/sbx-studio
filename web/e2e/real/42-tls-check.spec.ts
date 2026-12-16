// Проверка TLS провайдера на настоящем ядре в демо-режиме (SC-26,
// FR-CRT-08/11): панель на вкладке «Сертификаты» открывается, проверка
// провайдера без TLS проходит до вердикта not_https.

import { expect, test } from '@playwright/test'

import { lang, skipWithoutCore } from './helpers'

skipWithoutCore(test)

const TEXT = {
  ru: {
    cardTitle: 'Песочница: demo-tls',
    certTab: 'Сертификаты',
    panelTitle: /Проверка TLS.*песочница demo-tls/,
    providerLabel: 'Провайдер',
    start: 'Запустить',
    notHttps: /Адрес провайдера без TLS \(не https\)/,
    verdictTitle: 'Итог проверки',
  },
  en: {
    cardTitle: 'Sandbox: demo-tls',
    certTab: 'Certificates',
    panelTitle: /TLS check.*sandbox demo-tls/,
    providerLabel: 'Provider',
    start: 'Run',
    notHttps: /The provider endpoint has no TLS \(not https\)/,
    verdictTitle: 'Check result',
  },
} as const

function text() {
  return TEXT[lang()]
}

test('проверка TLS: панель открывается и доходит до вердикта not_https', async ({
  page,
}) => {
  const t = text()
  await page.goto('/sandboxes/demo-tls')
  await expect(
    page.getByRole('heading', { name: t.cardTitle, level: 1 }),
  ).toBeVisible()
  await page.getByRole('tab', { name: t.certTab }).click()
  const panel = page.getByTestId('tls-check-panel')
  await expect(panel).toBeVisible()
  await expect(panel.getByRole('heading', { name: t.panelTitle })).toBeVisible()

  const select = panel.getByLabel(t.providerLabel)
  await select.selectOption('demo-local')
  await panel.getByRole('button', { name: t.start }).click()

  const verdict = panel.getByRole('region', { name: t.verdictTitle })
  await expect(verdict).toBeVisible({ timeout: 10_000 })
  await expect(verdict.getByText(t.notHttps)).toBeVisible()
})
