import { expect, test } from '@playwright/test'
import { openNavGroup } from '../nav-groups'

// Мышиный проход ключевых сценариев F-01…F-05 (docs/02, 2.4) на настоящем
// ядре в демо-режиме (NFR-MAINT-04). Шаги, которые в демо-режиме принципиально
// не выполнить, отмечены в комментариях; проверяется достижимое состояние.
// Существующие спецификации, покрывающие отдельные шаги, указаны в комментариях.

import { ensureProvider, seedDotnetProfile } from './flows'
import { labelRe, skipWithoutCore, t } from './helpers'

skipWithoutCore(test)

test('F-01: ежедневный запуск — панель прогресса и понятный отказ демо на шаге песочницы', async ({
  page,
}) => {
  // Предусловие сценария — профиль dotnet10 с образом и шаблоном в хранилище.
  await seedDotnetProfile(page, 'flow1-mouse')

  // Шаг 1: «Запустить» на карточке профиля — панель прогресса со списком шагов
  await page.goto('/')
  await openNavGroup(page, t('navSandboxesGroup'))
  await page
    .getByRole('navigation', { name: 'sbx-studio' })
    .getByRole('link', { name: t('navRunsLink'), exact: true })
    .click()
  await expect(
    page.getByRole('heading', { name: t('navRuns'), level: 1 }),
  ).toBeVisible()
  const card = page.locator(
    '[data-testid="profile-card"][data-profile-id="flow1-mouse"]',
  )
  await expect(card).toBeVisible()
  await card.getByRole('button', { name: t('launch'), exact: true }).click()

  const dialog = page.getByRole('dialog', {
    name: new RegExp(`^${t('launchDialogPrefix')}`),
  })
  await expect(dialog).toBeVisible()
  await expect(
    dialog.getByRole('list', { name: t('launchStepsAria') }),
  ).toBeVisible()

  // Шаги 2–3 сценария: проверка профиля прошла, шаблон уже в хранилище
  // (docker.io/library/dotnet10:1.0.0 есть в записи template-ls.json)
  const checkStep = dialog.locator('[data-step-id="check"]')
  const templateStep = dialog.locator('[data-step-id="template"]')
  const sandboxStep = dialog.locator('[data-step-id="sandbox"]')
  await expect(checkStep).toContainText(t('stepCheck'))
  await expect(checkStep).toHaveAttribute('data-step-status', 'succeeded')
  await expect(templateStep).toContainText(t('stepTemplate'))
  await expect(templateStep).toHaveAttribute('data-step-status', 'skipped')
  await expect(templateStep).toContainText(t('templateSkipped'))

  // Шаг 3 в демо не выполняется: записей sbx для запуска/создания песочницы
  // нет, шаг песочницы падает с sbx.demo_no_record. Шаги 4–11 (правила сети,
  // пароль, сервер, ожидание, защита, клиент) в демо недостижимы — проверяем
  // то, что панель называет шаг, причину и что делать (FR-GEN-03).
  await expect(sandboxStep).toContainText(t('stepSandbox'))
  await expect(sandboxStep).toHaveAttribute('data-step-status', 'failed', {
    timeout: 15_000,
  })
  await expect(dialog.getByText(t('launchFailedTitle'))).toBeVisible()
  const alert = dialog.getByRole('alert')
  await expect(alert).toContainText(t('errorWhatHappened'))
  await expect(alert).toContainText(t('demoNoRecord'))
})

test('F-02: разрешить домен — журнал отсечённых, причина и область в демо только для чтения', async ({
  page,
}) => {
  // Шаг 1 сценария (сообщение агента) — внешнее событие; в демо его след —
  // записи policy-log.json. Шаги журнала также проверяет 25-network-rules.
  await page.goto('/')
  await page.getByRole('link', { name: t('navNetwork') }).click()
  await expect(
    page.getByRole('heading', { name: t('navNetwork'), level: 1 }),
  ).toBeVisible()

  // Шаг 2: «Сеть → вкладка «Журнал» → Журнал отсечённых» — строка с хостом,
  // числом обращений, временем и песочницей (T-3.12.29: журнал на вкладке)
  await page.getByRole('tab', { name: t('tabLog') }).click()
  await expect(page).toHaveURL(/\/network\?tab=log$/)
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

  // Шаг 3: клик по строке открывает карточку с причиной отсечения. Шаги 4–5
  // (выбор области и применение) в демо не выполняются: «Применить» выключена
  // (FakeSbx отвечает sbx.demo_no_record на policy allow).
  await expect(logSection.getByText(t('logDemoReadOnly'))).toBeVisible()
  await expect(
    row.getByRole('button', { name: t('allowAction') }),
  ).toBeDisabled()

  // Клик по имени хоста (не по кнопке копирования в той же ячейке)
  await row.getByText('example.com:443', { exact: true }).click()
  const card = page.getByRole('dialog')
  await expect(card).toBeVisible()
  await expect(card.getByRole('heading', { level: 2 })).toContainText(
    t('allowDialogPrefix'),
  )
  await expect(
    card.getByRole('button', { name: t('actionApply') }),
  ).toBeDisabled()
  await page.keyboard.press('Escape')
  await expect(card).toBeHidden()
})

