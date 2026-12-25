// Сквозной сценарий ограниченного режима (T-2.1.15, FR-GEN-10) на
// режиме-заглушке: статус без sbx приходит через тестовый хук
// window.sbxMockEnvironment, установленный до загрузки приложения.
// Разделы, которым нужен sbx, объясняют недоступность и предлагают действие;
// библиотека образов при этом открывается и правится.

import { expect, test, type Page } from '@playwright/test'

// NFR-L10N-01: язык интерфейса по умолчанию — язык ОС; здесь — русский.
test.use({ locale: 'ru-RU' })

async function openLimited(page: Page, path: string): Promise<void> {
  await page.addInitScript(() => {
    ;(window as unknown as { sbxMockEnvironment?: string }).sbxMockEnvironment =
      'no_sbx'
  })
  await page.goto(path)
}

test.describe('Ограниченный режим без sbx', () => {
  test('обзор: полоса ограниченного режима, объяснение и переход в мастер', async ({
    page,
  }) => {
    await openLimited(page, '/')
    await expect(page.getByRole('heading', { name: 'Обзор' })).toBeVisible()

    // Постоянная тонкая полоса каркаса видна на экране
    await expect(
      page.getByText('Ограниченный режим: sbx не найден'),
    ).toBeVisible()
    const whatToDo = page.getByRole('link', { name: 'Что делать' })
    await expect(whatToDo).toHaveAttribute('href', '/onboarding')

    // Объяснение на месте панели здоровья и таблицы песочниц
    await expect(
      page.getByText('sbx не найден на этой машине').first(),
    ).toBeVisible()
    const openWizard = page
      .getByRole('button', { name: 'Открыть мастер первого запуска' })
      .first()
    await expect(openWizard).toBeVisible()
    await openWizard.click()
    await expect(page).toHaveURL(/\/onboarding$/)
    await expect(
      page.getByRole('heading', { name: 'Мастер первого запуска' }),
    ).toBeVisible()
  })

  test('сеть: объяснение вместо сырых ошибок, сетевые группы работают', async ({
    page,
  }) => {
    await openLimited(page, '/network')
    await expect(
      page.getByRole('heading', { name: 'Сеть', level: 1 }),
    ).toBeVisible()

    await expect(page.getByText('sbx не найден на этой машине')).toBeVisible()
    await expect(
      page.getByRole('button', { name: 'Открыть мастер первого запуска' }),
    ).toBeVisible()
    await expect(page.getByText('system.no_sbx')).toHaveCount(0)

    // Сетевые группы — из библиотеки: список и открытие группы доступны
    await expect(
      page.getByRole('heading', { name: 'Сетевые группы' }),
    ).toBeVisible()
    await expect(page.getByRole('row', { name: /OpenCode/ })).toBeVisible()
    await page
      .getByRole('row', { name: /OpenCode/ })
      .getByRole('button', { name: 'Открыть' })
      .click()
    await expect(page.getByText('groups/opencode.yaml')).toBeVisible()
  })

  test('библиотека: образ открывается и его описание правится', async ({
    page,
  }) => {
    await openLimited(page, '/images')
    await expect(page.getByRole('heading', { name: 'Образы' })).toBeVisible()
    await page
      .getByRole('row', { name: /dotnet10/ })
      .getByRole('button', { name: 'Открыть' })
      .click()
    await expect(
      page.getByText('images/dotnet10.yaml', { exact: true }),
    ).toBeVisible()

    await page.getByRole('tab', { name: 'Исходник' }).click()
    const source = page.locator('div[role="document"]')
    await expect(source).toContainText('DOTNET_CLI_TELEMETRY_OPTOUT')
    await page.getByRole('tab', { name: 'Основное' }).click()
    const title = page.getByLabel('Название')
    await title.fill('Образ без sbx')
    await page.getByRole('tab', { name: 'Исходник' }).click()
    await expect(source).not.toContainText('Образ без sbx')
    // «Сохранить» редактора — в закреплённой полосе действий (T-3.12.19)
    await page
      .getByRole('region', { name: 'Действия формы' })
      .getByRole('button', { name: 'Сохранить', exact: true })
      .click()
    await expect(source).toContainText('Образ без sbx')
  })
})
