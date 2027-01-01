import { expect, test } from '@playwright/test'

// Запуски на настоящем ядре в демо-режиме (SC-02, SC-04, T-2.4.3/2.4.4):
// пустой список, создание и правка профиля, карточка на обзоре и запуск без
// sbx — уведомление system.no_sbx (ответ маршрута запуска имитируется 503).

import { labelRe, lang, skipWithoutCore } from './helpers'

skipWithoutCore(test)

const TEXT = {
  ru: {
    runs: 'Профили запуска',
    empty: 'Профилей запуска пока нет',
    create: 'Создать профиль',
    newTitle: 'Новый профиль запуска',
    id: 'Идентификатор',
    title: 'Название',
    image: 'Образ',
    primaryFolder: 'Основная папка',
    extra: 'Дополнительно — необязательно',
    passwordHint: /общая настройка приложения/,
    save: 'Сохранить',
    edit: 'Изменить',
    editTitle: /Профиль: /,
    passwordTitle: 'Пароль сервера',
    titleValue: 'E2E профиль',
    titleUpdated: 'E2E профиль (изменён)',
    launch: 'Запустить',
    notCreated: 'не создана',
    overview: 'Обзор',
    overviewCard: 'E2E профиль (изменён)',
    noSbxTitle: 'Профиль не запущен',
    noSbxText: /Клиент sbx недоступен/,
    back: 'Назад',
  },
  en: {
    runs: 'Launch profiles',
    empty: 'No launch profiles yet',
    create: 'Create profile',
    newTitle: 'New launch profile',
    id: 'Identifier',
    title: 'Title',
    image: 'Image',
    primaryFolder: 'Primary folder',
    extra: 'Extra — optional',
    passwordHint: /application-wide setting/,
    save: 'Save',
    edit: 'Edit',
    editTitle: /Profile: /,
    passwordTitle: 'Server password',
    titleValue: 'E2E profile',
    titleUpdated: 'E2E profile (edited)',
    launch: 'Launch',
    notCreated: 'not created',
    overview: 'Overview',
    overviewCard: 'E2E profile (edited)',
    noSbxTitle: 'Profile was not launched',
    noSbxText: /The sbx client is unavailable/,
    back: 'Back',
  },
} as const

function text() {
  return TEXT[lang()]
}

test('список профилей, создание, правка, обзор и запуск без sbx', async ({
  page,
}) => {
  const t = text()
  const profileTitle = t.titleValue
  const updatedTitle = t.titleUpdated

  // Пустой список профилей на новом ядре
  await page.goto('/runs')
  await expect(
    page.getByRole('heading', { name: t.runs, level: 1 }),
  ).toBeVisible()
  await expect(page.getByText(t.empty)).toBeVisible()

  // Создание профиля: все поля формы, имя библиотеки и образ из демо-библиотеки
  await page.getByRole('button', { name: t.create }).first().click()
  await expect(page.getByRole('heading', { name: t.newTitle })).toBeVisible()
  await page.getByLabel(t.id, { exact: true }).fill('e2e-profile')
  await page.getByLabel(t.title, { exact: true }).fill(profileTitle)
  await page.getByLabel(labelRe(t.image)).selectOption('demo-shell')
  await page.getByLabel(t.primaryFolder, { exact: true }).fill('C:/work/e2e')
  // Место хранения пароля — настройка приложения (T-3.11.14): форма его не
  // выбирает, только называет и ведёт в настройки; блок — в «Дополнительно»
  await page.getByText(t.extra).click()
  await expect(page.getByText(t.passwordHint)).toBeVisible()
  await page.getByRole('button', { name: t.save, exact: true }).click()

  // Сохранение не уводит со страницы: профиль открыт по своему адресу
  await expect(page).toHaveURL(/\/runs\/e2e-profile$/)
  await page.goto('/runs')
  const card = page.locator(
    '[data-testid="profile-card"][data-profile-id="e2e-profile"]',
  )
  await expect(card).toBeVisible()
  await expect(card).toContainText(profileTitle)
  await expect(card).toContainText(t.notCreated)
  await expect(card).toContainText('C:/work/e2e')

  // Правка профиля: страница с блоком пароля, изменение названия
  await card.getByRole('button', { name: t.edit }).click()
  await expect(page).toHaveURL(/\/runs\/e2e-profile$/)
  await expect(page.getByRole('heading', { name: t.editTitle })).toBeVisible()
  await expect(
    page.getByRole('heading', { name: t.passwordTitle }),
  ).toBeVisible()
  await page.getByLabel(t.title, { exact: true }).fill(updatedTitle)
  await page.getByRole('button', { name: t.save, exact: true }).click()
  // Правка остаётся на форме профиля и показывает «Сохранено»
  await expect(page).toHaveURL(/\/runs\/e2e-profile$/)
  await expect(page.getByText(/^(Сохранено|Saved)$/)).toBeVisible()
  await page.goto('/runs')
  await expect(card).toContainText(updatedTitle)

  // Обзор: карточка профиля в блоке «Запуски»
  await page.goto('/')
  await expect(
    page.getByRole('heading', { name: t.overview, level: 1 }),
  ).toBeVisible()
  const overviewRuns = page.getByTestId('overview-runs')
  await expect(overviewRuns).toBeVisible()
  const overviewCard = overviewRuns.locator(
    '[data-testid="overview-profile"][data-profile-id="e2e-profile"]',
  )
  await expect(overviewCard).toBeVisible()
  await expect(overviewCard).toContainText(updatedTitle)
  await expect(overviewCard).toContainText(t.notCreated)

  // Запуск без sbx: маршрут запуска отвечает 503 system.no_sbx — уведомление
  await page.route('**/api/v1/profiles/e2e-profile/launch', (route) =>
    route.fulfill({
      status: 503,
      contentType: 'application/json',
      body: JSON.stringify({
        error: {
          code: 'system.no_sbx',
          params: {},
          technical: 'sbx client is unavailable',
          details: [],
          hints: [],
          output: '',
        },
      }),
    }),
  )
  await page.goto('/runs')
  const cardAgain = page.locator(
    '[data-testid="profile-card"][data-profile-id="e2e-profile"]',
  )
  await expect(cardAgain).toBeVisible()
  await cardAgain.getByRole('button', { name: t.launch }).click()
  const notice = page.locator('[data-error-code="system.no_sbx"]')
  await expect(notice).toBeVisible()
  await expect(notice).toContainText(t.noSbxTitle)
  await expect(notice).toContainText(t.noSbxText)
})
