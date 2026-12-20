// Сквозной сценарий загрузки моделей с сервера провайдера на режиме-заглушке
// (VITE_API_MODE=mock, FR-PRV-03, T-3.8.6): без работающих песочниц диалог
// объясняет причину; после создания песочницы список моделей предлагается
// к выбору флажками, записанные у провайдера модели помечены и не выбираются,
// а добавление не затирает существующие строки таблицы.

import { expect, test, type Page } from '@playwright/test'

test.use({ locale: 'ru-RU' })

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    ;(window as unknown as { sbxMockEnvironment?: string }).sbxMockEnvironment =
      'editable'
  })
})

// Состояние заглушки живёт в памяти страницы: переходы внутри сценария —
// только по ссылкам приложения, без полной перезагрузки (page.goto)

async function openDemoCloudEditor(
  page: Page,
  viaSidebar = false,
): Promise<void> {
  if (viaSidebar) {
    // Переход по ссылке приложения: состояние заглушки живёт в памяти страницы
    await page.getByRole('link', { name: 'Провайдеры' }).click()
  } else {
    await page.goto('/environment/providers')
  }
  const cloud = page.locator('[data-provider="demo-cloud"]')
  await expect(cloud).toBeVisible()
  await cloud.getByRole('link', { name: 'Изменить' }).click()
  await expect(page).toHaveURL(/\/environment\/providers\/demo-cloud$/)
  await expect(
    page.getByRole('heading', { name: 'Провайдер: Демо-облако' }),
  ).toBeVisible()
}

test.describe('Загрузка моделей — заглушка', () => {
  test('без работающих песочниц диалог объясняет причину', async ({ page }) => {
    await openDemoCloudEditor(page)
    await page
      .getByRole('button', { name: 'Загрузить модели с сервера' })
      .click()
    const dialog = page.getByRole('dialog', {
      name: 'Загрузка моделей: demo-cloud',
    })
    await expect(
      dialog.getByText(
        'Работающих песочниц нет: список моделей читается запросом из песочницы. Запустите песочницу и повторите.',
      ),
    ).toBeVisible()
  })

  test('предложенный список: записанные помечены, выбранные добавляются к таблице', async ({
    page,
  }) => {
    // Работающая песочница для запроса списка моделей
    await page.goto('/sandboxes')
    await page.getByRole('button', { name: 'Создать песочницу' }).click()
    await page
      .getByLabel('Шаблон')
      .selectOption('docker.io/library/dotnet10:1.0.0')
    await page.getByLabel('Имя песочницы').fill('e2e-models-fetch')
    await page.getByLabel('Основная папка').fill('C:/work/proj')
    await page.getByRole('button', { name: 'Создать', exact: true }).click()
    await expect(page).toHaveURL(/\/sandboxes\/e2e-models-fetch$/, {
      timeout: 10_000,
    })

    await openDemoCloudEditor(page, true)
    await expect(page.getByLabel('Идентификатор модели, строка 1')).toHaveValue(
      'demo-large',
    )
    await expect(page.getByLabel('Идентификатор модели, строка 2')).toHaveValue(
      'demo-fast',
    )

    await page
      .getByRole('button', { name: 'Загрузить модели с сервера' })
      .click()
    const dialog = page.getByRole('dialog', {
      name: 'Загрузка моделей: demo-cloud',
    })
    await dialog.getByLabel('Песочница').selectOption('e2e-models-fetch')
    await dialog.getByRole('button', { name: 'Загрузить' }).click()

    // Записанные у провайдера модели помечены и не выбираются
    const recorded = dialog.getByRole('checkbox', {
      name: 'demo-large — уже записан',
    })
    await expect(recorded).toBeDisabled()
    await expect(recorded).toBeChecked()
    await expect(
      dialog.getByRole('checkbox', { name: 'demo-fast — уже записан' }),
    ).toBeDisabled()

    // Предложенные выбираются и дописываются к таблице третьей и четвёртой строкой
    const modelA = dialog.getByRole('checkbox', { name: 'demo-model-a' })
    const modelB = dialog.getByRole('checkbox', { name: 'demo-model-b' })
    await expect(modelA).toBeEnabled()
    await expect(modelB).toBeEnabled()
    await modelA.check()
    await modelB.check()
    await dialog.getByRole('button', { name: 'Добавить выбранные' }).click()
    await expect(dialog).not.toBeVisible()

    await expect(page.getByLabel('Идентификатор модели, строка 1')).toHaveValue(
      'demo-large',
    )
    await expect(page.getByLabel('Идентификатор модели, строка 2')).toHaveValue(
      'demo-fast',
    )
    await expect(page.getByLabel('Идентификатор модели, строка 3')).toHaveValue(
      'demo-model-a',
    )
    await expect(page.getByLabel('Идентификатор модели, строка 4')).toHaveValue(
      'demo-model-b',
    )

    // Объединённый документ сохраняется с исходным хешем
    await page.getByRole('button', { name: 'Сохранить' }).click()
    await expect(
      page.getByText('Провайдер сохранён', { exact: true }),
    ).toBeVisible({ timeout: 10_000 })
  })
})
