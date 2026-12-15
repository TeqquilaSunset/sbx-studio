import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { expect, test } from '@playwright/test'

// Журнал демона (SC-19, T-2.1.12, FR-DIA-03): страница открывается по
// /diagnostics/logs, строки из записи daemon-logs.json на месте, текстовый
// фильтр сужает список, пауза переключается.

import { lang, skipWithoutCore } from './helpers'

// Режим-заглушка собирает весь каталог e2e: без ядра сценарий пропускается
skipWithoutCore(test)

const FIXTURES = resolve(process.cwd(), '..', 'fixtures', 'sbx')

function fixtureLines(): string[] {
  const fixture = JSON.parse(
    readFileSync(resolve(FIXTURES, 'daemon-logs.json'), 'utf8'),
  ) as { stdout: string }
  return fixture.stdout.split(/\r?\n/).filter((line) => line.trim() !== '')
}

const strings =
  lang() === 'en'
    ? {
        title: 'Daemon log',
        filterAria: 'Filter daemon log lines by text',
        pause: 'Pause',
        resume: 'Resume',
        shownOf: (shown: number, total: number) => `Shown ${shown} of ${total}`,
      }
    : {
        title: 'Журнал демона',
        filterAria: 'Фильтр строк журнала демона по тексту',
        pause: 'Пауза',
        resume: 'Продолжить',
        shownOf: (shown: number, total: number) =>
          `Показано ${shown} из ${total}`,
      }

test('журнал демона: строки записи, фильтр по тексту и пауза', async ({
  page,
}) => {
  const lines = fixtureLines()
  const total = lines.length
  const settings = lines.filter((line) => line.includes('/daemon/settings'))
  expect(settings.length).toBeGreaterThan(0)

  await page.goto('/diagnostics/logs')
  await expect(page.getByRole('heading', { name: strings.title })).toBeVisible()

  const count = page.getByTestId('daemon-log-count')
  await expect(count).toHaveText(strings.shownOf(total, total))

  // Строки из записи показаны; первая — запрос /daemon/health
  const rows = page.locator('[data-log-row]')
  await expect(rows.first()).toContainText('"uri":"/daemon/health"')
  await expect(rows.first()).toHaveAttribute('data-line-no', '1')

  // Текстовый фильтр сужает список до строк /daemon/settings
  const filter = page.getByRole('searchbox', { name: strings.filterAria })
  await filter.fill('/daemon/settings')
  await expect(count).toHaveText(strings.shownOf(settings.length, total))
  await expect(rows.first()).toContainText('/daemon/settings')
  await expect(page.locator('mark').first()).toContainText('/daemon/settings')

  // Сброс фильтра возвращает все строки
  await filter.fill('')
  await expect(count).toHaveText(strings.shownOf(total, total))

  // Пауза переключается: подпись кнопки меняется «Пауза» ↔ «Продолжить»
  const pause = page.getByTestId('daemon-log-pause')
  await expect(pause).toHaveText(strings.pause)
  await pause.click()
  await expect(pause).toHaveText(strings.resume)
  await expect(pause).toHaveAttribute('aria-pressed', 'true')
  await pause.click()
  await expect(pause).toHaveText(strings.pause)
  await expect(pause).toHaveAttribute('aria-pressed', 'false')
})
