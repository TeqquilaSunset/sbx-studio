import { expect, test } from '@playwright/test'

// Клавиатурный проход тех же сценариев F-01…F-05 (docs/02, 2.4 без мыши,
// NFR-A11Y-01): только клавиатура через KeyboardActor — видимый фокус перед
// каждым действием, переходами через Tab и палитру, диалоги закрываются Escape.
// Действия, недоступные в демо-режиме, отмечены так же, как в мышином проходе.

import { ensureProvider, seedDotnetProfile } from './flows'
import { labelRe, skipWithoutCore, t } from './helpers'
import { KeyboardActor } from './keyboard'

skipWithoutCore(test)

test('F-01 с клавиатуры: запуск профиля, панель шагов и Escape закрывает панель', async ({
  page,
}) => {
  await seedDotnetProfile(page, 'flow1-kbd')

  await page.goto('/')
  await expect(
    page.getByRole('heading', { name: t('overview'), level: 1 }),
  ).toBeVisible()
  const actor = new KeyboardActor(page)

  // Переход в «Запуски» через палитру команд
  await actor.palette(t('navRunsLink'))
  await expect(page).toHaveURL(/\/runs$/)
  await expect(
    page.getByRole('heading', { name: t('navRuns'), level: 1 }),
  ).toBeVisible()

  // Шаг 1: «Запустить» с клавиатуры на карточке профиля
  const card = page.locator(
    '[data-testid="profile-card"][data-profile-id="flow1-kbd"]',
  )
  await expect(card).toBeVisible()
  await actor.activate(
    card.getByRole('button', { name: t('launch'), exact: true }),
  )

  const dialog = page.getByRole('dialog', {
    name: new RegExp(`^${t('launchDialogPrefix')}`),
  })
  await expect(dialog).toBeVisible()
  await expect(
    dialog.getByRole('list', { name: t('launchStepsAria') }),
  ).toBeVisible()

  // Шаги 2–3: проверка прошла, шаблон уже в хранилище, песочница недоступна
  // в демо (sbx.demo_no_record) — как в мышином проходе 90-flows-mouse.
  const checkStep = dialog.locator('[data-step-id="check"]')
  const templateStep = dialog.locator('[data-step-id="template"]')
  const sandboxStep = dialog.locator('[data-step-id="sandbox"]')
  await expect(checkStep).toHaveAttribute('data-step-status', 'succeeded')
  await expect(checkStep).toContainText(t('stepCheck'))
  await expect(templateStep).toHaveAttribute('data-step-status', 'skipped')
  await expect(templateStep).toContainText(t('templateSkipped'))
  await expect(sandboxStep).toHaveAttribute('data-step-status', 'failed', {
    timeout: 15_000,
  })
  await expect(dialog.getByText(t('launchFailedTitle'))).toBeVisible()
  await expect(dialog.getByRole('alert')).toContainText(t('demoNoRecord'))

  // Диалог закрывается Escape после завершения операции
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
})

test('F-02 с клавиатуры: Tab до раздела «Сеть», журнал отсечённых и демо-пояснение', async ({
  page,
}) => {
  await page.goto('/')
  await expect(
    page.getByRole('heading', { name: t('overview'), level: 1 }),
  ).toBeVisible()
  const actor = new KeyboardActor(page)

  // Переход между разделами: Tab до ссылки раздела и Enter
  const nav = page.getByRole('navigation', { name: 'sbx-studio' })
  const networkLink = nav.getByRole('link', { name: t('navNetwork') })
  await actor.tabTo(networkLink)
  await page.keyboard.press('Enter')
  await expect(page).toHaveURL(/\/network$/)
  await expect(
    page.getByRole('heading', { name: t('navNetwork'), level: 1 }),
  ).toBeVisible()

  // Вкладки «Сети» (T-3.12.29): Tab до активной вкладки «Группы» и стрелки
  // до вкладки «Журнал» — адрес и содержимое следуют за выбором
  const groupsTab = page.getByRole('tab', { name: t('tabGroups') })
  await actor.tabTo(groupsTab)
  await page.keyboard.press('ArrowRight')
  await expect(page).toHaveURL(/\/network\?tab=access$/)
  await page.keyboard.press('ArrowRight')
  await expect(page).toHaveURL(/\/network\?tab=log$/)
  await expect(page.getByRole('tab', { name: t('tabLog') })).toHaveAttribute(
    'aria-selected',
    'true',
  )

  const logSection = page.locator(
    'section[aria-labelledby="blocked-log-heading"]',
  )
  await expect(
    logSection.getByRole('heading', { name: t('logTitle') }),
  ).toBeVisible()
  const table = logSection.getByRole('table', { name: t('logTitle') })
  const row = table.getByRole('row', { name: /example\.com:443/ })
  await expect(row).toBeVisible()
  const cells = row.locator('td')
  await expect(cells.nth(0)).toHaveText('example.com:443')
  await expect(cells.nth(1)).toHaveText('sbxstudio-probe-net')
  await expect(cells.nth(2)).toHaveText('2')
  await expect(cells.nth(3)).not.toHaveText('—')
  await expect(cells.nth(4)).not.toHaveText('—')

  // Шаги 3–5 недоступны в демо: кнопка «Разрешить…» отключена
  await expect(logSection.getByText(t('logDemoReadOnly'))).toBeVisible()
  await expect(
    row.getByRole('button', { name: t('allowAction') }),
  ).toBeDisabled()
})

