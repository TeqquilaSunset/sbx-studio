// Сквозной сценарий встроенного терминала на режиме-заглушке (T-3.3.4,
// FR-SBX-08): карточка демо-песочницы dotnet10 → вкладка «Терминал» →
// «Открыть оболочку» → приглашение демо-оболочки → ввод `ls` и Enter →
// в терминале видны команда и ответ.

import { expect, test } from '@playwright/test'

test.use({ locale: 'ru-RU' })

test('терминал: открыть оболочку, ввести ls и увидеть ответ', async ({
  page,
}) => {
  await page.goto('/sandboxes/dotnet10')
  await expect(
    page.getByRole('heading', { name: 'Песочница: dotnet10', level: 1 }),
  ).toBeVisible()
  await page.getByRole('tab', { name: 'Терминал' }).click()

  await page.getByRole('button', { name: 'Открыть оболочку' }).click()
  const terminal = page.getByTestId('sandbox-terminal')
  await expect(terminal).toBeVisible({ timeout: 10_000 })
  await expect(terminal).toContainText('bash-5.2$', { timeout: 10_000 })

  await terminal.click()
  await page.keyboard.type('ls')
  await page.keyboard.press('Enter')

  await expect(terminal).toContainText('ls')
  await expect(terminal).toContainText('README.md')
})
