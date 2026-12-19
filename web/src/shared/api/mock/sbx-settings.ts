// Домен «Настройки sbx» для режима-заглушки: таблица настроек в памяти
// (разные типы, маскированная строка, заблокированная настройка источником
// env, переопределённая), операции settings.apply/settings.unset с шагами
// командa → проверка проигрываются общим движком mock-api, проба пути к
// реестру — сразу. Сценарий e2e daemon_down отвечает daemon.not_running.

import { ApiError } from '../errors'
import type {
  RegistryPath,
  SbxSetting,
  SbxSettingsApi,
  SbxSettingsTable,
} from '../domains/sbx-settings'
import {
  immediateMockOperation,
  type MockOperationRunner,
} from './mock-operation'

/** Строка таблицы заглушки: изменяемое состояние плюс вид для ответа */
type MockSetting = SbxSetting

/** Собирает строку с значениями по умолчанию для необязательных полей */
function setting(
  partial: Pick<SbxSetting, 'key' | 'value' | 'source' | 'type'> &
    Partial<SbxSetting>,
): MockSetting {
  return {
    defaultValue: null,
    description: '',
    requiresRestart: false,
    envVar: null,
    masked: false,
    locked: false,
    overridden: false,
    cards: [],
    ...partial,
  }
}

/** Таблица настроек заглушки: покрывает типы, маску, locked, overridden */
function seedSettings(): MockSetting[] {
  return [
    setting({
      key: 'proxy',
      value: 'http://svc-user:••••••@corp-proxy.local:3128',
      defaultValue: '',
      source: 'override',
      type: 'string',
      description: 'HTTP(S) proxy for registry and sandbox traffic',
      masked: true,
      overridden: true,
      cards: ['proxy'],
    }),
    setting({
      key: 'proxy.exclusions',
      value: ['corp.local', 'internal.example.com'],
      defaultValue: [],
      source: 'default',
      type: 'json',
      description: 'Hosts reached directly, bypassing the proxy',
      cards: ['proxy', 'proxy_exclusions'],
    }),
    setting({
      key: 'telemetry.disabled',
      value: false,
      defaultValue: false,
      source: 'default',
      type: 'bool',
      description: 'Disable sending usage telemetry',
      cards: ['telemetry'],
    }),
    setting({
      key: 'daemon.metrics',
      value: true,
      defaultValue: false,
      source: 'override',
      type: 'bool',
      description: 'Expose daemon metrics endpoint',
      requiresRestart: true,
      overridden: true,
    }),
    setting({
      key: 'builder.parallel_jobs',
      value: 4,
      defaultValue: 2,
      source: 'override',
      type: 'int',
      description: 'Parallel jobs for kit builder',
      overridden: true,
    }),
    setting({
      key: 'agent.retry_backoff',
      value: 1.5,
      defaultValue: 1,
      source: 'default',
      type: 'float',
      description: 'Retry backoff multiplier for agent calls',
    }),
    setting({
      key: 'sandbox.image',
      value: 'sbx/base:stable',
      defaultValue: 'sbx/base:stable',
      source: 'env',
      type: 'string',
      description: 'Default sandbox base image',
      envVar: 'SBX_SANDBOX_IMAGE',
      locked: true,
    }),
    setting({
      key: 'kit.sources',
      value: { official: 'https://kits.sbx.dev', local: true },
      defaultValue: { official: 'https://kits.sbx.dev' },
      source: 'override',
      type: 'json',
      description: 'Kit sources used to resolve kits',
      overridden: true,
      cards: ['kit_sources'],
    }),
    setting({
      key: 'diagnostics.upload',
      value: false,
      defaultValue: false,
      source: 'default',
      type: 'bool',
      description: 'Upload diagnostics bundles automatically',
      cards: ['diagnostics_upload'],
    }),
    setting({
      key: 'agent.env',
      value: { region: 'eu', api_key: '••••••' },
      defaultValue: {},
      source: 'default',
      type: 'json',
      description: 'Extra environment for the sandbox agent',
      masked: true,
    }),
  ]
}

/** Карточки в порядке ответа: карточка попадает в ответ, если есть её ключ */
function cardsOf(settings: MockSetting[]): SbxSettingsTable['cards'] {
  const order = [
    'proxy',
    'proxy_exclusions',
    'telemetry',
    'kit_sources',
    'local_kits',
    'diagnostics_upload',
  ]
  const cards: SbxSettingsTable['cards'] = []
  for (const id of order) {
    const keys = settings
      .filter((item) => (item.cards ?? []).includes(id))
      .map((item) => item.key)
    if (keys.length > 0) cards.push({ id, keys })
  }
  return cards
}

function tableOf(settings: MockSetting[]): SbxSettingsTable {
  return {
    checkedAt: new Date().toISOString(),
    cards: cardsOf(settings),
    entries: settings.map((item) => ({ ...item })),
  }
}

function mockError(
  status: number,
  code: string,
  params: Record<string, string>,
  technical: string,
): ApiError {
  return new ApiError(status, {
    code,
    params,
    technical,
    details: [],
    hints: [],
    output: '',
  })
}

/** Контроль типа на подаче: как в контракте ядра (§Д) */
function checkType(
  expected: SbxSetting['type'],
  value: unknown,
): { ok: true } | { ok: false; got: string } {
  const nameOf = (value: unknown): string => {
    if (value === null) return 'null'
    if (Array.isArray(value)) return 'array'
    return typeof value
  }
  switch (expected) {
    case 'bool':
      return typeof value === 'boolean'
        ? { ok: true }
        : { ok: false, got: nameOf(value) }
    case 'int':
      return typeof value === 'number' &&
        Number.isInteger(value) &&
        !Array.isArray(value)
        ? { ok: true }
        : { ok: false, got: nameOf(value) }
    case 'float':
      return typeof value === 'number' && Number.isFinite(value)
        ? { ok: true }
        : { ok: false, got: nameOf(value) }
    case 'string':
      return typeof value === 'string'
        ? { ok: true }
        : { ok: false, got: nameOf(value) }
    default:
      // json и unknown принимают любой JSON
      return { ok: true }
  }
}

