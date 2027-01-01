import { expect, test } from '@playwright/test'

// Образы на настоящем ядре (9.3.1, п. 3–4): открыть, изменить, сохранить;
// «Проверить» — у сломанного образа ошибки; «Предпросмотр рендера» дважды —
// второй раз «изменений нет» (детерминированный рендер, 10.12).

import {
  baseUrl,
  demo,
  lang,
  markNoReload,
  noReloadKept,
  t,
  skipWithoutCore,
} from './helpers'

// Режим-заглушка собирает весь каталог e2e: без ядра сценарий пропускается
skipWithoutCore(test)

// Вкладка «Переменные» редактора образа — единственный редактор поля env
// (FR-ENV-01, 10.62); редактора на «Окружении» больше нет
const ENV_STRINGS = {
  ru: {
    envTab: 'Переменные',
    pasteLabel: 'Вставка строк KEY=VALUE',
    addLines: 'Добавить строки',
    nameRow: (number: number) => `Имя переменной, строка ${number}`,
    valueRow: (number: number) => `Значение переменной, строка ${number}`,
  },
  en: {
    envTab: 'Variables',
    pasteLabel: 'Paste KEY=VALUE lines',
    addLines: 'Add lines',
    nameRow: (number: number) => `Variable name, row ${number}`,
    valueRow: (number: number) => `Variable value, row ${number}`,
  },
} as const

// Вкладка «Шаблон и тар» (T-3.11.10, FR-IMG-09): состояние шаблона и тара
// сохранённого образа; в демо-режиме меняющие действия скрыты с пояснением
const LIFECYCLE_STRINGS = {
  ru: {
    tab: 'Шаблон и тар',
    templateAbsent: 'Шаблона в хранилище sbx нет',
    tarAbsent: 'Тара нет',
    demoHint: /Демо-режим: удаление шаблона и действия с таром/,
    deleteTemplate: 'Удалить шаблон',
    exportTar: 'Экспортировать в тар…',
    copyTar: 'Копировать в папку…',
    publishTar: 'Опубликовать на GitHub…',
  },
  en: {
    tab: 'Template and tar',
    templateAbsent: 'No template in the sbx store',
    tarAbsent: 'No tarball',
    demoHint: /Demo mode: template removal and tarball actions/,
    deleteTemplate: 'Delete template',
    exportTar: 'Export to tarball…',
    copyTar: 'Copy to folder…',
    publishTar: 'Publish to GitHub…',
  },
} as const

async function openImage(
  page: import('@playwright/test').Page,
  id: string,
): Promise<void> {
  await page.goto('/images')
  await expect(page.getByRole('heading', { name: t('images') })).toBeVisible()
  await page
    .getByRole('row', { name: new RegExp(id) })
    .getByRole('button', { name: t('open') })
    .click()
  await expect(
    page.getByText(`images/${id}.yaml`, { exact: true }),
  ).toBeVisible()
}

test('открыть образ, изменить и сохранить: форма и исходник — один документ', async ({
  page,
}) => {
  await openImage(page, demo.shell)
  await markNoReload(page)

  // Исходник — отдельная вкладка, по умолчанию открыто «Основное»
  await page.getByRole('tab', { name: t('sourceTab') }).click()
  const source = page.locator('div[role="document"]')
  await expect(source).toContainText(demo.shellTitle)

  await page.getByRole('tab', { name: t('generalTab') }).click()
  const title = page.getByLabel(t('titleLabel'))
  // Правка названия появляется в исходнике только после сохранения
  await title.fill(`${demo.shellTitle} (e2e)`)
  await page.getByRole('tab', { name: t('sourceTab') }).click()
  await expect(source).toContainText(demo.shellTitle)
  await expect(source).not.toContainText('(e2e)')
  await page.getByRole('button', { name: t('save'), exact: true }).click()
  await expect(source).toContainText(`${demo.shellTitle} (e2e)`)
  expect(await noReloadKept(page)).toBe(true)
})

test('вкладка «Переменные»: вставка KEY=VALUE сохраняется вместе с образом', async ({
  page,
}) => {
  const s = ENV_STRINGS[lang()]
  await openImage(page, demo.agentTools)
  await page.getByRole('tab', { name: s.envTab }).click()

  // Значение со знаком равенства разбирается по первому «=»
  await page.getByLabel(s.pasteLabel).fill('E2E_FLAG=one=two')
  await page.getByRole('button', { name: s.addLines }).click()
  await expect(page.getByLabel(s.nameRow(1))).toHaveValue('E2E_FLAG')
  await expect(page.getByLabel(s.valueRow(1))).toHaveValue('one=two')

  await page.getByRole('button', { name: t('save'), exact: true }).click()
  // После сохранения таблица построена из сохранённого документа
  await expect(page.getByLabel(s.nameRow(1))).toHaveValue('E2E_FLAG')
  await expect(page.getByLabel(s.valueRow(1))).toHaveValue('one=two')
})

test('вкладка «Шаблон и тар»: состояние без шаблона и тара, демо-действия скрыты', async ({
  page,
}) => {
  const s = LIFECYCLE_STRINGS[lang()]
  await openImage(page, demo.shell)
  await page.getByRole('tab', { name: s.tab }).click()

  // В демо-библиотеке у образов нет ни шаблона, ни тара
  await expect(page.getByText(s.templateAbsent)).toBeVisible()
  await expect(page.getByText(s.tarAbsent)).toBeVisible()
  await expect(page.getByText(s.demoHint)).toBeVisible()
  for (const name of [s.deleteTemplate, s.exportTar, s.copyTar, s.publishTar]) {
    await expect(page.getByRole('button', { name })).toHaveCount(0)
  }
})

