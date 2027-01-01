import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { APIRequestContext, Page } from '@playwright/test'
import { expect } from '@playwright/test'

// Общие помощники сквозных сценариев против настоящего ядра (T-1.9.5).
// Окружение задаёт web/scripts/e2e-real.mjs (см. playwright.real.config.ts).
// Режим-заглушка (`pnpm e2e`) собирает весь testDir `e2e/` — поэтому каждый
// сценарий каталога real обязан вызывать skipWithoutCore(test) на модуле.

export type Lang = 'ru' | 'en'

export function lang(): Lang {
  return process.env.E2E_LANG === 'en' ? 'en' : 'ru'
}

export function baseUrl(): string {
  return process.env.SBX_E2E_BASE_URL ?? 'http://127.0.0.1:5190'
}

export function dataDir(): string {
  const dir = process.env.SBX_E2E_DATA_DIR
  if (!dir) throw new Error('SBX_E2E_DATA_DIR is not set')
  return dir
}

/** Подписи ключевых экранов на обоих языках — проверка словаря интерфейса */
export function t(key: string): string {
  const strings: Record<Lang, Record<string, string>> = {
    ru: {
      overview: 'Обзор',
      diagnostics: 'Доктор',
      checkAgain: 'Проверить снова',
      diagnoseReport: 'Отчёт sbx diagnose',
      checkSbxPath: 'sbx в PATH',
      checkBuilder: 'сборщик китов',
      checkApprovals: 'входящие разрешения',
      version: 'Версия ядра',
      client: 'Клиент sbx',
      daemon: 'Демон sbx',
      daemonRunning: 'Демон работает',
      recentOperations: 'Последние операции',
      demoMark: 'Демо: без настоящего sbx',
      notAuthorized: 'Нет входа',
      settings: 'Настройки приложения',
      appearance: 'Оформление',
      language: 'Язык',
      themeDark: 'Тёмная',
      themeSystem: 'Системная',
      libraries: 'Библиотеки образов',
      libraryCurrent: 'текущая',
      makeCurrent: 'Сделать текущей',
      rename: 'Переименовать',
      renameDialogTitle: 'Переименование библиотеки',
      renameLabel: 'Имя библиотеки',
      renameApply: 'Переименовать',
      remove: 'Убрать',
      removeApply: 'Убрать',
      folder: 'Папка',
      createNew: 'Создать новую',
      lastOneError:
        'Последнюю библиотеку убрать нельзя — сначала подключите другую',
      server: 'Сервер',
      port: 'Порт',
      portAuto: 'авто',
      save: 'Сохранить',
      images: 'Образы',
      createImage: 'Создать образ',
      wizardTitle: 'Мастер создания образа',
      extraTitle: 'Дополнительно — необязательно',
      versionLabel: 'Версия',
      agentReleaseLabel: 'Выпуск агента',
      toolsTab: /Инструменты/,
      toolAdd: 'Добавить',
      toolVersionLabel: 'Версия',
      customVersionLabel: 'Своя версия',
      toolsOrderHint: /Порядок инструментов — порядок слоёв в образе/,
      imageOpen: 'Открыть',
      open: 'Открыть',
      titleLabel: 'Название',
      generalTab: 'Основное',
      sourceTab: 'Исходник',
      checksTab: /Проверки/,
      validate: 'Проверить',
      validateOk: 'Проверка прошла',
      renderPreview: 'Предпросмотр рендера',
      renderFiles: 'Файлы кита',
      renderUnchanged: 'Повторный рендер: изменений нет',
      renderRunning: 'Рендер идёт: операция запущена в ядре…',
      validateFailed: 'Проверить не удалось',
      brokenIssue: /no-such-group/,
      network: 'Сетевые группы',
      createGroup: 'Создать группу',
      newGroup: 'Новая сетевая группа',
      fileName: 'Имя файла',
      create: 'Создать',
      titleField: 'Название',
      hostLine: 'Хост, строка 1',
      hostSchemeError: /Схема в записи не нужна/,
      backToList: 'Назад',
      delete: 'Удалить',
      deleteDialogTitle: 'Удаление группы e2e-del-real',
      deleteConfirmLabel: 'Введите имя группы e2e-del-real для подтверждения',
      operations: 'Операции',
      running: 'выполняется',
      cancelling: 'прерывается',
      interrupted: 'прервано',
      failedStatus: 'ошибка',
      cancelAria: 'Отменить операцию Предпросмотр рендера demo-agent-tools',
      openLogAria:
        'Открыть журнал операции Предпросмотр рендера demo-agent-tools',
      openLogFailAria:
        'Открыть журнал операции Предпросмотр рендера demo-asset-fail',
      operationRegion: 'Журнал операции',
      openLogOpPrefix: 'Открыть журнал операции',
      assetFailText:
        /Ассет .+ не скачался для образа .+ — демо-сценарий сбоя загрузки/,
      validateOpTitle: 'Проверка образа demo-shell',
      navRuns: 'Профили запуска',
      navRunsLink: 'Профили запуска',
      navNetwork: 'Сеть',
      tabGroups: 'Группы',
      tabAccess: 'Доступ',
      tabLog: 'Журнал',
      navImages: 'Образы',
      navSandboxes: 'Созданные песочницы',
      navSandboxesGroup: 'Песочницы',
      navSandboxesCreated: 'Созданные',
      navEnvironment: 'Ключи и провайдеры',
      navProviders: 'Провайдеры',
      navKeys: 'Ключи',
      paletteOpen: 'Открыть палитру команд',
      palettePlaceholder: 'Команда или раздел…',
      cmdLaunchProfile: 'Запустить профиль',
      cmdAllowHost: 'Разрешить хост',
      cmdCreateImage: 'Создать образ',
      cmdBuildImage: 'Собрать образ',
      cmdAddKey: 'Добавить ключ',
      cmdDeleteSandbox: 'Удалить песочницу',
      launch: 'Запустить',
      launchDialogPrefix: 'Запуск:',
      launchFailedTitle: 'Запуск не выполнен',
      launchStepsAria: 'Шаги запуска',
      stepCheck: 'Проверка профиля',
      stepTemplate: 'Импорт шаблона из тара',
      stepSandbox: 'Песочница',
      templateSkipped: 'Пропущено: шаблон уже в хранилище',
      demoNoRecord: 'В записях демо-режима нет ответа для этих аргументов',
      errorWhatHappened: 'Что случилось',
      logTitle: 'Журнал отсечённых',
      logDemoReadOnly:
        'Демо-режим: правила не меняются — действие «Разрешить» недоступно. Скопировать хост или скрыть его в журнале можно.',
      allowAction: 'Разрешить…',
      allowDialogPrefix: 'Разрешить хост',
      actionApply: 'Применить',
      agentLabel: 'Агент',
      toolAddMenu: 'Инструменты каталога',
      toolVersionDefault: '10.0.405 (по умолчанию)',
      groupsLabel: 'Сетевые группы',
      providerDefaultLabel: 'Провайдер по умолчанию',
      serverPortLabel: 'Порт сервера агента',
      preflightTitle: 'Проверка перед сборкой',
      assetsTitle: 'Ассеты',
      checksScriptLabel: 'Сценарий проверок',
      checksScriptPresent: 'есть',
      downloadSummaryPrefix: 'Будет скачано',
      build: 'Собрать',
      buildHeaderPrefix: 'Сборка:',
      donePrefix: 'Готово: шаблон',
      checksTitle: 'Проверки образа',
      backToImage: 'К образу',
      createProfile: 'Создать профиль запуска',
      profileNewTitle: 'Новый профиль запуска',
      profileImageLabel: 'Образ',
      providersTitle: 'Провайдеры',
      providerAddKey: 'Добавить ключ',
      keysTitle: 'Ключи',
      keysDemo:
        'Демо-режим: запись ключей, импорт и OAuth недоступны — данные приходят из записи sbx.',
      keyFormTitle: 'Новый ключ',
      keyAddButton: 'Добавить ключ',
      sandboxCardTitle: 'Песочница: dotnet10',
      sandboxDemoActions:
        'Демо-режим: действия с песочницами недоступны — данные приходят из записей демо.',
      sandboxDelete: 'Удалить',
    },
    en: {
      overview: 'Overview',
      diagnostics: 'Doctor',
      checkAgain: 'Check again',
      diagnoseReport: 'sbx diagnose report',
      checkSbxPath: 'sbx in PATH',
      checkBuilder: 'kit builder',
      checkApprovals: 'incoming approvals',
      version: 'Core version',
      client: 'sbx client',
      daemon: 'sbx daemon',
      daemonRunning: 'Daemon running',
      recentOperations: 'Recent operations',
      demoMark: 'Demo: no real sbx',
      notAuthorized: 'Not signed in',
      settings: 'Application settings',
      appearance: 'Appearance',
      language: 'Language',
      themeDark: 'Dark',
      themeSystem: 'System',
      libraries: 'Image libraries',
      libraryCurrent: 'current',
      makeCurrent: 'Make current',
      rename: 'Rename',
      renameDialogTitle: 'Rename library',
      renameLabel: 'Library name',
      renameApply: 'Rename',
      remove: 'Remove',
      removeApply: 'Remove',
      folder: 'Folder',
      createNew: 'Create new',
      lastOneError:
        'The last library cannot be removed — attach another one first',
      server: 'Server',
      port: 'Port',
      portAuto: 'auto',
      save: 'Save',
      images: 'Images',
      createImage: 'Create image',
      wizardTitle: 'Image creation wizard',
      extraTitle: 'Extra — optional',
      versionLabel: 'Version',
      agentReleaseLabel: 'Agent release',
      toolsTab: /Tools/,
      toolAdd: 'Add',
      toolVersionLabel: 'Version',
      customVersionLabel: 'Custom version',
      toolsOrderHint: /Tool order is the layer order in the image/,
      imageOpen: 'Open',
      open: 'Open',
      titleLabel: 'Title',
      generalTab: 'General',
      sourceTab: 'Source',
      checksTab: /Checks/,
      validate: 'Validate',
      validateOk: 'Validation passed',
      renderPreview: 'Render preview',
      renderFiles: 'Kit files',
      renderUnchanged: 'Re-render: no changes',
      renderRunning: 'Render is running: the operation is running in the core…',
      validateFailed: 'Validation could not start',
      brokenIssue: /no-such-group/,
      network: 'Network groups',
      createGroup: 'Create group',
      newGroup: 'New network group',
      fileName: 'File name',
      create: 'Create',
      titleField: 'Title',
      hostLine: 'Host, line 1',
      hostSchemeError: /No scheme needed/,
      backToList: 'Back',
      delete: 'Delete',
      deleteDialogTitle: 'Delete group e2e-del-real',
      deleteConfirmLabel: 'Type the group name e2e-del-real to confirm',
      operations: 'Operations',
      running: 'running',
      cancelling: 'cancelling',
      interrupted: 'interrupted',
      failedStatus: 'failed',
      cancelAria: 'Cancel operation Render preview demo-agent-tools',
      openLogAria: 'Open operation log Render preview demo-agent-tools',
      openLogFailAria: 'Open operation log Render preview demo-asset-fail',
      operationRegion: 'Operation log',
      openLogOpPrefix: 'Open operation log',
      assetFailText:
        /Asset .+ was not downloaded for image .+ — the demo download-failure scenario/,
      validateOpTitle: 'Validate image demo-shell',
      navRuns: 'Launch profiles',
      navRunsLink: 'Launch profiles',
      navNetwork: 'Network',
      tabGroups: 'Groups',
      tabAccess: 'Access',
      tabLog: 'Log',
      navImages: 'Images',
      navSandboxes: 'Created sandboxes',
      navSandboxesGroup: 'Sandboxes',
      navSandboxesCreated: 'Created',
      navEnvironment: 'Keys and providers',
      navProviders: 'Providers',
      navKeys: 'Keys',
      paletteOpen: 'Open command palette',
      palettePlaceholder: 'Command or section…',
      cmdLaunchProfile: 'Launch a profile',
      cmdAllowHost: 'Allow host',
      cmdCreateImage: 'Create image',
      cmdBuildImage: 'Build image',
      cmdAddKey: 'Add secret',
      cmdDeleteSandbox: 'Delete sandbox',
      launch: 'Launch',
      launchDialogPrefix: 'Launch:',
      launchFailedTitle: 'Launch failed',
      launchStepsAria: 'Launch steps',
      stepCheck: 'Checking the profile',
      stepTemplate: 'Importing the template from the tarball',
      stepSandbox: 'Sandbox',
      templateSkipped: 'Skipped: the template is already present',
      demoNoRecord: 'No demo record for these arguments',
      errorWhatHappened: 'What happened',
      logTitle: 'Blocked log',
      logDemoReadOnly:
        'Demo mode: rules are read-only — Allow is unavailable. Copying the host or hiding it in the log still works.',
      allowAction: 'Allow…',
      allowDialogPrefix: 'Allow host',
      actionApply: 'Apply',
      agentLabel: 'Agent',
      toolAddMenu: 'Catalog tools',
      toolVersionDefault: '10.0.405 (default)',
      groupsLabel: 'Network groups',
      providerDefaultLabel: 'Default provider',
      serverPortLabel: 'Agent server port',
      preflightTitle: 'Pre-build check',
      assetsTitle: 'Assets',
      checksScriptLabel: 'Checks script',
      checksScriptPresent: 'present',
      downloadSummaryPrefix: 'Will be downloaded',
      build: 'Build',
      buildHeaderPrefix: 'Build:',
      donePrefix: 'Done: template',
      checksTitle: 'Image checks',
      backToImage: 'Back to image',
      providersTitle: 'Providers',
      providerAddKey: 'Add secret',
      keysTitle: 'Keys',
      createProfile: 'Create launch profile',
      profileNewTitle: 'New launch profile',
      profileImageLabel: 'Image',
      keysDemo:
        'Demo mode: writing secrets, import and OAuth are unavailable — data comes from the sbx recording.',
      keyFormTitle: 'New secret',
      keyAddButton: 'Add secret',
      sandboxCardTitle: 'Sandbox: dotnet10',
      sandboxDemoActions:
        'Demo mode: sandbox actions are unavailable — data comes from the demo records.',
      sandboxDelete: 'Delete',
    },
  }
  const value = strings[lang()][key]
  if (value === undefined) throw new Error(`no string for ${key} (${lang()})`)
  return value
}

