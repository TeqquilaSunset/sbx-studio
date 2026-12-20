import { expect, test } from '@playwright/test'

// Мастер первого запуска на настоящем ядре в демо-режиме (SC-23,
// T-2.1.2, FR-ONB-01): мастер открывается по адресу /onboarding, шаги
// перечислены по порядку, «Пропустить» двигает вперёд, «Завершить»
// возвращает на обзор. Языки прохода ru и en.

import { lang, skipWithoutCore } from './helpers'

// Режим-заглушка собирает весь каталог e2e: без ядра сценарий пропускается
skipWithoutCore(test)

const STRINGS = {
  ru: {
    title: 'Мастер первого запуска',
    stepsLabel: 'Шаги мастера',
    steps: {
      sbx: 'Проверка sbx',
      install: 'Установка',
      login: 'Вход в Docker',
      ssh: 'SSH-доступ к песочницам',
      policy: 'Сетевая политика',
      telemetry: 'Телеметрия',
      library: 'Библиотека образов',
      image: 'Первый образ',
      key: 'Ключ модели',
      profile: 'Первый профиль запуска',
    },
    skip: 'Пропустить шаг',
    finish: 'Завершить',
    overview: 'Обзор',
    skipped: 'пропущен',
  },
  en: {
    title: 'First-run wizard',
    stepsLabel: 'Wizard steps',
    steps: {
      sbx: 'sbx check',
      install: 'Installation',
      login: 'Docker sign-in',
      ssh: 'SSH access to sandboxes',
      policy: 'Network policy',
      telemetry: 'Telemetry',
      library: 'Image library',
      image: 'First image',
      key: 'Model key',
      profile: 'First launch profile',
    },
    skip: 'Skip step',
    finish: 'Finish',
    overview: 'Overview',
    skipped: 'skipped',
  },
} as const

test('мастер первого запуска: шаги, пропуск, завершение', async ({ page }) => {
  const strings = STRINGS[lang()]

  await page.goto('/onboarding')
  await expect(page.getByRole('heading', { name: strings.title })).toBeVisible()

  // Слева шаги по порядку и статусы
  const nav = page.getByRole('navigation', { name: strings.stepsLabel })
  await expect(nav).toBeVisible()
  const stepButtons = nav.locator('[data-step-id]')
  // Девять шагов мастера и необязательный «Ключ модели» (FR-ONB-09) после образа
  await expect(stepButtons).toHaveCount(10)
  for (const [id, label] of Object.entries(strings.steps)) {
    await expect(nav.locator(`[data-step-id="${id}"]`)).toContainText(label)
  }
  await expect(nav.locator('[data-step-id="sbx"]')).toHaveAttribute(
    'aria-current',
    'step',
  )

  // «Пропустить шаг» отмечает шаг пропущенным и двигает вперёд
  await page.getByRole('button', { name: strings.skip }).click()
  await expect(nav.locator('[data-step-id="sbx"]')).toHaveAttribute(
    'data-status',
    'skipped',
  )
  await expect(nav.locator('[data-step-id="sbx"]')).toContainText(
    strings.skipped,
  )
  await expect(nav.locator('[data-step-id="install"]')).toHaveAttribute(
    'aria-current',
    'step',
  )
  await expect(
    page.getByRole('heading', { name: strings.steps.install }),
  ).toBeVisible()

  // «Завершить» завершает мастер и возвращает на обзор
  await page.getByRole('button', { name: strings.finish }).click()
  await expect(page).toHaveURL(new RegExp('/$'))
  await expect(
    page.getByRole('heading', { name: strings.overview }),
  ).toBeVisible()
})
