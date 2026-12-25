import { expect, test } from '@playwright/test'

// Экран «Библиотека» (SC-33, T-3.11.15): вся библиотека одним видом, только
// чтение — на режиме-заглушке (VITE_API_MODE=mock). Язык интерфейса — язык
// ОС; в этих сценариях локаль браузера зафиксирована как русская.
test.use({ locale: 'ru-RU' })

const SECTIONS = [
  'Образы',
  'Сетевые группы',
  'Провайдеры',
  'Сертификаты',
  'Хранилища',
]

test('библиотека: пять разделов со счётчиками, переходы в свои разделы, проверка файлов', async ({
  page,
}) => {
  await page.goto('/library')
  await expect(
    page.getByRole('heading', { level: 1, name: 'Библиотека' }),
  ).toBeVisible()
  // Открытый раздел подсвечен в меню
  const nav = page.getByRole('navigation', { name: 'sbx-studio' })
  await expect(nav.getByRole('link', { name: 'Библиотека' })).toHaveAttribute(
    'data-active',
    'true',
  )
  // Имя текущей библиотеки — из настроек заглушки
  await expect(page.getByText('Демо-библиотека')).toBeVisible()

  // Каждый раздел — со счётчиком и переходом в свой экран
  const targets: Record<string, RegExp> = {
    Образы: /\/images$/,
    'Сетевые группы': /\/network$/,
    Провайдеры: /\/environment\/providers$/,
    Сертификаты: /\/environment\/certificates$/,
    Хранилища: /\/distribution\/stores$/,
  }
  for (const name of SECTIONS) {
    const region = page.getByRole('region', { name: new RegExp(`^${name}`) })
    await expect(region).toBeVisible()
    await expect(
      region.getByRole('heading', { level: 2, name: new RegExp(`^${name}`) }),
    ).toContainText(/\d/)
    await expect(region.getByRole('link', { name: 'Открыть' })).toHaveAttribute(
      'href',
      targets[name] as RegExp,
    )
  }
  // Состав библиотеки — оглавление без счётчиков, ссылки — только названия разделов
  const contents = page.getByRole('navigation', { name: 'Состав библиотеки' })
  await expect(contents.getByRole('link')).toHaveCount(SECTIONS.length)
  for (const name of SECTIONS) {
    await expect(contents.getByRole('link', { name })).toHaveText(name)
  }

  // Образ открывается в редакторе — чтение отсюда, правка там
  const images = page.getByRole('region', { name: /^Образы/ })
  const image = images.getByRole('table').getByRole('link').first()
  await image.click()
  await expect(page).toHaveURL(/\/images\?image=/)

  // Проверка всех файлов библиотеки (FR-LIB-05) — на этом же экране; демо-
  // библиотека заглушки содержит намеренные ошибки (образ legacy)
  await page.goto('/library')
  await page.getByRole('button', { name: 'Проверить библиотеку' }).click()
  const result = page.getByRole('main').getByRole('alert')
  await expect(result).toContainText(/Найдено ошибок: \d+/)
  await expect(
    result.getByRole('listitem').filter({ hasText: 'images/legacy.yaml' }),
  ).toHaveCount(4)
})

test('библиотека: в упрощённом режиме раздел скрыт, как и «Образы»', async ({
  page,
}) => {
  await page.goto('/settings')
  const nav = page.getByRole('navigation', { name: 'sbx-studio' })
  await expect(nav.getByRole('link', { name: 'Библиотека' })).toBeVisible()

  await page.getByRole('switch', { name: 'Упрощённый режим' }).click()
  await expect(nav.getByRole('link', { name: 'Библиотека' })).toHaveCount(0)

  // Прямой адрес скрытого раздела открывает пояснение вместо экрана
  await page.evaluate(() => {
    window.history.pushState(null, '', '/library')
    window.dispatchEvent(new PopStateEvent('popstate'))
  })
  await expect(page.getByTestId('simple-mode-notice')).toBeVisible()
  await expect(
    page.getByRole('heading', { level: 1, name: 'Библиотека' }),
  ).toHaveCount(0)
})