/** Точная подпись поля с учётом пометки обязательного (T-3.12.21): после
 *  названия идут знак «*» и слово «обязательно» / "required". Одно начало
 *  строки не годится: «Image» находится и в «Image version». */
export function labelRe(text: string): RegExp {
  const escaped = text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return new RegExp(`^${escaped}[\\s*]*(обязательно|required)?$`)
}

/** Названия демо-образов — данные библиотеки, от языка не зависят */

export const demo = {
  shell: 'demo-shell',
  shellTitle: 'Демо: только оболочка',
  agentTools: 'demo-agent-tools',
  agentToolsTitle: 'Демо: агент с инструментами',
  assetFail: 'demo-asset-fail',
  broken: 'broken-demo',
}

/** Новый билет через пропуск запуска; возвращает адрес с билетом */
export async function openWithTicket(page: Page): Promise<void> {
  const bootstrap = readFileSync(
    join(dataDir(), 'run', 'bootstrap.token'),
    'utf8',
  ).trim()
  const response = await page.request.post(`${baseUrl()}/api/v1/auth/tickets`, {
    headers: { 'X-Sbx-Studio-Bootstrap': bootstrap },
    data: {},
  })
  expect(response.ok(), 'ticket issued').toBeTruthy()
  const payload = (await response.json()) as { ticket: string }
  await page.goto(`${baseUrl()}/#t=${payload.ticket}`, { waitUntil: 'load' })
}

