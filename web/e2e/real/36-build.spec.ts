import { expect, test } from '@playwright/test'

// Сборка образа на настоящем ядре в демо-режиме (T-2.3.2/3/11, SC-10):
// demo-shell (без инструментов) — рендер быстрый, предпроверка показывает
// ассеты, «Собрать» ведёт на экран сборки, полоса шагов проходит четыре
// стадии, операция завершается, показаны проверки и готовый шаблон.

import { demo, lang, skipWithoutCore } from './helpers'

// Режим-заглушка собирает весь каталог e2e: без ядра сценарий пропускается
skipWithoutCore(test)

const STRINGS = {
  ru: {
    images: 'Образы',
    open: 'Открыть',
    checksTab: /Проверки/,
    renderPreview: 'Предпросмотр рендера',
    renderFiles: 'Файлы кита',
    preflightTitle: 'Проверка перед сборкой',
    assetsTitle: 'Ассеты',
    downloadSummary: /Будет скачано/,
    downloadEmpty: 'Ассетов нет — скачивать нечего',
    build: 'Собрать',
    headerPrefix: 'Сборка:',
    stages: {
      render: 'Рендер',
      build: 'Сборка',
      checks: 'Проверки',
      template: 'Шаблон',
    },
    done: /Готово: шаблон/,
    checksTitle: 'Проверки образа',
    passed: 'Пройдено: 8',
    skipped: 'Пропущено: 3',
    operationLog: 'Журнал операции',
  },
  en: {
    images: 'Images',
    open: 'Open',
    checksTab: /Checks/,
    renderPreview: 'Render preview',
    renderFiles: 'Kit files',
    preflightTitle: 'Pre-build check',
    assetsTitle: 'Assets',
    downloadSummary: /Will be downloaded/,
    downloadEmpty: 'No assets — nothing to download',
    build: 'Build',
    headerPrefix: 'Build:',
    stages: {
      render: 'Render',
      build: 'Build',
      checks: 'Checks',
      template: 'Template',
    },
    done: /Done: template/,
    checksTitle: 'Image checks',
    passed: 'Passed: 8',
    skipped: 'Skipped: 3',
    operationLog: 'Operation log',
  },
} as const

test('demo-shell: предпроверка, сборка из четырёх стадий, проверки и шаблон', async ({
  page,
}) => {
  const strings = STRINGS[lang()]
  const template = `docker.io/library/${demo.shell}:1.0.0`

  await page.goto('/images')
  await expect(
    page.getByRole('heading', { name: strings.images }),
  ).toBeVisible()
  await page
    .getByRole('row', { name: new RegExp(demo.shell) })
    .getByRole('button', { name: strings.open })
    .click()
  await expect(
    page.getByText(`images/${demo.shell}.yaml`, { exact: true }),
  ).toBeVisible()

  // Рендер нужен предпроверке: demo-shell без инструментов проходит быстро
  await page.getByRole('tab', { name: strings.checksTab }).click()
  await page.getByRole('button', { name: strings.renderPreview }).click()
  await expect(page.getByText(strings.renderFiles)).toBeVisible({
    timeout: 60_000,
  })

  // «Собрать» в закреплённой полосе действий: диалог предпроверки с ассетами
  const actionBar = page.getByTestId('form-action-bar')
  await actionBar
    .getByRole('button', { name: strings.build, exact: true })
    .click()
  const dialog = page.getByRole('dialog', { name: strings.preflightTitle })
  await expect(dialog).toBeVisible()
  await expect(
    dialog.getByRole('heading', { name: strings.assetsTitle }),
  ).toBeVisible()
  await expect(dialog.getByText(strings.downloadSummary)).toBeVisible()
  await expect(dialog.getByText(strings.downloadEmpty)).toBeVisible()

  // «Собрать» закрывает диалог и открывает экран сборки с операцией
  const buildButton = dialog.getByRole('button', {
    name: strings.build,
    exact: true,
  })
  await expect(buildButton).toBeEnabled()
  await buildButton.click()
  await expect(page).toHaveURL(new RegExp(`/images/${demo.shell}/build(\\?|$)`))
  await expect(
    page.getByRole('heading', {
      name: new RegExp(`^${strings.headerPrefix} .*1\\.0\\.0$`),
    }),
  ).toBeVisible()

  // Четыре стадии макета; сборка идёт, затем все стадии выполнены
  await expect(page.locator('[data-stage-id]')).toHaveCount(4)
  for (const [id, label] of Object.entries(strings.stages)) {
    await expect(page.locator(`[data-stage-id="${id}"]`)).toContainText(label)
  }
  await expect(page.locator('[data-stage-id="build"]')).toHaveAttribute(
    'data-status',
    'running',
    { timeout: 20_000 },
  )
  await expect(page.getByText(strings.done)).toContainText(template, {
    timeout: 90_000,
  })
  for (const id of Object.keys(strings.stages)) {
    await expect(page.locator(`[data-stage-id="${id}"]`)).toHaveAttribute(
      'data-status',
      'done',
    )
  }

  // Проверки образа из отчёта: одиннадцать строк, счётчики и живой журнал
  await expect(
    page.getByRole('heading', { name: strings.checksTitle }),
  ).toBeVisible()
  await expect(page.locator('[data-check-id]')).toHaveCount(11)
  await expect(
    page.locator('[data-check-id="opencode-version"]'),
  ).toContainText('opencode v2.5.1')
  await expect(page.getByText(strings.passed)).toBeVisible()
  await expect(page.getByText(strings.skipped)).toBeVisible()
  await expect(
    page.getByRole('region', { name: strings.operationLog }),
  ).toBeVisible()
})
