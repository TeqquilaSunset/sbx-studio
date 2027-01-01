import { expect, test, type Page } from '@playwright/test'

import { openNavGroup } from './nav-groups'

// NFR-L10N-01: язык интерфейса по умолчанию — язык ОС; в этих сценариях
// локаль браузера зафиксирована как русская, тексты проверяются на русском.
test.use({ locale: 'ru-RU' })

// Сквозные сценарии T-1.8.1/T-1.8.5 на режиме-заглушке (VITE_API_MODE=mock):
// тема и язык без перезагрузки, добавление библиотеки, переход на журнал
// с обзора, проход клавиатурой.

/** Живой маркер окна: перезагрузка его стирает */
const noReload = (page: Page) =>
  page.evaluate(() => {
    ;(window as unknown as { sbxNoReload?: boolean }).sbxNoReload = true
  })

const noReloadKept = (page: Page) =>
  page.evaluate(
    () => (window as unknown as { sbxNoReload?: boolean }).sbxNoReload === true,
  )

test('настройки: тема и язык применяются без перезагрузки', async ({
  page,
}) => {
  await page.goto('/settings')
  await expect(
    page.getByRole('heading', { name: 'Настройки приложения' }),
  ).toBeVisible()
  await noReload(page)

  // Тема: радио «Тёмная» — атрибут html меняется сразу
  await page.getByRole('radio', { name: 'Тёмная' }).click()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')

  // Язык: выбор English — словарь и атрибут lang меняются сразу
  await page.getByLabel('Язык').selectOption('en')
  await expect(page.locator('html')).toHaveAttribute('lang', 'en')
  await expect(
    page.getByRole('heading', { name: 'Application settings' }),
  ).toBeVisible()

  // Всё это время окно не перезагружалось
  expect(await noReloadKept(page)).toBe(true)
})

test('настройки: корневая папка рабочих папок сохраняется общей кнопкой (FR-APP-02)', async ({
  page,
}) => {
  await page.goto('/settings')
  await expect(
    page.getByRole('heading', { name: 'Применяются сразу' }),
  ).toBeVisible()
  await expect(
    page.getByRole('heading', { name: 'Сохраняются кнопкой «Сохранить»' }),
  ).toBeVisible()
  const section = page.getByRole('region', { name: 'Рабочие папки' })
  const field = section.getByLabel('Корневая папка новых рабочих папок')
  await expect(field).toHaveValue('')

  // Одна общая кнопка «Сохранить» в полосе действий
  const save = page.getByRole('button', { name: 'Сохранить' })
  await expect(save).toBeDisabled()
  await expect(section.getByRole('button', { name: 'Сохранить' })).toHaveCount(
    0,
  )

  await field.fill('C:/sbx-e2e/workspaces')
  await expect(save).toBeEnabled()
  await save.click()
  // После сохранения черновик совпадает со значением: кнопка неактивна
  await expect(save).toBeDisabled()
  await expect(field).toHaveValue('C:/sbx-e2e/workspaces')

  // Очистка — «по умолчанию»
  await field.fill('')
  await expect(save).toBeEnabled()
  await save.click()
  await expect(save).toBeDisabled()
  await expect(field).toHaveValue('')
})

test('настройки: библиотека добавляется в список из диалога', async ({
  page,
}) => {
  await page.goto('/settings')
  await expect(
    page.getByRole('heading', { name: 'Библиотеки образов' }),
  ).toBeVisible()
  // Форма «Новая библиотека» скрыта, пока не нажата кнопка добавления
  await expect(page.getByLabel('Папка', { exact: true })).toHaveCount(0)

  await page.getByRole('button', { name: 'Добавить библиотеку…' }).click()
  const dialog = page.getByRole('dialog', { name: 'Новая библиотека' })
  await expect(dialog).toBeVisible()
  await dialog.getByLabel('Папка', { exact: true }).fill('C:/sbx-e2e/library')
  await dialog.getByRole('button', { name: 'Создать новую' }).click()
  await expect(dialog).toHaveCount(0)

  // Новая строка таблицы: имя по умолчанию — имя папки. Ячейку имени ищем
  // точно: в списке уже есть демонстрационная библиотека с тем же именем.
  const table = page.getByRole('table', { name: 'Список библиотек образов' })
  const row = table.getByRole('row', { name: /C:\/sbx-e2e\/library/ })
  await expect(row).toBeVisible()
  await expect(
    row.getByRole('cell', { name: 'library', exact: true }),
  ).toBeVisible()
})

test('настройки: место пароля сервера агента — одна настройка на все профили (T-3.11.14)', async ({
  page,
}) => {
  await page.goto('/settings')
  const section = page.getByRole('region', { name: 'Пароль сервера агента' })
  const select = section.getByLabel('Хранение пароля')
  await expect(select).toHaveValue('keyring')
  const save = page.getByRole('button', { name: 'Сохранить' })
  await expect(save).toBeDisabled()

  // Предупреждение о файле видно до сохранения
  await select.selectOption('file')
  await expect(
    section.getByText(
      'Пароль сервера записывается в файл профиля на диске в открытом виде.',
    ),
  ).toBeVisible()
  await expect(save).toBeEnabled()
  await save.click()
  await expect(save).toBeDisabled()

  // Форма профиля места не выбирает — только называет его и ведёт в настройки
  // (после перезагрузки страницы заглушка настроек снова с умолчанием)
  await page.goto('/runs/new')
  await page.getByText('Дополнительно — необязательно').click()
  await expect(
    page.getByText(
      'Пароль сервера агента генерируется при первом запуске и хранится в хранилище учётных данных ОС — это общая настройка приложения.',
    ),
  ).toBeVisible()
  await expect(page.getByRole('link', { name: 'Изменить' })).toHaveAttribute(
    'href',
    '/settings',
  )
})