/**
 * Пропуск на режиме-заглушке: вызывается на уровне модуля каждого сценария
 * (`skipWithoutCore(test)`) — режим-заглушка собирает весь `e2e/`.
 */
export function skipWithoutCore(t: typeof test): void {
  t.skip(
    !process.env.SBX_E2E_BOOTSTRAP,
    'сценарий идёт только против настоящего ядра: pnpm e2e:real',
  )
}

/** PATCH настроек с обязательным заголовком меняющих состояние запросов */
export async function patchSettings(
  request: APIRequestContext,
  changes: Record<string, unknown>,
): Promise<void> {
  const response = await request.patch(`${baseUrl()}/api/v1/settings`, {
    headers: { 'X-Sbx-Studio': '1' },
    data: changes,
  })
  expect(
    response.ok(),
    `settings patched: ${JSON.stringify(changes)}`,
  ).toBeTruthy()
}

/** Маркер «страница не перезагружалась» */
export async function markNoReload(page: Page): Promise<void> {
  await page.evaluate(() => {
    ;(window as unknown as { sbxNoReload?: boolean }).sbxNoReload = true
  })
}

export async function noReloadKept(page: Page): Promise<boolean> {
  return page.evaluate(
    () => (window as unknown as { sbxNoReload?: boolean }).sbxNoReload === true,
  )
}
