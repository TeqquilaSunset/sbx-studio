import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { expect, test } from '@playwright/test'

// «Доктор» (SC-18, T-2.1.10, T-2.1.11, FR-DIA-01..02): экран открывается по
// /diagnostics, строки проверок таблицы 6.6 на месте, счётчики отчёта
// sbx diagnose совпадают с записью fixtures/sbx/diagnose.json, «Проверить
// снова» запускает полную проверку ядра. Уровень журнала демона с T-3.11.11
// меняется в «Настройках sbx» (SC-22) — там же проверяется карточка.

import { lang, skipWithoutCore, t } from './helpers'

// Режим-заглушка собирает весь каталог e2e: без ядра сценарий пропускается
skipWithoutCore(test)

const FIXTURES = resolve(process.cwd(), '..', 'fixtures', 'sbx')

interface DiagnoseRecord {
  checks: Array<{ id: string; name: string; status: string }>
  summary: { pass: number; warn: number; fail: number; skip: number }
}

function diagnoseRecord(): DiagnoseRecord {
  const fixture = JSON.parse(
    readFileSync(resolve(FIXTURES, 'diagnose.json'), 'utf8'),
  ) as { stdout: string }
  return JSON.parse(fixture.stdout) as DiagnoseRecord
}

function countsText(record: DiagnoseRecord): string {
  const { pass, warn, fail, skip } = record.summary
  return lang() === 'en'
    ? `passed ${pass} · warnings ${warn} · failures ${fail} · skipped ${skip}`
    : `пройдено ${pass} · предупреждений ${warn} · сбоев ${fail} · пропущено ${skip}`
}

test('доктор: проверки на месте, отчёт diagnose совпадает с записью', async ({
  page,
}) => {
  const record = diagnoseRecord()
  await page.goto('/diagnostics')
  await expect(
    page.getByRole('heading', { name: t('diagnostics') }),
  ).toBeVisible()

  // Строки проверок таблицы 6.6: 23 строки на странице (проблемы — в открытом
  // списке, «не проверялось» и «в норме» — в свёрнутых блоках)
  const checks = page.getByTestId('health-checks')
  await expect(checks).toBeVisible()
  await expect(page.locator('[data-check-id]')).toHaveCount(23)
  for (const testId of ['health-skipped', 'health-ok']) {
    const details = page.getByTestId(testId)
    if ((await details.count()) > 0) {
      await details.locator('summary').first().click()
    }
  }
  await expect(page.locator('[data-check-id="sbx-path"]')).toContainText(
    t('checkSbxPath'),
  )
  await expect(page.locator('[data-check-id="builder"]')).toContainText(
    t('checkBuilder'),
  )
  await expect(page.locator('[data-check-id="approvals"]')).toContainText(
    t('checkApprovals'),
  )

  // Сводка сворачиваемого отчёта sbx diagnose — числа из записи
  const report = page.getByTestId('diagnose-report')
  await expect(report).toContainText(t('diagnoseReport'))
  await expect(
    report.getByText(countsText(record), { exact: true }),
  ).toBeVisible()
  await report.locator('summary').click()
  const table = report.getByTestId('diagnose-table')
  await expect(table.locator('tbody tr')).toHaveCount(record.checks.length)
  await expect(
    table.getByText(record.checks[0]?.name ?? '', { exact: true }),
  ).toBeVisible()

  // «Проверить снова» запускает полную проверку (POST /system/health/refresh)
  const [response] = await Promise.all([
    page.waitForResponse(
      (res) =>
        res.url().includes('/api/v1/system/health/refresh') &&
        res.request().method() === 'POST',
    ),
    page
      .getByRole('button', { name: t('checkAgain') })
      .first()
      .click(),
  ])
  expect(response.status()).toBe(200)
  const refreshed = (await response.json()) as { cached: boolean }
  expect(refreshed.cached).toBe(false)
  await expect(page.locator('[data-check-id]')).toHaveCount(23)
})

test('уровень журнала демона: карточка в «Настройках sbx», на «Докторе» её нет', async ({
  page,
}) => {
  const ru = lang() === 'ru'

  await page.goto('/diagnostics')
  await expect(page.getByTestId('health-checks')).toBeVisible()
  // Карточка «Журнал демона» переехала в «Настройки sbx» (T-3.11.11)
  await expect(page.getByTestId('log-level-card')).toHaveCount(0)

  // В «Настройках sbx» карточка на месте: уровни читаются (в демо —
  // модельные), применение скрыто; оговорка демо-режима одна — над разделами
  await page.goto('/settings/sbx')
  await expect(page.getByTestId('sbx-settings-demo-note')).toContainText(
    ru ? /Демо-режим: таблицу и карточки/ : /Demo mode: the table and cards/,
  )
  const card = page.getByTestId('log-level-card')
  await expect(card).toBeVisible()
  await expect(
    card.getByText(ru ? 'Общий журнал' : 'General log'),
  ).toBeVisible()
  await expect(card.getByText(ru ? 'Журнал прокси' : 'Proxy log')).toBeVisible()
  await expect(card.getByText(/демо-режим|demo mode/i)).toHaveCount(0)
  await expect(
    card.getByRole('button', { name: ru ? 'Применить' : 'Apply' }),
  ).toHaveCount(0)
})
