import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test } from '@playwright/test'

// Настройки на настоящем ядре (9.3.1): тема применяется сразу; порт
// сохраняется; библиотеки — создать во временном каталоге, переименовать,
// сделать текущей; попытка убрать последнюю — понятная ошибка. Разрушающая
// часть (уборка демо-библиотеки из списка) идёт последним сценарием прохода.

import { lang, markNoReload, noReloadKept, t, skipWithoutCore } from './helpers'

// Режим-заглушка собирает весь каталог e2e: без ядра сценарий пропускается
skipWithoutCore(test)

const LIB_PARENT = process.env.SBX_E2E_LIB_DIR ?? ''
const LIB_NAME = 'e2e-real-lib'

test('тема применяется без перезагрузки, язык прохода выбран', async ({
  page,
}) => {
  await page.goto('/settings')
  await expect(page.getByRole('heading', { name: t('settings') })).toBeVisible()
  await markNoReload(page)

  await page.getByRole('radio', { name: t('themeDark') }).click()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
  await page.getByRole('radio', { name: t('themeSystem') }).click()
  await expect(page.locator('html')).not.toHaveAttribute('data-theme', 'dark')

  // Язык интерфейса = язык прохода, выставлен в настройках ядра (00-auth)
  await expect(page.getByLabel(t('language'))).toHaveValue(lang())
  await expect(await noReloadKept(page)).toBe(true)
})

test('порт сохраняется в настройках ядра', async ({ page }) => {
  await page.goto('/settings')
  const section = page.getByRole('region', { name: new RegExp(t('server')) })
  const portInput = section.getByLabel(t('port'))
  await expect(portInput).toBeVisible()
  const save = page.getByRole('button', { name: t('save') })
  await portInput.fill('5191')
  await save.click()
  // Значение принято ядром (ошибка сохранения показалась бы карточкой)
  await expect(portInput).toHaveValue('5191')
  await expect(save).toBeDisabled()
  await expect(page.getByRole('alert')).toHaveCount(0)
  // Возвращаем автоматический выбор порта: «0» показывается пустым полем
  // с подсказкой «авто» на языке интерфейса
  await portInput.fill('0')
  await expect(portInput).toHaveValue('')
  await save.click()
  await expect(portInput).toHaveValue('')
  await expect(portInput).toHaveAttribute('placeholder', t('portAuto'))
  await expect(save).toBeDisabled()
})

test('библиотеки: создать, переименовать, сделать текущей; последнюю убрать нельзя', async ({
  page,
}) => {
  if (LIB_PARENT === '') throw new Error('SBX_E2E_LIB_DIR is not set')
  const libPath = join(LIB_PARENT, LIB_NAME)
  mkdirSync(LIB_PARENT, { recursive: true })
  const addButton = {
    ru: 'Добавить библиотеку…',
    en: 'Add library…',
  }[lang()]
  const addDialogTitle = {
    ru: 'Новая библиотека',
    en: 'New library',
  }[lang()]

  await page.goto('/settings')
  await expect(
    page.getByRole('heading', { name: t('libraries') }),
  ).toBeVisible()

  // Создание библиотеки во временном каталоге: кнопка открывает диалог.
  // Поле точное: в диалоге ещё «Имя»
  await page.getByRole('button', { name: addButton }).click()
  const addDialog = page.getByRole('dialog', { name: addDialogTitle })
  await expect(addDialog).toBeVisible()
  await addDialog.getByLabel(t('folder'), { exact: true }).fill(libPath)
  await addDialog.getByRole('button', { name: t('createNew') }).click()
  await expect(addDialog).toHaveCount(0)
  const row = page.getByRole('row', { name: new RegExp(LIB_NAME) })
  await expect(row).toBeVisible()

  // Переименование
  await row.getByRole('button', { name: new RegExp(t('rename')) }).click()
  const renameDialog = page.getByRole('dialog', {
    name: t('renameDialogTitle'),
  })
  await expect(renameDialog).toBeVisible()
  await renameDialog.getByLabel(t('renameLabel')).fill('E2E library')
  await renameDialog.getByRole('button', { name: t('renameApply') }).click()
  await expect(
    page.getByRole('cell', { name: 'E2E library', exact: true }),
  ).toBeVisible()

  // Сделать текущей: метка «текущая» (кнопка ищется по видимой подписи:
  // aria-label с именем библиотеки посередине)
  const renamedRow = page.getByRole('row', { name: new RegExp(LIB_NAME) })
  await renamedRow
    .locator('button')
    .filter({ hasText: t('makeCurrent') })
    .click()
  await expect(renamedRow.getByText(t('libraryCurrent'))).toBeVisible()

  // Убираем демо-библиотеку из списка (файлы на диске не трогаются);
  // осталась одна — попытка убрать её даёт понятную ошибку
  const demoRow = page.getByRole('row', { name: /Демо-библиотека/ })
  await demoRow.getByRole('button', { name: new RegExp(t('remove')) }).click()
  const removeDialog = page.getByRole('dialog', { name: /Демо-библиотека/ })
  await expect(removeDialog).toBeVisible()
  await removeDialog.getByRole('button', { name: t('removeApply') }).click()
  await expect(demoRow).toHaveCount(0)

  const lastRow = page.getByRole('row', { name: new RegExp(LIB_NAME) })
  await lastRow.getByRole('button', { name: new RegExp(t('remove')) }).click()
  const lastDialog = page.getByRole('dialog', { name: /E2E library/ })
  await lastDialog.getByRole('button', { name: t('removeApply') }).click()
  await expect(page.getByRole('alert')).toBeVisible()
  await expect(page.getByText(t('lastOneError'))).toBeVisible()
  await expect(lastRow).toBeVisible()
})

