import { expect, test } from '@playwright/test'

// NFR-L10N-01: язык интерфейса по умолчанию — язык ОС; в этих сценариях
// локаль браузера зафиксирована как русская, тексты проверяются на русском.
test.use({ locale: 'ru-RU' })

// Сквозной сценарий на режиме-заглушке (VITE_API_MODE=mock, см. playwright.config.ts):
// открыть «/», открыть панель операций, отменить операцию, увидеть «прерывается».

test('панель операций: отмена долгой операции даёт статус «прерывается»', async ({
  page,
}) => {
  await page.goto('/')

  // Метка демо-режима в верхней строке (на обзоре — та же надпись)
  await expect(page.getByTitle('Демо: без настоящего sbx')).toBeVisible()

  // Открыть панель операций
  await page.getByTestId('operations-toggle').click()
  const dialog = page.getByRole('dialog', { name: 'Операции' })
  await expect(dialog).toBeVisible()

  // Долгая операция выполняется и отменяется (строка операции — кнопка
  // перехода в журнал; вторая строка повторяет название с временем)
  await expect(
    dialog.getByRole('button', {
      name: 'Открыть журнал операции Проверка библиотеки',
    }),
  ).toBeVisible()
  await dialog
    .getByRole('button', { name: 'Отменить операцию Проверка библиотеки' })
    .click()
  await expect(dialog.getByText('прерывается')).toBeVisible()

  // После льготного времени — «прервано»
  await expect(dialog.getByText('прервано')).toBeVisible({ timeout: 10_000 })

  // Клик по операции открывает журнал
  await dialog
    .getByRole('button', {
      name: 'Открыть журнал операции Проверка библиотеки',
    })
    .click()
  await expect(
    page.getByRole('heading', { name: 'Проверка библиотеки' }),
  ).toBeVisible()
  await expect(
    page.getByRole('region', { name: 'Журнал операции' }),
  ).toBeVisible()
})

test('палитра команд: Ctrl+K открывает, Esc закрывает, переход по разделу', async ({
  page,
}) => {
  await page.goto('/')
  // Интерфейс должен успеть смонтироваться: под нагрузкой машины Ctrl+K приходил раньше
  await expect(page.getByRole('heading', { name: 'Обзор' })).toBeVisible()

  await page.keyboard.press('Control+k')
  const palette = page.getByRole('dialog', { name: 'Открыть палитру команд' })
  await expect(palette).toBeVisible()

  // Esc закрывает палитру
  await page.keyboard.press('Escape')
  await expect(palette).not.toBeVisible()

  // Переход по разделу через палитру
  await page.keyboard.press('Control+k')
  await expect(palette).toBeVisible()
  await page.keyboard.type('Запуски')
  await page.keyboard.press('Enter')
  await expect(page).toHaveURL(/\/runs$/)
  await expect(
    page.getByRole('heading', { name: 'Запуски', level: 1 }),
  ).toBeVisible()
})

test('каркас: прокручивается только содержание, меню и верхняя строка на месте', async ({
  page,
}) => {
  // Низкое окно: места не хватает ни содержанию, ни меню
  await page.setViewportSize({ width: 1280, height: 480 })
  await page.goto('/runs')
  await expect(
    page.getByRole('heading', { name: 'Запуски', level: 1 }),
  ).toBeVisible()

  const sidebar = page.getByRole('navigation', { name: 'sbx-studio' })
  const topbar = page.locator('.sbx-topbar')
  const main = page.locator('#sbx-main')
  const sidebarBefore = await sidebar.boundingBox()
  const topbarBefore = await topbar.boundingBox()

  // Содержание длиннее окна
  await main.evaluate((element) => {
    const filler = document.createElement('div')
    filler.style.height = '3000px'
    element.appendChild(filler)
    element.scrollTop = 1200
  })

  // Прокрутилась область содержания, окно осталось на месте
  expect(await main.evaluate((element) => element.scrollTop)).toBeGreaterThan(0)
  expect(await page.evaluate(() => window.scrollY)).toBe(0)
  expect(await sidebar.boundingBox()).toEqual(sidebarBefore)
  expect(await topbar.boundingBox()).toEqual(topbarBefore)

  // Группы по умолчанию свёрнуты: разворачиваем одну, чтобы меню стало
  // выше окна; при нехватке высоты меню прокручивается само
  await sidebar.getByRole('button', { name: 'Окружение' }).click()
  expect(
    await sidebar.evaluate((element) => {
      element.scrollTop = 80
      return element.scrollTop
    }),
  ).toBeGreaterThan(0)

  // Переход в другой раздел открывает его с начала
  await sidebar.getByRole('link', { name: 'Обзор' }).click()
  await expect(
    page.getByRole('heading', { name: 'Обзор', level: 1 }),
  ).toBeVisible()
  await expect.poll(() => main.evaluate((element) => element.scrollTop)).toBe(0)
})

test('боковое меню: подсвечен ровно один пункт — открытый', async ({
  page,
}) => {
  const sidebar = page.getByRole('navigation', { name: 'sbx-studio' })
  const highlighted = sidebar.locator('a[data-active="true"]')

  // Вложенный адрес раньше подсвечивал и верхний пункт («Настройки приложения»)
  await page.goto('/settings/sbx')
  await expect(highlighted).toHaveText(['Настройки sbx'])
  await page.goto('/diagnostics/logs')
  await expect(highlighted).toHaveText(['Журнал демона'])

  // Адрес без своего пункта подсвечивает раздел-владелец
  await page.goto('/sandboxes')
  await expect(highlighted).toHaveText(['Песочницы'])
})

test('свёрнутое меню: значок группы открывает рядом список своих пунктов (T-3.11.13)', async ({
  page,
}) => {
  await page.goto('/settings')
  const sidebar = page.getByRole('navigation', { name: 'sbx-studio' })
  await sidebar.getByRole('button', { name: 'Свернуть меню' }).click()

  // Прежде группа в свёрнутом меню была значком без ссылки: пункты
  // «Настроек», «Диагностики» и прочих групп были недоступны
  const group = sidebar.getByRole('button', { name: 'Настройки' })
  await expect(group).toHaveAttribute('aria-expanded', 'false')
  await group.click()
  const list = page.getByRole('list', { name: 'Настройки' })
  await expect(list).toBeVisible()
  await expect(list.getByRole('link')).toHaveText([
    'Настройки приложения',
    'Настройки sbx',
  ])

  // Список — справа от значка, за границей свёрнутого меню, и не обрезан
  const groupBox = await group.boundingBox()
  const listBox = await list.boundingBox()
  expect(groupBox).not.toBeNull()
  expect(listBox).not.toBeNull()
  expect(listBox!.x).toBeGreaterThanOrEqual(groupBox!.x + groupBox!.width)
  expect(listBox!.x + listBox!.width).toBeGreaterThan(120)

  // Выбор пункта ведёт адресом и закрывает список; значок группы подсвечен
  await list.getByRole('link', { name: 'Настройки sbx' }).click()
  await expect(page).toHaveURL(/\/settings\/sbx$/)
  await expect(list).toBeHidden()
  await expect(group).toHaveAttribute('data-active', 'true')

  // Escape закрывает список и возвращает фокус значку
  await group.click()
  await expect(list).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(list).toBeHidden()
  await expect(group).toBeFocused()
})
