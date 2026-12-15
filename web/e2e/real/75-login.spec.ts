import { expect, test } from '@playwright/test'

// Вход в Docker на настоящем ядре в демо-режиме (FR-ONB-04, T-2.1.5):
// страница входа открывается, после старта в терминале идут строки записи,
// появляется ссылка на страницу входа, а демо-запись diagnose завершает вход
// статусом «Авторизован». Языки прохода ru и en.

import { lang, skipWithoutCore } from './helpers'

// Режим-заглушка собирает весь каталог e2e: без ядра сценарий пропускается
skipWithoutCore(test)

const STRINGS = {
  ru: {
    title: 'Вход в Docker',
    widgetLabel: 'Терминал входа',
    none: 'Нет авторизации',
    start: 'Начать вход',
    cancel: 'Отменить',
    openAuthPage: 'Открыть страницу входа',
    authenticated: 'Авторизован',
    prompt: /Your browser will now be opened to:/,
    waiting: /Waiting for authentication\.\.\./,
  },
  en: {
    title: 'Docker sign-in',
    widgetLabel: 'Sign-in terminal',
    none: 'Not authorized',
    start: 'Start sign-in',
    cancel: 'Cancel',
    openAuthPage: 'Open sign-in page',
    authenticated: 'Signed in',
    prompt: /Your browser will now be opened to:/,
    waiting: /Waiting for authentication\.\.\./,
  },
} as const

const AUTH_URL = 'https://login.docker.com/activate?user_code=XXXX-XXXX'

test('вход в Docker: терминал, ссылка входа и статус «Авторизован»', async ({
  page,
}) => {
  const strings = STRINGS[lang()]

  await page.goto('/login')
  await expect(page.getByRole('heading', { name: strings.title })).toBeVisible()
  const widget = page.getByRole('region', { name: strings.widgetLabel })
  // Статусы — точным совпадением: строка транскрипта «You are signed in …»
  // на английском содержит те же слова, что и подпись статуса
  await expect(widget.getByText(strings.none, { exact: true })).toBeVisible()

  await widget.getByRole('button', { name: strings.start }).click()

  // Строки демо-транскрипта идут в терминал
  await expect(widget.getByText(strings.prompt)).toBeVisible()
  await expect(widget.getByText(strings.waiting)).toBeVisible()

  // Ссылка входа — обычная ссылка в новой вкладке без утечки referrer
  const link = widget.getByRole('link', { name: strings.openAuthPage })
  await expect(link).toBeVisible()
  await expect(link).toHaveAttribute('href', AUTH_URL)
  await expect(link).toHaveAttribute('target', '_blank')
  await expect(link).toHaveAttribute('rel', 'noopener noreferrer')
  await expect(widget.getByText(AUTH_URL)).toBeVisible()
  await expect(
    widget.getByRole('button', { name: strings.cancel }),
  ).toBeVisible()

  // Демо-запись diagnose говорит authenticated — статус становится «Авторизован»
  await expect(
    widget.getByText(strings.authenticated, { exact: true }),
  ).toBeVisible({
    timeout: 15_000,
  })
  await expect(
    widget.getByRole('button', { name: strings.cancel }),
  ).toHaveCount(0)
})