/** Спецификация операции изменения/сброса: шаги command → verify */
function settingOperationSpec(
  kind: 'apply' | 'unset',
  key: string,
  detail: Record<string, unknown>,
) {
  return {
    type: kind === 'apply' ? 'settings.apply' : 'settings.unset',
    title: {
      code: kind === 'apply' ? 'op.settings.apply' : 'op.settings.unset',
      params: { key },
    },
    object: key,
    queueClass: 'settings',
    steps: [
      { id: 'command', title: 'step.sbx_setting.command' },
      { id: 'verify', title: 'step.sbx_setting.verify', detail },
    ],
    delayMs: 120,
  }
}

export interface MockSbxSettingsOptions {
  /** Ограниченный режим e2e: sbx не найден */
  noSbx?: boolean
  /** Демон заглушки остановлен (сценарий daemon_down, T-3.6.1) */
  daemonDown?: () => boolean
  /** Демо-режим: сетевые пробы пути к реестру не выполняются */
  demo?: boolean
  /** Проигрыватель операций заглушки: шаги операции по таймеру */
  runOperation?: MockOperationRunner
}

/** Домен «Настройки sbx» без ядра: таблица и операции в памяти */
export function createMockSbxSettingsApi(
  options: MockSbxSettingsOptions = {},
): SbxSettingsApi {
  const noSbx = options.noSbx ?? false
  const daemonDown = options.daemonDown ?? (() => false)
  const demo = options.demo ?? false
  const runOperation = options.runOperation ?? immediateMockOperation
  const settings = seedSettings()

  const requireDaemon = () => {
    if (noSbx) {
      throw mockError(
        503,
        'system.no_sbx',
        {},
        'mock: sbx settings require the sbx client',
      )
    }
    if (daemonDown()) {
      throw mockError(
        503,
        'daemon.not_running',
        {},
        'mock: sbx settings require a running daemon',
      )
    }
  }

  const find = (key: string): MockSetting | undefined =>
    settings.find((item) => item.key === key)

  /** Маска учётных данных в строках вида scheme://user:password@… */
  const maskCredentials = (text: string): string =>
    text.replace(
      /^([a-z][a-z0-9+.-]*:\/\/)([^/@]+):([^/@]+)(@)/i,
      (_match, scheme, user, _password, at) => `${scheme}${user}:••••••${at}`,
    )

  return {
    async getSbxSettingsTable() {
      requireDaemon()
      return tableOf(settings)
    },

    async setSbxSetting(key, value) {
      requireDaemon()
      const found = find(key)
      if (!found) {
        throw mockError(
          400,
          'sbx_setting.unknown_key',
          { key },
          `mock: unknown setting ${key}`,
        )
      }
      if (found.locked) {
        throw mockError(
          400,
          'sbx_setting.locked',
          { key, source: found.source },
          `mock: setting ${key} is locked by ${found.source}`,
        )
      }
      const mask = '••••••'
      const serialized = JSON.stringify(value) ?? ''
      if (serialized.includes(mask)) {
        throw mockError(
          400,
          'sbx_setting.masked_value',
          { key },
          `mock: masked value rejected for ${key}`,
        )
      }
      const typeCheck = checkType(found.type, value)
      if (!typeCheck.ok) {
        throw mockError(
          400,
          'sbx_setting.type_mismatch',
          { key, expected: found.type, got: typeCheck.got },
          `mock: setting ${key} expects ${found.type}, got ${typeCheck.got}`,
        )
      }
      // Маска учётных данных в сохранённом значении — как у ядра
      const stored = typeof value === 'string' ? maskCredentials(value) : value
      // Состояние меняется сразу: перечитанная после операции таблица
      // уже показывает новое значение и источник override
      found.value = stored
      found.source = 'override'
      found.overridden = true
      found.masked =
        typeof stored === 'string' ? stored.includes(mask) : found.masked
      const detail = {
        key,
        requiresRestart: found.requiresRestart,
        value: typeof stored === 'string' ? maskCredentials(stored) : stored,
      }
      const operation = runOperation(settingOperationSpec('apply', key, detail))
      return { ...operation, object: key }
    },

    async unsetSbxSetting(key) {
      requireDaemon()
      const found = find(key)
      if (!found) {
        throw mockError(
          400,
          'sbx_setting.unknown_key',
          { key },
          `mock: unknown setting ${key}`,
        )
      }
      if (!found.overridden) {
        throw mockError(
          400,
          'sbx_setting.no_override',
          { key },
          `mock: setting ${key} has no override`,
        )
      }
      found.value = found.defaultValue
      found.source = 'default'
      found.overridden = false
      found.masked = false
      const operation = runOperation(
        settingOperationSpec('unset', key, { key }),
      )
      return { ...operation, object: key }
    },

    async checkRegistryPath(): Promise<RegistryPath> {
      if (demo) {
        throw mockError(
          503,
          'registry_path.demo',
          {},
          'mock: no network probes in demo mode',
        )
      }
      // Синтетический ответ: путь здоров — реестр ответил 401 на
      // неавторизованный запрос
      return {
        checkedAt: new Date().toISOString(),
        status: 'healthy',
        httpStatus: 401,
        elapsedMs: 87,
        url: 'https://registry.sbx.example.com/v2/',
      }
    },
  }
}