test('F-03: новый образ — мастер, предпроверка, сборка из четырёх стадий, проверки и шаблон', async ({
  page,
}) => {
  const imageId = 'flow3-mouse'
  // Предусловие шага «провайдер»: провайдер библиотеки (в текущей библиотеке
  // после смены библиотеки в 70-settings демо-провайдеров может не быть)
  await ensureProvider(
    page,
    'flow3-provider',
    'api.flow3.test',
    'FLOW3_API_KEY',
  )

  // Шаг 1: «Образы → Создать» — имя, агент, инструменты и версии,
  // сетевые группы, провайдер, сервер
  await page.goto('/')
  await openNavGroup(page, t('navImages'))
  await page.getByRole('link', { name: t('navImages') }).click()
  await expect(
    page.getByRole('heading', { name: t('navImages'), level: 1 }),
  ).toBeVisible()
  await page
    .getByRole('button', { name: t('createImage'), exact: true })
    .click()
  await expect(
    page.getByRole('heading', { name: t('wizardTitle') }),
  ).toBeVisible()

  await page.getByLabel(t('fileName')).fill(imageId)
  await page.getByLabel(t('titleLabel')).fill('F-03 образ')
  // Подпись с начала строки: «Выпуск агента» и «Порт сервера агента» не подходят
  await page.getByLabel(labelRe(t('agentLabel'))).selectOption('opencode')
  // Инструменты, сеть, провайдер и сервер — в «Дополнительно»
  await page.getByText(t('extraTitle')).click()
  await page.getByRole('button', { name: t('toolAdd'), exact: true }).click()
  const toolMenu = page.getByRole('group', { name: t('toolAddMenu') })
  await expect(toolMenu).toBeVisible()
  await toolMenu.getByRole('button', { name: /\.NET SDK/ }).click()
  const versionSelect = page
    .locator('select')
    .filter({ hasText: '10.0.405' })
    .first()
  await expect(versionSelect).toHaveValue('10.0.405')
  await page.getByRole('checkbox', { name: /opencode/ }).check()
  await page
    .getByLabel(t('providerDefaultLabel'), { exact: true })
    .fill('flow3-provider')
  await expect(page.getByLabel(t('serverPortLabel'))).toHaveValue('4096')
  await page.getByRole('button', { name: t('create'), exact: true }).click()

  await expect(
    page.getByText(`images/${imageId}.yaml`, { exact: true }),
  ).toBeVisible()
  await page.getByRole('tab', { name: t('sourceTab') }).click()
  const source = page.locator('div[role="document"]')
  await expect(source).toContainText('F-03 образ')
  await expect(source).toContainText('dotnet')
  await expect(source).toContainText('10.0.405')
  await expect(source).toContainText('opencode')
  await expect(source).toContainText('flow3-provider')

  // Шаг 2: вкладка «Проверки» → проверка → рендер → «Собрать» в полосе
  // действий: перечень ассетов, сценарий проверок и итог загрузки
  await page.getByRole('tab', { name: t('checksTab') }).click()
  await page.getByRole('button', { name: t('validate'), exact: true }).click()
  await expect(page.getByText(t('validateOk'))).toBeVisible({
    timeout: 30_000,
  })
  await page.getByRole('button', { name: t('renderPreview') }).click()
  await expect(page.getByText(t('renderFiles'))).toBeVisible({
    timeout: 60_000,
  })
  const actionBar = page.getByTestId('form-action-bar')
  await actionBar.getByRole('button', { name: t('build'), exact: true }).click()
  const dialog = page.getByRole('dialog', { name: t('preflightTitle') })
  await expect(dialog).toBeVisible()
  const assetsTable = dialog.getByRole('table', { name: t('assetsTitle') })
  await expect(assetsTable).toBeVisible()
  await expect(assetsTable.getByRole('row').first()).toBeVisible()
  await expect(dialog.getByText(t('checksScriptLabel'))).toBeVisible()
  await expect(
    dialog.getByText(t('checksScriptPresent'), { exact: true }),
  ).toBeVisible()
  await expect(
    dialog.getByText(new RegExp(t('downloadSummaryPrefix'))).first(),
  ).toBeVisible()

  // Шаг 3: «Собрать» — четыре стадии с журналом и загрузкой (демо-рендер
  // уже скачал ассеты, поэтому в сборке они берутся из кэша; сам ход сборки,
  // журнал и отмена покрыты 36-build.spec.ts и 40-operations.spec.ts)
  await dialog.getByRole('button', { name: t('build'), exact: true }).click()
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

  // Шаг 4: результаты проверок по строкам (одиннадцать строк демо-отчёта)
  await expect(
    page.getByRole('heading', { name: t('checksTitle') }),
  ).toBeVisible()
  await expect(page.locator('[data-check-id]')).toHaveCount(11)

  // Шаг 5: шаблон в хранилище — итог «Готово: шаблон …» и предложение создать
  // профиль запуска: форма профиля открывается с собранным образом.
  await expect(page.getByText(template)).toBeVisible()
  await expect(
    page.getByRole('button', { name: t('backToImage'), exact: true }),
  ).toBeVisible()
  await page.getByRole('button', { name: t('createProfile') }).click()
  await expect(
    page.getByRole('heading', { name: t('profileNewTitle'), level: 1 }),
  ).toBeVisible()
  await expect(page.getByLabel(labelRe(t('profileImageLabel')))).toHaveValue(
    imageId,
  )
})