test('F-03 с клавиатуры: мастер образа, предпроверка с Escape, сборка и проверки', async ({
  page,
}) => {
  const imageId = 'flow3-kbd'
  await ensureProvider(
    page,
    'flow3-provider',
    'api.flow3.test',
    'FLOW3_API_KEY',
  )

  await page.goto('/')
  await expect(
    page.getByRole('heading', { name: t('overview'), level: 1 }),
  ).toBeVisible()
  const actor = new KeyboardActor(page)

  // Переход в «Образы» через палитру команд
  await actor.palette(t('navImages'))
  await expect(page).toHaveURL(/\/images$/)
  await expect(
    page.getByRole('heading', { name: t('navImages'), level: 1 }),
  ).toBeVisible()

  // Шаг 1: мастер создания образа целиком с клавиатуры
  await actor.activate(
    page.getByRole('button', { name: t('createImage'), exact: true }),
  )
  await expect(
    page.getByRole('heading', { name: t('wizardTitle') }),
  ).toBeVisible()

  await actor.fill(page.getByLabel(t('fileName')), imageId)
  await actor.fill(page.getByLabel(t('titleLabel')), 'F-03 образ')
  // Подпись с начала строки: «Выпуск агента» и «Порт сервера агента» не подходят
  await actor.select(page.getByLabel(labelRe(t('agentLabel'))), 'OpenCode')

  // «Дополнительно» раскрывается с клавиатуры (свёрнуто до этого)
  const extraSummary = page.locator('[data-testid="wizard-extra"] summary')
  await actor.focus(extraSummary)
  await page.keyboard.press('Enter')

  // Инструмент из меню каталога: открыть меню, Tab до пункта, Enter
  await actor.activate(
    page.getByRole('button', { name: t('toolAdd'), exact: true }),
  )
  const toolMenu = page.getByRole('group', { name: t('toolAddMenu') })
  await expect(toolMenu).toBeVisible()
  const dotnetItem = toolMenu.getByRole('button', { name: /\.NET SDK/ })
  await actor.tabTo(dotnetItem)
  await page.keyboard.press('Enter')
  await expect(toolMenu).toHaveCount(0)

  // Версия инструмента: нативный select стрелками
  const versionSelect = page
    .locator('select')
    .filter({ hasText: '10.0.405' })
    .first()
  await actor.select(versionSelect, t('toolVersionDefault'))

  const groupCheckbox = page.getByRole('checkbox', { name: /opencode/ })
  await actor.toggle(groupCheckbox)
  await expect(groupCheckbox).toBeChecked()

  await actor.fill(
    page.getByLabel(t('providerDefaultLabel'), { exact: true }),
    'flow3-provider',
  )
  const serverPort = page.getByLabel(t('serverPortLabel'))
  await actor.focus(serverPort)
  await expect(serverPort).toHaveValue('4096')

  await actor.activate(
    page.getByRole('button', { name: t('create'), exact: true }),
  )
  await expect(
    page.getByText(`images/${imageId}.yaml`, { exact: true }),
  ).toBeVisible()
  await actor.activate(page.getByRole('tab', { name: t('sourceTab') }))
  const source = page.locator('div[role="document"]')
  await expect(source).toContainText('F-03 образ')
  await expect(source).toContainText('dotnet')
  await expect(source).toContainText('10.0.405')
  await expect(source).toContainText('flow3-provider')

  // Шаг 2: проверки, рендер и «Собрать» в полосе действий (предпроверка)
  await actor.activate(page.getByRole('tab', { name: t('checksTab') }))
  await actor.activate(
    page.getByRole('button', { name: t('validate'), exact: true }),
  )
  await expect(page.getByText(t('validateOk'))).toBeVisible({
    timeout: 30_000,
  })
  await actor.activate(page.getByRole('button', { name: t('renderPreview') }))
  await expect(page.getByText(t('renderFiles'))).toBeVisible({
    timeout: 60_000,
  })
  const buildButton = page
    .getByTestId('form-action-bar')
    .getByRole('button', { name: t('build'), exact: true })
  await actor.activate(buildButton)
  const dialog = page.getByRole('dialog', { name: t('preflightTitle') })
  await expect(dialog).toBeVisible()
  const assetsTable = dialog.getByRole('table', { name: t('assetsTitle') })
  await expect(assetsTable).toBeVisible()
  await expect(assetsTable.getByRole('row').first()).toBeVisible()
  await expect(dialog.getByText(t('checksScriptLabel'))).toBeVisible()
  await expect(
    dialog.getByText(t('checksScriptPresent'), { exact: true }),
  ).toBeVisible()

  // Диалог закрывается Escape, фокус возвращается на открывшую кнопку
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  await actor.expectVisibleFocus(buildButton)

  // Шаг 3: сборка из четырёх стадий (в демо шаблон появляется после
  // имитации сборки; шаги 4–5 — проверки по строкам и готовый шаблон)
  await actor.activate(buildButton)
  const again = page.getByRole('dialog', { name: t('preflightTitle') })
  await expect(again).toBeVisible()
  const dialogBuild = again.getByRole('button', {
    name: t('build'),
    exact: true,
  })
  await expect(dialogBuild).toBeEnabled({ timeout: 20_000 })
  await actor.activate(dialogBuild)
  await expect(page).toHaveURL(new RegExp(`/images/${imageId}/build`))
  await expect(
    page.getByRole('heading', {
      name: new RegExp(`^${t('buildHeaderPrefix')}`),
    }),
  ).toBeVisible()
  await expect(page.locator('[data-stage-id]')).toHaveCount(4)
  const template = `docker.io/library/${imageId}:1.0.0`
  await expect(
    page.getByText(new RegExp(`${t('donePrefix')}.*${imageId}:1\\.0\\.0`)),
  ).toBeVisible({ timeout: 90_000 })
  for (const id of ['render', 'build', 'checks', 'template']) {
    await expect(page.locator(`[data-stage-id="${id}"]`)).toHaveAttribute(
      'data-status',
      'done',
    )
  }
  await expect(
    page.getByRole('heading', { name: t('checksTitle') }),
  ).toBeVisible()
  await expect(page.locator('[data-check-id]')).toHaveCount(11)
  await expect(page.getByText(template)).toBeVisible()
  await expect(
    page.getByRole('button', { name: t('backToImage'), exact: true }),
  ).toBeVisible()
})

