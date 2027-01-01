import { expect, test } from '@playwright/test'

// Профили на настоящем ядре в демо-режиме (FR-PRF-11, FR-PRF-12):
// дублирование, экспорт в sbxenv.yaml, экспорт файла профиля и импорт с
// предупреждениями об отсутствующих библиотеке и образе.

import { labelRe, lang, skipWithoutCore } from './helpers'

skipWithoutCore(test)

const TEXT = {
  ru: {
    runs: 'Профили запуска',
    create: 'Создать профиль',
    newTitle: 'Новый профиль запуска',
    id: 'Идентификатор',
    title: 'Название',
    image: 'Образ',
    primaryFolder: 'Основная папка',
    save: 'Сохранить',
    more: 'Ещё',
    duplicate: 'Дублировать…',
    duplicateConfirm: 'Дублировать',
    duplicateTitle: /Дублировать профиль/,
    newId: 'Новый идентификатор',
    newTitleLabel: 'Название',
    exportSbxenv: 'Файл окружения sbxenv.yaml',
    sbxenvTitle: 'Экспорт в sbxenv.yaml',
    limitations: 'Что файл не передаёт',
    download: 'Скачать файл',
    exportProfile: 'Файл профиля',
    importButton: 'Импорт профиля',
    fileLabel: 'Файл профиля',
    profileTitle: 'Экспорт E2E',
    copyId: 'e2e-export-copy',
    copyTitle: 'Копия экспорта',
    importedId: 'e2e-imported',
    warningsTitle: 'Профиль импортирован с предупреждениями',
    libraryWarning: /Библиотека «Чужая библиотека»/,
    imageWarning: /Образ «no-such-image»/,
  },
  en: {
    runs: 'Launch profiles',
    create: 'Create profile',
    newTitle: 'New launch profile',
    id: 'Identifier',
    title: 'Title',
    image: 'Image',
    primaryFolder: 'Primary folder',
    save: 'Save',
    more: 'More',
    duplicate: 'Duplicate…',
    duplicateConfirm: 'Duplicate',
    duplicateTitle: /Duplicate profile/,
    newId: 'New identifier',
    newTitleLabel: 'Title',
    exportSbxenv: 'Environment file sbxenv.yaml',
    sbxenvTitle: 'Export to sbxenv.yaml',
    limitations: 'What the file does not transfer',
    download: 'Download file',
    exportProfile: 'Profile file',
    importButton: 'Import profile',
    fileLabel: 'Profile file',
    profileTitle: 'E2E export',
    copyId: 'e2e-export-copy',
    copyTitle: 'Export copy',
    importedId: 'e2e-imported',
    warningsTitle: 'Profile imported with warnings',
    libraryWarning: /Library “Чужая библиотека”/,
    imageWarning: /Image “no-such-image”/,
  },
} as const

test('дублирование, экспорт в sbxenv.yaml, экспорт и импорт файла профиля', async ({
  page,
}) => {
  const t = TEXT[lang()]

  await page.goto('/runs')
  await expect(
    page.getByRole('heading', { name: t.runs, level: 1 }),
  ).toBeVisible()
  await page.getByRole('button', { name: t.create }).first().click()
  await expect(page.getByRole('heading', { name: t.newTitle })).toBeVisible()
  await page.getByLabel(t.id, { exact: true }).fill('e2e-export')
  await page.getByLabel(t.title, { exact: true }).fill(t.profileTitle)
  await page.getByLabel(labelRe(t.image)).selectOption('demo-shell')
  await page
    .getByLabel(t.primaryFolder, { exact: true })
    .fill('C:/work/e2e-export')
  await page.getByRole('button', { name: t.save, exact: true }).click()
  // Сохранение остаётся на странице профиля (T-3.14.25), в список — по меню
  await expect(page).toHaveURL(/\/runs\/e2e-export$/)
  await page.goto('/runs')

  const card = page.locator(
    '[data-testid="profile-card"][data-profile-id="e2e-export"]',
  )
  await expect(card).toBeVisible()

  // Дублирование: новый идентификатор и заголовок, песочница не копируется
  await card.getByRole('button', { name: t.more }).click()
  await card.getByRole('menuitem', { name: t.duplicate }).click()
  const duplicateDialog = page.getByRole('dialog', { name: t.duplicateTitle })
  await expect(duplicateDialog).toBeVisible()
  await duplicateDialog.getByLabel(t.newId, { exact: true }).fill(t.copyId)
  await duplicateDialog
    .getByLabel(t.newTitleLabel, { exact: true })
    .fill(t.copyTitle)
  await duplicateDialog
    .getByRole('button', { name: t.duplicateConfirm })
    .click()
  const copyCard = page.locator(
    `[data-testid="profile-card"][data-profile-id="${t.copyId}"]`,
  )
  await expect(copyCard).toBeVisible()
  await expect(copyCard).toContainText(t.copyTitle)

  // Экспорт в sbxenv.yaml: ограничения показаны, файл скачивается
  await card.getByRole('button', { name: t.more }).click()
  await card.getByRole('menuitem', { name: t.exportSbxenv }).click()
  const sbxenvDialog = page.getByRole('dialog', { name: t.sbxenvTitle })
  await expect(sbxenvDialog).toBeVisible()
  await expect(
    sbxenvDialog.getByText(t.limitations, { exact: true }),
  ).toBeVisible()
  const sbxenvDownloadPromise = page.waitForEvent('download')
  await sbxenvDialog.getByRole('button', { name: t.download }).click()
  const sbxenvDownload = await sbxenvDownloadPromise
  expect(sbxenvDownload.suggestedFilename()).toBe('sbxenv.yaml')
  await sbxenvDialog.getByRole('button', { name: /Отмена|Cancel/ }).click()

  // Экспорт профиля файлом
  const profileDownloadPromise = page.waitForEvent('download')
  await card.getByRole('button', { name: t.more }).click()
  await card.getByRole('menuitem', { name: t.exportProfile }).click()
  const profileDownload = await profileDownloadPromise
  expect(profileDownload.suggestedFilename()).toBe('e2e-export.sbxprofile.json')

  // Импорт: документ с отсутствующими библиотекой и образом даёт предупреждения
  const document = await page.request
    .get('/api/v1/profiles/e2e-export/export')
    .then((response) => response.json())
  const warned = {
    ...document,
    library: { id: 'lib-deadbeef', name: 'Чужая библиотека' },
    profile: {
      ...document.profile,
      id: t.importedId,
      title: 'Импорт E2E',
      image: 'no-such-image',
    },
  }
  await page.getByLabel(t.fileLabel).setInputFiles({
    name: 'imported.sbxprofile.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(warned)),
  })
  await expect(page).toHaveURL(new RegExp(`/runs/${t.importedId}$`))
  await expect(page.getByText(t.warningsTitle)).toBeVisible()
  await expect(page.getByText(t.libraryWarning)).toBeVisible()
  await expect(page.getByText(t.imageWarning)).toBeVisible()
})
