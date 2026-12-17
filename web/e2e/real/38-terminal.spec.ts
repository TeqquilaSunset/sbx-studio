import { expect, test } from '@playwright/test'

// Вкладка «Терминал» карточки песочницы на настоящем ядре в демо-режиме
// (FR-SBX-08, FR-CLI-05): пояснение демо-режима, команды для ручного
// открытия и отсутствие кнопок открытия окна терминала.

import { lang, skipWithoutCore } from './helpers'

skipWithoutCore(test)

const TEXT = {
  ru: {
    cardTitle: 'Песочница: dotnet10',
    tabTerminal: 'Терминал',
    demo: /Демо-режим: окно терминала не открывается/,
    agentButton: 'Открыть сеанс агента',
    shellButton: 'Открыть оболочку',
    runCommand: 'sbx run --name dotnet10',
    shellCommand: 'sbx exec -it dotnet10 bash',
  },
  en: {
    cardTitle: 'Sandbox: dotnet10',
    tabTerminal: 'Terminal',
    demo: /Demo mode: the terminal window does not open/,
    agentButton: 'Open agent session',
    shellButton: 'Open shell',
    runCommand: 'sbx run --name dotnet10',
    shellCommand: 'sbx exec -it dotnet10 bash',
  },
} as const

function text() {
  return TEXT[lang()]
}

test('вкладка «Терминал»: демо-режим, команды и отсутствие кнопок', async ({
  page,
}) => {
  const t = text()
  await page.goto('/sandboxes/dotnet10')
  await expect(
    page.getByRole('heading', { name: t.cardTitle, level: 1 }),
  ).toBeVisible()
  await page.getByRole('tab', { name: t.tabTerminal }).click()
  await expect(page.getByText(t.demo)).toBeVisible()
  await expect(page.getByRole('button', { name: t.agentButton })).toHaveCount(0)
  await expect(page.getByRole('button', { name: t.shellButton })).toHaveCount(0)
  await expect(page.getByText(t.runCommand)).toBeVisible()
  await expect(page.getByText(t.shellCommand)).toBeVisible()

  // Прямой адрес вкладки открывает её сразу
  await page.goto('/sandboxes/dotnet10?tab=terminal')
  await expect(page.getByText(t.demo)).toBeVisible()
  await expect(page.getByRole('button', { name: t.agentButton })).toHaveCount(0)
  await expect(page.getByText(t.runCommand)).toBeVisible()
  await expect(page.getByText(t.shellCommand)).toBeVisible()
})
