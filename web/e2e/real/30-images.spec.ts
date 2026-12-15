import { expect, test } from '@playwright/test'

// Образы на настоящем ядре (9.3.1, п. 3–4): открыть, изменить, сохранить;
// «Проверить» — у сломанного образа ошибки; «Предпросмотр рендера» дважды —
// второй раз «изменений нет» (детерминированный рендер, 10.12).

import { demo, markNoReload, noReloadKept, t, skipWithoutCore } from './helpers'

// Режим-заглушка собирает весь каталог e2e: без ядра сценарий пропускается
skipWithoutCore(test)

async function openImage(
  page: import('@playwright/test').Page,
  id: string,
): Promise<void> {
  await page.goto('/images')
  await expect(page.getByRole('heading', { name: t('images') })).toBeVisible()
  await page
    .getByRole('row', { name: new RegExp(id) })
    .getByRole('button', { name: t('open') })
    .click()
  await expect(
    page.getByText(`images/${id}.yaml`, { exact: true }),
  ).toBeVisible()
}

test('открыть образ, изменить и сохранить: форма и исходник — один документ', async ({
  page,
}) => {
  await openImage(page, demo.shell)
  await markNoReload(page)

  const title = page.getByLabel(t('titleLabel'))
  const source = page.locator('div[role="document"]')
  await expect(source).toContainText(demo.shellTitle)

  // Правка названия появляется в исходнике только после сохранения
  await title.fill(`${demo.shellTitle} (e2e)`)
  await expect(source).toContainText(demo.shellTitle)
  await page.getByRole('button', { name: t('save'), exact: true }).click()
  await expect(source).toContainText(`${demo.shellTitle} (e2e)`)
  await expect(await noReloadKept(page)).toBe(true)
})

test('«Проверить»: исправный образ проходит, сломанный показывает ошибки', async ({
  page,
}) => {
  await openImage(page, demo.shell)
  await page.getByRole('tab', { name: t('checksTab') }).click()
  await page.getByRole('button', { name: t('validate') }).click()
  await expect(page.getByText(t('validateOk'))).toBeVisible()

  // Сломанный демо-образ: две намеренные ошибки, проверка падает на первой
  await openImage(page, demo.broken)
  await page.getByRole('tab', { name: t('checksTab') }).click()
  await page.getByRole('button', { name: t('validate') }).click()
  await expect(page.getByText(t('validateFailed'))).toBeVisible()
  await expect(page.getByText(t('brokenIssue')).first()).toBeVisible()
})

test('«Предпросмотр рендера» дважды: второй раз — изменений нет', async ({
  page,
}) => {
  await openImage(page, demo.shell)
  await page.getByRole('tab', { name: t('checksTab') }).click()

  // Первый предпросмотр: файлы кита
  await page.getByRole('button', { name: t('renderPreview') }).click()
  await expect(page.getByText(t('renderFiles'))).toBeVisible({
    timeout: 60_000,
  })
  await expect(page.getByRole('button', { name: /kit\.yaml$/ })).toBeVisible()
  await expect(
    page.getByRole('button', { name: /kit\.dockerfile$/ }),
  ).toBeVisible()

  // Повторный предпросмотр без правок: ни один файл не переписан
  await page.getByRole('button', { name: t('renderPreview') }).click()
  await expect(page.getByText(t('renderUnchanged'))).toBeVisible({
    timeout: 60_000,
  })
})
