import { expect, test } from '@playwright/test'

// Сценарий 1 демонстрации (9.3.1): вход по адресу с билетом без действий
// пользователя. Один раз на проход (E2E_LANG): билет меняется на cookie,
// фрагмент стирается из адреса, обзор открывается без перезагрузки страницы;
// язык прохода сохраняется в настройках ядра и попадает в storageState.

import {
  baseUrl,
  lang,
  openWithTicket,
  patchSettings,
  t,
  skipWithoutCore,
} from './helpers'

// Режим-заглушка собирает весь каталог e2e: без ядра сценарий пропускается
skipWithoutCore(test)

test('вход по адресу с билетом: cookie ставится, обзор открывается сам', async ({
  page,
}) => {
  await openWithTicket(page)

  // Фрагмент с билетом стёрт из адреса (10.4.1)
  expect(await page.evaluate(() => window.location.hash)).not.toContain('t=')

  // Cookie сеанса — HttpOnly (NFR-SEC-02)
  const cookies = await page.context().cookies()
  const cookie = cookies.find((item) => item.name === 'sbx_studio_session')
  expect(cookie, 'session cookie set').toBeDefined()
  expect(cookie?.httpOnly).toBe(true)

  // Обзор открылся без действий пользователя; «Нет входа» не показывалось.
  // Свежее ядро всегда по-русски (настройки по умолчанию), поэтому до
  // смены языка экран ждём по русской подписи
  await expect(
    page.getByRole('heading', {
      name: lang() === 'ru' ? t('overview') : 'Обзор',
    }),
  ).toBeVisible()
  await expect(page.getByText('Нет входа')).toHaveCount(0)

  // Язык прохода — в настройках ядра (применится после перезагрузки)
  await patchSettings(page.request, { language: lang() })
  await page.goto(`${baseUrl()}/settings`)
  await expect(page.getByRole('heading', { name: t('settings') })).toBeVisible()
  await expect(page.locator('html')).toHaveAttribute('lang', lang())

  // Сеанс (cookie) сохраняется для остальных проектов прохода: новых
  // обменов билета больше не будет (лимит ядра — 10 в минуту)
  await page.context().storageState({
    path: process.env.SBX_E2E_STORAGE_STATE,
  })
})