test('«Проверить»: исправный образ проходит, сломанный показывает ошибки', async ({
  page,
}) => {
  await openImage(page, demo.shell)
  await page.getByRole('tab', { name: t('checksTab') }).click()
  await page.getByRole('button', { name: t('validate'), exact: true }).click()
  await expect(page.getByText(t('validateOk'))).toBeVisible()

  // Сломанный демо-образ: две намеренные ошибки, проверка падает на первой
  await openImage(page, demo.broken)
  await page.getByRole('tab', { name: t('checksTab') }).click()
  await page.getByRole('button', { name: t('validate'), exact: true }).click()
  await expect(page.getByText(t('validateFailed'))).toBeVisible()
  await expect(page.getByText(t('brokenIssue')).first()).toBeVisible()
})

test('«Предпросмотр рендера» дважды: второй раз — изменений нет', async ({
  page,
}) => {
  await openImage(page, demo.shell)
  await page.getByRole('tab', { name: t('checksTab') }).click()

  // Первый предпросмотр: файлы кита
  await page.getByRole('button', { name: t('renderPreview') }).click()
  await expect(page.getByText(t('renderFiles'))).toBeVisible({
    timeout: 60_000,
  })
  await expect(page.getByRole('button', { name: /kit\.yaml$/ })).toBeVisible()
  await expect(
    page.getByRole('button', { name: /kit\.dockerfile$/ }),
  ).toBeVisible()

  // Повторный предпросмотр без правок: ни один файл не переписан
  await page.getByRole('button', { name: t('renderPreview') }).click()
  await expect(page.getByText(t('renderUnchanged'))).toBeVisible({
    timeout: 60_000,
  })
})

test('мастер создания образа: файл создаётся, исходник и проверка проходят', async ({
  page,
}) => {
  await page.goto('/images')
  await expect(page.getByRole('heading', { name: t('images') })).toBeVisible()
  await page.getByRole('button', { name: t('createImage') }).click()
  await expect(page).toHaveURL(/\/images\/new$/)
  await expect(
    page.getByRole('heading', { name: t('wizardTitle') }),
  ).toBeVisible()

  // «Создать» — в закреплённой полосе действий внизу
  const actionBar = page.getByTestId('form-action-bar')
  await expect(
    actionBar.getByRole('button', { name: t('create'), exact: true }),
  ).toBeVisible()

  await page.getByLabel(t('fileName')).fill('e2e-wizard')
  await page.getByLabel(t('titleField')).fill('E2E wizard image')
  await page.getByLabel(t('versionLabel')).fill('1.2.3')
  const release = page.getByLabel(t('agentReleaseLabel'))
  await expect(release).toHaveValue('2.5.1')
  await release.selectOption('2.5.0')

  // Инструменты и сеть — в свёрнутом «Дополнительно»
  const extra = page.getByTestId('wizard-extra')
  await extra.getByText(t('extraTitle')).click()
  await page.getByRole('button', { name: t('toolAdd'), exact: true }).click()
  await page.getByRole('button', { name: /^Python/ }).click()
  await page.getByRole('checkbox', { name: /pypi/i }).check()

  await actionBar
    .getByRole('button', { name: t('create'), exact: true })
    .click()
  await expect(
    page.getByText('images/e2e-wizard.yaml', { exact: true }),
  ).toBeVisible()
  await page.getByRole('tab', { name: t('sourceTab') }).click()
  const source = page.locator('div[role="document"]')
  await expect(source).toContainText('E2E wizard image')
  await expect(source).toContainText('2.5.0')
  await expect(source).toContainText('python')
  await expect(source).toContainText('pypi')

  await page.getByRole('tab', { name: t('checksTab') }).click()
  await page.getByRole('button', { name: t('validate'), exact: true }).click()
  await expect(page.getByText(t('validateOk'))).toBeVisible({
    timeout: 30_000,
  })

  // Файл проходит проверку библиотеки
  const report = await page.request.post(
    `${baseUrl()}/api/v1/library/validate`,
    { headers: { 'X-Sbx-Studio': '1' } },
  )
  expect(report.ok()).toBeTruthy()
  const body = (await report.json()) as {
    issues: Array<{ file?: string | null }>
  }
  expect(
    body.issues.filter((issue) => issue.file === 'images/e2e-wizard.yaml'),
  ).toEqual([])

  await page.getByRole('button', { name: t('backToList'), exact: true }).click()
  await expect(page.getByRole('row', { name: /e2e-wizard/ })).toBeVisible()
})

test('вкладка «Инструменты»: dotnet — версия из выпусков и своя версия', async ({
  page,
}) => {
  await openImage(page, demo.agentTools)
  await page.getByRole('tab', { name: t('toolsTab') }).click()
  await expect(page.getByText(t('toolsOrderHint'))).toBeVisible()

  const version = page.getByLabel(t('toolVersionLabel'), { exact: true })
  await expect(version).toHaveValue('10.0.405')
  await expect(version.locator('option:checked')).toContainText(/10\.0\.405/)

  const custom = page.getByLabel(t('customVersionLabel'), { exact: true })
  await custom.fill('10.0.999')
  await expect(custom).toHaveValue('10.0.999')
  await expect(version).toHaveValue('')
  await custom.fill('')
  await expect(version).toHaveValue('10.0.405')

  // У python и node выбора версии нет: поле выбора одно — у dotnet
  await expect(
    page.getByLabel(t('toolVersionLabel'), { exact: true }),
  ).toHaveCount(1)
})
