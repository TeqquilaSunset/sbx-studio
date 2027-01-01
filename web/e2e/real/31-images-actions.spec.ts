import { expect, test } from '@playwright/test'

// Образы версии 0.2 на настоящем ядре в демо-режиме (T-3.9.1, T-3.9.2,
// T-3.9.4, T-3.9.5): состояние образа в API, правка исходника сохраняется
// и обновляет форму, диалог дублирования создаёт образ, удаление убирает его.

import { baseUrl, demo, lang, skipWithoutCore } from './helpers'

// Режим-заглушка собирает весь каталог e2e: без ядра сценарий пропускается
skipWithoutCore(test)

const TEXT = {
  ru: {
    images: 'Образы',
    open: 'Открыть',
    sourceTitle: 'Исходник',
    sourceTab: 'Исходник',
    generalTab: 'Основное',
    edit: 'Изменить',
    sourceSave: 'Сохранить',
    sourceLabel: 'Текст исходника',
    titleLabel: 'Название',
    duplicate: 'Дублировать',
    duplicateMenu: 'Дублировать…',
    duplicateTitle: 'Дублировать образ demo-shell?',
    idLabel: 'Идентификатор',
    titleField: 'Заголовок',
    cancel: 'Отменить',
    more: 'Ещё',
    remove: 'Удалить',
    removeMenu: 'Удалить…',
    removeTitle: 'Удалить образ e2e-copy?',
    nameLabel: 'Введите идентификатор образа e2e-copy для подтверждения',
    copyId: 'e2e-copy',
    copyTitle: 'E2E копия',
    backToList: 'Назад',
    lifecycleTab: 'Шаблон и тар',
    templateAbsent: 'Шаблона в хранилище sbx нет',
    tarAbsent: 'Тара нет',
  },
  en: {
    images: 'Images',
    open: 'Open',
    sourceTitle: 'Source',
    sourceTab: 'Source',
    generalTab: 'General',
    edit: 'Edit',
    sourceSave: 'Save',
    sourceLabel: 'Source text',
    titleLabel: 'Title',
    duplicate: 'Duplicate',
    duplicateMenu: 'Duplicate…',
    duplicateTitle: 'Duplicate image demo-shell?',
    idLabel: 'Identifier',
    titleField: 'Title',
    cancel: 'Cancel',
    more: 'More',
    remove: 'Delete',
    removeMenu: 'Delete…',
    removeTitle: 'Delete image e2e-copy?',
    nameLabel: 'Type the image identifier e2e-copy to confirm',
    copyId: 'e2e-copy',
    copyTitle: 'E2E copy',
    backToList: 'Back',
    lifecycleTab: 'Template and tar',
    templateAbsent: 'No template in the sbx store',
    tarAbsent: 'No tarball',
  },
} as const

test('состояние образа, правка исходника и диалог дублирования', async ({
  page,
}) => {
  const text = TEXT[lang()]
  await page.goto('/images')
  await expect(
    page.getByRole('heading', { name: text.images, level: 1 }),
  ).toBeVisible()

  // Состояния образов в API: демо-образ есть, поля контракта на месте
  const response = await page.request.get(`${baseUrl()}/api/v1/images/states`)
  expect(response.ok()).toBeTruthy()
  const states = (await response.json()) as Array<{
    id: string
    built: boolean
    outdated: boolean
    changedInputs: string[]
    references: {
      profiles: string[]
      sandboxes: string[]
      tars: string[]
      templates: string[]
    }
  }>
  const shellState = states.find((item) => item.id === demo.shell)
  expect(shellState).toBeDefined()
  expect(Array.isArray(shellState?.changedInputs)).toBe(true)
  expect(Array.isArray(shellState?.references.templates)).toBe(true)

  // Правка исходника: форма показывает сохранённое значение
  await page
    .getByRole('row', { name: new RegExp(demo.shell) })
    .getByRole('button', { name: text.open })
    .click()
  await page.getByRole('tab', { name: text.sourceTab }).click()
  const panel = page.getByRole('complementary', { name: text.sourceTitle })
  await panel.getByRole('button', { name: text.edit }).click()
  const textarea = panel.getByLabel(text.sourceLabel)
  const original = await textarea.inputValue()
  const newTitle = `${text.copyTitle} (source)`
  await textarea.fill(original.replace(/^title:.*$/m, `title: ${newTitle}`))
  await panel.getByRole('button', { name: text.sourceSave }).click()
  await page.getByRole('tab', { name: text.generalTab }).click()
  await expect(page.getByLabel(text.titleLabel)).toHaveValue(newTitle)

  // Возврат к списку и дублирование образа: действие — в меню строки
  await page.getByRole('button', { name: text.backToList, exact: true }).click()
  await page
    .getByRole('row', { name: new RegExp(demo.shell) })
    .getByRole('button', { name: new RegExp(`^${text.more}`) })
    .click()
  await page.getByRole('menuitem', { name: text.duplicateMenu }).click()
  const dialog = page.getByRole('dialog')
  await expect(
    dialog.getByRole('heading', { name: text.duplicateTitle }),
  ).toBeVisible()
  await dialog.getByLabel(text.idLabel).fill(text.copyId)
  await dialog.getByLabel(text.titleField).fill(text.copyTitle)
  await dialog.getByRole('button', { name: text.duplicate }).click()
  await expect(dialog).toHaveCount(0)
  await expect(
    page.getByRole('row', { name: new RegExp(text.copyId) }),
  ).toBeVisible()

  // Копия открывается в редакторе: у неё нет ни шаблона, ни тара (T-3.11.10)
  await page
    .getByRole('row', { name: new RegExp(text.copyId) })
    .getByRole('button', { name: text.open })
    .click()
  await expect(
    page.getByText(`images/${text.copyId}.yaml`, { exact: true }),
  ).toBeVisible()
  await page.getByRole('tab', { name: text.lifecycleTab }).click()
  await expect(page.getByText(text.templateAbsent)).toBeVisible()
  await expect(page.getByText(text.tarAbsent)).toBeVisible()
  await page.getByRole('button', { name: text.backToList, exact: true }).click()

  // Удаление копии: ввод идентификатора и исчезновение строки
  await page
    .getByRole('row', { name: new RegExp(text.copyId) })
    .getByRole('button', { name: new RegExp(`^${text.more}`) })
    .click()
  await page.getByRole('menuitem', { name: text.removeMenu }).click()
  const deleteDialog = page.getByRole('dialog')
  await expect(
    deleteDialog.getByRole('heading', { name: text.removeTitle }),
  ).toBeVisible()
  await deleteDialog.getByLabel(text.nameLabel).fill(text.copyId)
  await deleteDialog.getByRole('button', { name: text.remove }).click()
  await expect(deleteDialog).toHaveCount(0)
  await expect(
    page.getByRole('row', { name: new RegExp(text.copyId) }),
  ).toHaveCount(0)
})