test('F-04 с клавиатуры: провайдер ведёт к ключам, форма добавления в демо скрыта', async ({
  page,
}) => {
  await ensureProvider(
    page,
    'flow4-provider',
    'api.flow4.test',
    'FLOW4_API_KEY',
  )
  await page.goto('/')
  await expect(
    page.getByRole('heading', { name: t('overview'), level: 1 }),
  ).toBeVisible()
  const actor = new KeyboardActor(page)

  await actor.palette(t('navProviders'))
  await expect(page).toHaveURL(/\/environment\/providers$/)
  await expect(
    page.getByRole('heading', { name: t('providersTitle'), level: 1 }),
  ).toBeVisible()

  const provider = page.locator('[data-provider="flow4-provider"]')
  await expect(provider).toBeVisible()
  await actor.activate(
    provider.getByRole('link', { name: t('providerAddKey') }),
  )
  await expect(page).toHaveURL(/\/environment\/keys\?/)
  const keysUrl = new URL(page.url())
  expect(keysUrl.searchParams.get('host')).toBe('api.flow4.test')
  expect(keysUrl.searchParams.get('env')).toBe('FLOW4_API_KEY')
  await expect(
    page.getByRole('heading', { name: t('keysTitle'), level: 1 }),
  ).toBeVisible()
  await expect(page.getByText(t('keysDemo'))).toBeVisible()
  await expect(
    page.getByRole('button', { name: t('keyAddButton') }),
  ).toHaveCount(0)
  await expect(page.getByText(t('keyFormTitle'))).toHaveCount(0)
})

test('F-05 с клавиатуры: карточка песочницы и демо-пояснение об удалении', async ({
  page,
}) => {
  await page.goto('/')
  await expect(
    page.getByRole('heading', { name: t('overview'), level: 1 }),
  ).toBeVisible()
  const actor = new KeyboardActor(page)

  await actor.palette(t('navSandboxesCreated'))
  await expect(page).toHaveURL(/\/sandboxes$/)
  await expect(
    page.getByRole('heading', { name: t('navSandboxes'), level: 1 }),
  ).toBeVisible()

  const table = page.getByTestId('sandboxes-list')
  await expect(table).toBeVisible()
  await actor.activate(
    table
      .locator('[data-sandbox-name="dotnet10"]')
      .getByRole('link', { name: 'dotnet10', exact: true }),
  )
  await expect(
    page.getByRole('heading', { name: t('sandboxCardTitle'), level: 1 }),
  ).toBeVisible()
  const card = page.getByRole('article', { name: t('sandboxCardTitle') })
  await expect(card.getByText(t('sandboxDemoActions'))).toBeVisible()
  await expect(
    card.getByRole('button', { name: t('sandboxDelete'), exact: true }),
  ).toHaveCount(0)
})