// Упрощённый режим (FR-APP-08, T-3.11.4): настройка хранится в ядре —
// переживает перезагрузку страницы; скрытый раздел открывает пояснение.
const SIMPLE = {
  ru: {
    toggle: 'Упрощённый режим',
    readyImages: 'Готовые образы',
    keysProviders: 'Ключи и провайдеры',
    network: 'Сеть',
    imagesGroup: 'Образы',
    images: 'Образы',
    notice: 'Раздел скрыт в упрощённом режиме',
    toFull: 'Перейти в полный интерфейс',
  },
  en: {
    toggle: 'Simplified mode',
    readyImages: 'Ready images',
    keysProviders: 'Keys and providers',
    network: 'Network',
    imagesGroup: 'Images',
    images: 'Images',
    notice: 'Section hidden in simplified mode',
    toFull: 'Switch to full interface',
  },
} as const

test('режим сотрудника сохраняется ядром и переживает перезагрузку', async ({
  page,
}) => {
  const s = SIMPLE[lang()]
  const nav = page.getByRole('navigation', { name: 'sbx-studio' })
  await page.goto('/settings')
  const toggle = page.getByRole('switch', { name: s.toggle })
  await expect(toggle).not.toBeChecked()
  // Полный режим: группа «Образы» есть в меню
  await expect(
    nav.getByRole('button', { name: s.imagesGroup, exact: true }),
  ).toBeVisible()

  await toggle.click()
  await expect(toggle).toBeChecked()
  // Режим сотрудника: «Образы» пропали, «Готовые образы», «Ключи и провайдеры»
  // и «Сеть» видны
  await expect(
    nav.getByRole('button', { name: s.imagesGroup, exact: true }),
  ).toHaveCount(0)
  await expect(
    nav.getByRole('button', { name: s.readyImages, exact: true }),
  ).toBeVisible()
  await expect(
    nav.getByRole('button', { name: s.keysProviders, exact: true }),
  ).toBeVisible()
  await expect(
    nav.getByRole('link', { name: s.network, exact: true }),
  ).toBeVisible()

  // Значение из настроек ядра: после перезагрузки режим тот же
  await page.reload()
  await expect(page.getByRole('switch', { name: s.toggle })).toBeChecked()
  await page.goto('/images')
  const notice = page.getByTestId('simple-mode-notice')
  await expect(notice.getByRole('heading', { name: s.notice })).toBeVisible()

  // Возврат в полный интерфейс — тоже настройкой ядра
  await notice.getByRole('button', { name: s.toFull }).click()
  await expect(
    page.getByRole('heading', { name: s.images, level: 1 }),
  ).toBeVisible()
  await page.goto('/settings')
  await expect(page.getByRole('switch', { name: s.toggle })).not.toBeChecked()
})
