import { expect, test } from '@playwright/test'

// Палитра команд: действия ключевых сценариев F-01…F-05 находятся по
// названию и по Enter открывают нужный экран (NFR-A11Y-01). Ввод и выбор —
// только с клавиатуры, через KeyboardActor.

import { t, skipWithoutCore } from './helpers'
import { KeyboardActor } from './keyboard'

skipWithoutCore(test)

const ACTIONS = [
  {
    key: 'cmdLaunchProfile',
    path: /\/runs$/,
    heading: 'navRuns',
  },
  {
    key: 'cmdAllowHost',
    path: /\/network\?tab=access$/,
    heading: 'navNetwork',
  },
  {
    key: 'cmdCreateImage',
    path: /\/images\/new$/,
    heading: 'wizardTitle',
  },
  {
    key: 'cmdBuildImage',
    path: /\/images$/,
    heading: 'navImages',
  },
  {
    key: 'cmdAddKey',
    path: /\/environment\/keys$/,
    heading: 'keysTitle',
  },
  {
    key: 'cmdDeleteSandbox',
    path: /\/sandboxes$/,
    heading: 'navSandboxes',
  },
] as const

for (const action of ACTIONS) {
  test(`палитра: «${action.key}» открывает нужный экран`, async ({ page }) => {
    const label = t(action.key)
    await page.goto('/')
    await expect(
      page.getByRole('heading', { name: t('overview'), level: 1 }),
    ).toBeVisible()

    const actor = new KeyboardActor(page)
    await actor.palette(label, label)

    await expect(page).toHaveURL(action.path)
    await expect(
      page.getByRole('heading', { name: t(action.heading), level: 1 }),
    ).toBeVisible()
  })
}

test('палитра: Escape закрывает её и возвращает фокус открывшему', async ({
  page,
}) => {
  await page.goto('/')
  await expect(
    page.getByRole('heading', { name: t('overview'), level: 1 }),
  ).toBeVisible()
  const actor = new KeyboardActor(page)

  const toggle = page.getByTestId('palette-toggle')
  await actor.activate(toggle)
  const dialog = page.getByRole('dialog', { name: t('paletteOpen') })
  await expect(dialog).toBeVisible()
  const input = dialog.getByRole('combobox')
  await expect(input).toBeFocused()
  await actor.expectVisibleFocus(input)

  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  await expect(toggle).toBeFocused()
})
