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
    next: 'Далее',
    finish: 'Завершить',
    overview: 'Обзор',
    done: 'выполнен',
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
    next: 'Next',
    finish: 'Finish',
    overview: 'Overview',
    done: 'done',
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

  // «Пропустить шаг» двигает вперёд; цвет шага решает результат: sbx найден,
  // поэтому пропущенный шаг показан выполненным, а не пропущенным
  await page.getByRole('button', { name: strings.skip }).click()
  await expect(nav.locator('[data-step-id="sbx"]')).toHaveAttribute(
    'data-status',
    'done',
  )
  await expect(nav.locator('[data-step-id="sbx"]')).toContainText(strings.done)
  await expect(nav.locator('[data-step-id="install"]')).toHaveAttribute(
    'aria-current',
    'step',
  )
  await expect(
    page.getByRole('heading', { name: strings.steps.install }),
  ).toBeVisible()

  // Кнопки шага сгруппированы слева, у текста шага: «Далее», «Пропустить
  // шаг», «Завершить». Окно сценария — 1280 px: колонка шага начинается
  // после перечня шагов и ограничена 680 px, ряд не доходит до правого края
  const next = await page
    .getByRole('button', { name: strings.next })
    .boundingBox()
  const skip = await page
    .getByRole('button', { name: strings.skip })
    .boundingBox()
  const finish = await page
    .getByRole('button', { name: strings.finish })
    .boundingBox()
  expect(next && skip && finish).not.toBeNull()
  expect(next!.x).toBeGreaterThan(500)
  expect(next!.x).toBeLessThan(600)
  expect(skip!.x).toBeGreaterThan(next!.x)
  expect(finish!.x).toBeGreaterThan(skip!.x)
  expect(finish!.x + finish!.width).toBeLessThan(1000)

  // «Завершить» завершает мастер и возвращает на обзор
  await page.getByRole('button', { name: strings.finish }).click()
  await expect(page).toHaveURL(new RegExp('/$'))
  await expect(
    page.getByRole('heading', { name: strings.overview }),
  ).toBeVisible()
})
