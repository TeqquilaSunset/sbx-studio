// Сквозной сценарий внешнего изменения файла (FR-LIB-06, 10.7.5) на
// режиме-заглушке: во внешнем «редакторе» мир заглушки меняется тестовым
// хуком window.sbxMock.editExternal, приложение получает то же событие
// library.changed, что и от настоящего ядра.

import { expect, test } from '@playwright/test'

// NFR-L10N-01: язык интерфейса по умолчанию — язык ОС; локаль зафиксирована.
test.use({ locale: 'ru-RU' })

test.describe('Группа: файл изменён вне приложения', () => {
  test('чистая форма тихо подгружает изменённый файл', async ({ page }) => {
    await page.goto('/network')
    await page
      .getByRole('row', { name: /OpenCode/ })
      .getByRole('button', { name: 'Открыть' })
      .click()
    const title = page.getByLabel('Название')
    await expect(title).toHaveValue('OpenCode')

    await page.evaluate(() => {
      void window.sbxMock?.editExternal('group', 'opencode', (doc) => {
        doc['title'] = 'Внешняя версия'
      })
    })

    await expect(title).toHaveValue('Внешняя версия')
    await expect(page.getByText(/изменён вне приложения/)).toHaveCount(0)
  })

  test('баннер с правками: различия, перезагрузка, оставление правок', async ({
    page,
  }) => {
    await page.goto('/network')
    await page
      .getByRole('row', { name: /OpenCode/ })
      .getByRole('button', { name: 'Открыть' })
      .click()
    const title = page.getByLabel('Название')
    await expect(title).toHaveValue('OpenCode')

    // Правка формы и внешнее изменение файла
    await title.fill('Моя правка')
    await page.evaluate(() => {
      void window.sbxMock?.editExternal('group', 'opencode', (doc) => {
        doc['title'] = 'Внешняя версия'
      })
    })

    const banner = page.getByText(/изменён вне приложения/)
    await expect(banner).toBeVisible()
    // Правки не тронуты
    await expect(title).toHaveValue('Моя правка')

    // Различия: версия формы удалена, версия файла добавлена
    await page.getByRole('button', { name: 'Показать различия' }).click()
    const dialog = page.getByRole('dialog', {
      name: 'Различия: groups/opencode.yaml',
    })
    await expect(dialog).toBeVisible()
    await expect(
      dialog.getByText('title: OpenCode', { exact: true }),
    ).toBeVisible()
    await expect(
      dialog.getByText('title: Внешняя версия', { exact: true }),
    ).toBeVisible()
    await expect(dialog.getByText(/добавлено 1, удалено 1/)).toHaveCount(1)
    await dialog.getByRole('button', { name: 'Закрыть' }).click()
    await expect(dialog).toHaveCount(0)

    // Перезагрузка с подтверждением: правки отбрасываются
    await page.getByRole('button', { name: 'Перезагрузить' }).click()
    const confirm = page.getByRole('dialog', {
      name: 'Перезагрузить groups/opencode.yaml?',
    })
    await expect(confirm).toBeVisible()
    await confirm.getByRole('button', { name: 'Перезагрузить' }).click()
    await expect(title).toHaveValue('Внешняя версия')
    await expect(banner).toHaveCount(0)
    await expect(confirm).toHaveCount(0)
  })

  test('«Оставить мои правки»: сохранение даёт карточку 409 library.file_changed', async ({
    page,
  }) => {
    await page.goto('/network')
    await page
      .getByRole('row', { name: /OpenCode/ })
      .getByRole('button', { name: 'Открыть' })
      .click()
    const title = page.getByLabel('Название')
    await expect(title).toHaveValue('OpenCode')

    await title.fill('Моя правка')
    await page.evaluate(() => {
      void window.sbxMock?.editExternal('group', 'opencode', (doc) => {
        doc['title'] = 'Внешняя версия'
      })
    })
    await expect(page.getByText(/изменён вне приложения/)).toBeVisible()

    await page
      .getByRole('button', { name: 'Оставить мои правки' })
      .click()
    await expect(page.getByText(/изменён вне приложения/)).toHaveCount(0)
    await expect(title).toHaveValue('Моя правка')

    // Сохранение поверх внешней версии отклоняется ядром (заглушкой)
    await page.getByRole('button', { name: 'Сохранить' }).click()
    await expect(
      page.getByText(/Файл groups\/opencode\.yaml изменён вне приложения/),
    ).toBeVisible()
    await expect(title).toHaveValue('Моя правка')
  })
})
