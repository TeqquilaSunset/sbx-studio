import { expect, test } from '@playwright/test'

// Вкладка «Терминал» карточки песочницы на настоящем ядре в демо-режиме
// (FR-SBX-08, T-3.3.5): команды для ручного открытия и пояснение демо-режима;
// встроенный терминал — сеанс открывается кнопкой, приглашение и ответ
// имитации приходят по WebSocket, ввод уходит с клавиатуры, сеанс завершается.

import { baseUrl, lang, skipWithoutCore } from './helpers'

skipWithoutCore(test)

const TEXT = {
  ru: {
    cardTitle: 'Песочница: dotnet10',
    tabTerminal: 'Терминал',
    demo: /Демо-режим: сеанс терминала имитируется/,
    agentButton: 'Открыть сеанс агента',
    shellButton: 'Открыть оболочку',
    runCommand: 'sbx run --name dotnet10',
    shellCommand: 'sbx exec -it dotnet10 bash',
    sessionShell: 'оболочка',
    running: 'работает',
    demoSession: /Демо-сеанс: команды help, ls, pwd, whoami, clear, exit/,
    endSession: 'Завершить сеанс',
    externalWindow: 'Внешнее окно',
  },
  en: {
    cardTitle: 'Sandbox: dotnet10',
    tabTerminal: 'Terminal',
    demo: /Demo mode: the terminal session is simulated/,
    agentButton: 'Open agent session',
    shellButton: 'Open shell',
    runCommand: 'sbx run --name dotnet10',
    shellCommand: 'sbx exec -it dotnet10 bash',
    sessionShell: 'shell',
    running: 'running',
    demoSession: /Demo session: commands help, ls, pwd, whoami, clear, exit/,
    endSession: 'End session',
    externalWindow: 'External window',
  },
} as const

function text() {
  return TEXT[lang()]
}

test('вкладка «Терминал»: демо-режим, команды и кнопки сеансов', async ({
  page,
}) => {
  const t = text()
  await page.goto('/sandboxes/dotnet10')
  await expect(
    page.getByRole('heading', { name: t.cardTitle, level: 1 }),
  ).toBeVisible()
  await page.getByRole('tab', { name: t.tabTerminal }).click()
  await expect(page.getByText(t.demo)).toBeVisible()
  // Кнопки сеансов активны и в демо: сеанс имитируется ядром
  await expect(page.getByRole('button', { name: t.agentButton })).toBeEnabled()
  await expect(page.getByRole('button', { name: t.shellButton })).toBeEnabled()
  await expect(page.getByText(t.runCommand)).toBeVisible()
  await expect(page.getByText(t.shellCommand)).toBeVisible()
  // Пока сеанс не открыт, строки сеанса и действия над ним нет
  await expect(page.getByTestId('sandbox-terminal-session')).toHaveCount(0)
  await expect(page.getByTestId('sandbox-terminal')).toHaveCount(0)

  // Прямой адрес вкладки открывает её сразу
  await page.goto('/sandboxes/dotnet10?tab=terminal')
  await expect(page.getByText(t.demo)).toBeVisible()
  await expect(page.getByText(t.runCommand)).toBeVisible()
})

test('встроенный терминал в демо: открыть оболочку, набрать команду, увидеть ответ, завершить', async ({
  page,
}) => {
  const t = text()
  await page.goto('/sandboxes/dotnet10?tab=terminal')
  await page.getByRole('button', { name: t.shellButton }).click()

  // Строка сеанса: вид, состояние, завершение; внешнего окна в демо нет
  const bar = page.getByTestId('sandbox-terminal-session')
  await expect(bar).toContainText(t.sessionShell)
  await expect(bar).toContainText(t.running)
  await expect(page.getByText(t.demoSession)).toBeVisible()
  await expect(bar.getByRole('button', { name: t.externalWindow })).toHaveCount(
    0,
  )

  // Приглашение имитации пришло по WebSocket и нарисовано терминалом
  const terminal = page.getByTestId('sandbox-terminal')
  await expect(terminal).toBeVisible()
  await expect(terminal).toContainText('bash-5.2$')

  // Ввод с клавиатуры уходит в сеанс: эхо команды и ответ имитации
  await terminal.click()
  await page.keyboard.type('ls')
  await page.keyboard.press('Enter')
  await expect(terminal).toContainText('bash-5.2$ ls')
  await expect(terminal).toContainText('README.md')
  await page.keyboard.type('pwd')
  await page.keyboard.press('Enter')
  await expect(terminal).toContainText('bash-5.2$ pwd')
  await expect(terminal).toContainText('/workspace')

  // Завершение сеанса: строка сеанса исчезает, в ядре сеансов песочницы нет
  await bar.getByRole('button', { name: t.endSession }).click()
  await expect(bar).toHaveCount(0)
  await expect(terminal).toHaveCount(0)
  const listing = await page.request.get(
    `${baseUrl()}/api/v1/sandboxes/dotnet10/pty`,
  )
  expect(listing.status()).toBe(200)
  expect(await listing.json()).toEqual([])
})
