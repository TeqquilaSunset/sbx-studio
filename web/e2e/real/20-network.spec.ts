import { expect, test } from '@playwright/test'

// Сетевые группы на настоящем ядре (9.3.1, п. 2): создание с ошибочной
// записью — ошибка у поля (в редакторе группы 0.1 исходной панели нет,
// связка «поле + исходник» покрывается на редакторе образа), исправление
// и сохранение; удаление неиспользуемой группы. Файл группы после
// сохранения правится внешним редактором в 60-external-edit.spec.ts.

import { markNoReload, noReloadKept, t, skipWithoutCore } from './helpers'

// Режим-заглушка собирает весь каталог e2e: без ядра сценарий пропускается
skipWithoutCore(test)

async function createGroup(
  page: import('@playwright/test').Page,
  id: string,
  title: string,
): Promise<void> {
  await page.goto('/network')
  await expect(page.getByRole('heading', { name: t('network') })).toBeVisible()
  await page.getByRole('button', { name: t('createGroup') }).click()
  const dialog = page.getByRole('dialog', { name: t('newGroup') })
  await expect(dialog).toBeVisible()
  await dialog.getByLabel(t('fileName')).fill(id)
  await dialog.getByRole('button', { name: t('create'), exact: true }).click()
  await expect(page.getByText(`groups/${id}.yaml`)).toBeVisible()
  await page.getByLabel(t('titleField')).fill(title)
}

test('создание группы с ошибкой у поля, исправление, сохранение', async ({
  page,
}) => {
  await createGroup(page, 'e2e-net-real', 'Сквозная группа (e2e)')
  await markNoReload(page)

  // Ошибка хоста со схемой видна у поля, сохранение заблокировано
  const host = page.getByLabel(t('hostLine'))
  await host.fill('https://bad.example')
  await expect(page.getByText(t('hostSchemeError'))).toBeVisible()
  await expect(
    page.getByRole('button', { name: t('save'), exact: true }),
  ).toBeDisabled()

  // Исправление: сохранение разблокируется и сохраняет
  await host.fill('e2e-real.example')
  await expect(page.getByText(t('hostSchemeError'))).toHaveCount(0)
  await page.getByRole('button', { name: t('save'), exact: true }).click()

  // Группа в списке
  await page.getByRole('button', { name: t('backToList') }).click()
  await expect(page.getByRole('cell', { name: /e2e-net-real/ })).toBeVisible()
  await expect(await noReloadKept(page)).toBe(true)
})

test('неиспользуемая группа удаляется', async ({ page }) => {
  // Своё состояние: группа создаётся и сохраняется; «Удалить» активно
  // только у группы, открытой из списка (не у новой)
  await createGroup(page, 'e2e-del-real', 'Группа для удаления')
  const host = page.getByLabel(t('hostLine'))
  await host.fill('del-real.example')
  await page.getByRole('button', { name: t('save'), exact: true }).click()
  await page.getByRole('button', { name: t('backToList') }).click()
  await page
    .getByRole('row', { name: /e2e-del-real/ })
    .getByRole('button', { name: t('open') })
    .click()
  await expect(page.getByText('groups/e2e-del-real.yaml')).toBeVisible()

  await page.getByRole('button', { name: t('delete'), exact: true }).click()
  const dialog = page.getByRole('dialog', { name: t('deleteDialogTitle') })
  await expect(dialog).toBeVisible()
  await dialog.getByLabel(t('deleteConfirmLabel')).fill('e2e-del-real')
  await dialog.getByRole('button', { name: t('delete'), exact: true }).click()

  // Группы больше нет в списке
  await expect(page.getByRole('cell', { name: /e2e-del-real/ })).toHaveCount(0)
})
