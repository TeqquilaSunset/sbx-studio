// Группы бокового меню по умолчанию свёрнуты (T-3.12.23), а группа открытого
// раздела разворачивается сама. Открываем группу, только если она свёрнута:
// безусловный клик по уже открытой группе свернул бы её.
import { expect, type Page } from '@playwright/test'

export async function openNavGroup(
  page: Page,
  name: string | RegExp,
): Promise<void> {
  const button = page.getByRole('button', { name, exact: true })
  await expect(button).toBeVisible()
  if ((await button.getAttribute('aria-expanded')) !== 'true') {
    await button.click()
  }
  await expect(button).toHaveAttribute('aria-expanded', 'true')
}