test('обзор: клик по операции открывает журнал', async ({ page }) => {
  await page.goto('/')
  await expect(
    page.getByRole('heading', { name: 'Последние операции' }),
  ).toBeVisible()

  await page
    .getByRole('button', {
      name: 'Открыть журнал операции Предпросмотр рендера nginx-base:1.0',
    })
    .first()
    .click()

  await expect(page).toHaveURL(/\/operations\/img-nginx-build$/)
  await expect(
    page.getByRole('region', { name: 'Журнал операции' }),
  ).toBeVisible()
})

test('настройки: полный проход клавиатурой с видимым фокусом', async ({
  page,
}) => {
  await page.goto('/settings')
  await expect(
    page.getByRole('heading', { name: 'Настройки приложения' }),
  ).toBeVisible()

  // Обход содержимого экрана начинается с первого элемента формы настроек
  await page.getByLabel('Язык').focus()

  // Проход по экрану: фокус по очереди попадает на интерактивные элементы,
  // рамка фокуса (outline по :focus-visible) видна на каждом. В радиогруппе
  // таб-стоп — только отмеченный элемент («Системная», «Синий»)
  const focused: string[] = []
  for (let step = 0; step < 40; step += 1) {
    await page.keyboard.press('Tab')
    const info = await page.evaluate(() => {
      const element = document.activeElement as HTMLElement | null
      if (!element || element === document.body) return null
      const style = getComputedStyle(element)
      const label =
        element.getAttribute('aria-label') ??
        (element as HTMLInputElement).labels?.[0]?.textContent?.trim() ??
        element.getAttribute('title') ??
        element.textContent?.trim() ??
        ''
      return {
        label: label.slice(0, 40),
        outline: style.outlineStyle !== 'none',
      }
    })
    if (info === null) break
    focused.push(info.label)
    expect(info.outline, `фокус не виден на «${info.label}»`).toBe(true)
  }
  // Обход захватил оформление и библиотеки, дошёл до действия добавления
  const path = focused.join(' | ')
  expect(path).toContain('Системная')
  expect(path).toContain('Синий')
  expect(path).toContain('Добавить библиотеку…')
})

test('режим сотрудника: меню без образов и библиотеки, скрытый раздел — пояснение, полный интерфейс возвращается', async ({
  page,
}) => {
  await page.goto('/settings')
  const nav = page.getByRole('navigation', { name: 'sbx-studio' })
  await expect(
    nav.getByRole('button', { name: 'Образы', exact: true }),
  ).toBeVisible()
  await expect(
    nav.getByRole('link', { name: 'Сеть', exact: true }),
  ).toBeVisible()

  await page.getByRole('switch', { name: 'Упрощённый режим' }).click()
  // Скрытые разделы пропали из меню; «Готовые образы», «Ключи и провайдеры»
  // и «Сеть» сотруднику видны
  await expect(
    nav.getByRole('button', { name: 'Образы', exact: true }),
  ).toHaveCount(0)
  await expect(
    nav.getByRole('button', { name: 'Интеграции', exact: true }),
  ).toHaveCount(0)
  await expect(
    nav.getByRole('link', { name: 'Обзор', exact: true }),
  ).toHaveCount(0)
  await expect(
    nav.getByRole('link', { name: 'Библиотека', exact: true }),
  ).toHaveCount(0)
  await expect(
    nav.getByRole('link', { name: 'Сеть', exact: true }),
  ).toBeVisible()
  await openNavGroup(page, 'Готовые образы')
  await expect(
    nav.getByRole('link', { name: 'Хранилища', exact: true }),
  ).toBeVisible()
  await openNavGroup(page, 'Ключи и провайдеры')
  await expect(nav.getByRole('link', { name: 'Ключи' })).toBeVisible()
  await openNavGroup(page, 'Песочницы')
  await expect(nav.getByRole('link', { name: 'Созданные' })).toBeVisible()

  // Прямой адрес скрытого раздела открывает пояснение вместо экрана.
  // Переход внутри приложения: настройки заглушки живут в памяти страницы,
  // полная перезагрузка их сбросила бы (хранение ядром — сценарий на настоящем
  // ядре, 70-settings.spec.ts)
  await page.evaluate(() => {
    window.history.pushState(null, '', '/images')
    window.dispatchEvent(new PopStateEvent('popstate'))
  })
  const notice = page.getByTestId('simple-mode-notice')
  await expect(notice).toBeVisible()
  await expect(
    page.getByRole('heading', { name: 'Образы', level: 1 }),
  ).toHaveCount(0)

  // Полный интерфейс возвращается одной кнопкой — раздел открывается
  await notice
    .getByRole('button', { name: 'Перейти в полный интерфейс' })
    .click()
  await expect(notice).toHaveCount(0)
  await expect(
    page.getByRole('heading', { name: 'Образы', level: 1 }),
  ).toBeVisible()
  await expect(
    nav.getByRole('button', { name: 'Образы', exact: true }),
  ).toBeVisible()
})