test('F-04: ключ модели — провайдер передаёт имя переменной в форму ключа, в демо ввод скрыт', async ({
  page,
}) => {
  // В 0.1 выбор провайдера живёт на экране «Провайдеры»: ссылка «Добавить ключ»
  // ведёт в «Ключи» с host/env из описания провайдера (SC-17, FR-PRV-01).
  await ensureProvider(
    page,
    'flow4-provider',
    'api.flow4.test',
    'FLOW4_API_KEY',
  )
  await page.goto('/')
  // Группа «Окружение» по умолчанию свёрнута — открываем её
  await openNavGroup(page, t('navEnvironment'))
  await page.getByRole('link', { name: t('navProviders') }).click()
  await expect(
    page.getByRole('heading', { name: t('providersTitle'), level: 1 }),
  ).toBeVisible()
  const provider = page.locator('[data-provider="flow4-provider"]')
  await expect(provider).toBeVisible()
  await provider.getByRole('link', { name: t('providerAddKey') }).click()

  await expect(page).toHaveURL(/\/environment\/keys\?/)
  const keysUrl = new URL(page.url())
  expect(keysUrl.searchParams.get('host')).toBe('api.flow4.test')
  expect(keysUrl.searchParams.get('env')).toBe('FLOW4_API_KEY')
  await expect(
    page.getByRole('heading', { name: t('keysTitle'), level: 1 }),
  ).toBeVisible()

  // Шаги 2–3 в демо не выполняются: форма нового ключа скрыта, значение в
  // маскированное поле не ввести, проверка ключа запросом из песочницы —
  // FR-SEC-05 версии 0.2. Проверяем достижимое: экран ключей с демо-пояснением
  // и отсутствие формы/кнопки добавления.
  await expect(page.getByText(t('keysDemo'))).toBeVisible()
  await expect(
    page.getByRole('button', { name: t('keyAddButton') }),
  ).toHaveCount(0)
  await expect(page.getByText(t('keyFormTitle'))).toHaveCount(0)
})

test('F-05: удаление песочницы — карточка песочницы объясняет, что действия в демо недоступны', async ({
  page,
}) => {
  // Шаги 1–4 сценария требуют удаления с подтверждением и архива личных
  // настроек: FR-SBX-05 (в 0.1 удаление есть вне демо), FR-SBX-10 — версия 0.2.
  // В демо действия скрыты с пояснением (SandboxActions), поэтому проверяем
  // достижимое состояние карточки и список.
  await page.goto('/')
  await openNavGroup(page, t('navSandboxesGroup'))
  await page.getByRole('link', { name: t('navSandboxesCreated') }).click()
  await expect(
    page.getByRole('heading', { name: t('navSandboxes'), level: 1 }),
  ).toBeVisible()
  const table = page.getByTestId('sandboxes-list')
  await expect(table).toBeVisible()
  await table
    .locator('[data-sandbox-name="dotnet10"]')
    .getByRole('link', { name: 'dotnet10', exact: true })
    .click()

  await expect(
    page.getByRole('heading', { name: t('sandboxCardTitle'), level: 1 }),
  ).toBeVisible()
  const card = page.getByRole('article', { name: t('sandboxCardTitle') })
  await expect(card.getByText(t('sandboxDemoActions'))).toBeVisible()
  await expect(
    card.getByRole('button', { name: t('sandboxDelete'), exact: true }),
  ).toHaveCount(0)
})
