// Тесты заглушки домена «Настройки sbx»: состав таблицы (типы, маска,
// locked, overridden, карточки), операции settings.apply/settings.unset
// с проверками на подаче и проба пути к реестру (демо — registry_path.demo).

import { describe, expect, it } from 'vitest'

import { immediateMockOperation } from './mock-operation'
import { createMockSbxSettingsApi } from './sbx-settings'

describe('createMockSbxSettingsApi — таблица', () => {
  it('отдаёт таблицу: типы, маска, locked, overridden и карточки в порядке', async () => {
    const api = createMockSbxSettingsApi()
    const table = await api.getSbxSettingsTable()

    const types = new Set(table.entries?.map((item) => item.type))
    expect(types.has('bool')).toBe(true)
    expect(types.has('int')).toBe(true)
    expect(types.has('float')).toBe(true)
    expect(types.has('string')).toBe(true)
    expect(types.has('json')).toBe(true)

    const proxy = table.entries?.find((item) => item.key === 'proxy')
    expect(proxy?.masked).toBe(true)
    expect(proxy?.value).toContain('••••••')

    const locked = table.entries?.find((item) => item.locked)
    expect(locked?.source).toBe('env')
    expect(locked?.envVar).toBe('SBX_SANDBOX_IMAGE')

    expect(
      table.entries?.filter((item) => item.overridden).length,
    ).toBeGreaterThan(0)

    expect(table.cards?.map((card) => card.id)).toEqual([
      'proxy',
      'proxy_exclusions',
      'telemetry',
      'kit_sources',
      'diagnostics_upload',
    ])
    const proxyCard = table.cards?.find((card) => card.id === 'proxy')
    expect(proxyCard?.keys).toContain('proxy')
  })

  it('без sbx отвечает 503 system.no_sbx, с остановленным демоном — daemon.not_running', async () => {
    const noSbxApi = createMockSbxSettingsApi({ noSbx: true })
    await expect(noSbxApi.getSbxSettingsTable()).rejects.toMatchObject({
      status: 503,
      body: { code: 'system.no_sbx' },
    })

    const downApi = createMockSbxSettingsApi({ daemonDown: () => true })
    await expect(downApi.getSbxSettingsTable()).rejects.toMatchObject({
      status: 503,
      body: { code: 'daemon.not_running' },
    })
  })
})

describe('createMockSbxSettingsApi — settings.apply', () => {
  it('успех: значение и источник обновлены, операция settings.apply с шагами', async () => {
    const api = createMockSbxSettingsApi({
      runOperation: immediateMockOperation,
    })
    const operation = await api.setSbxSetting('telemetry.disabled', true)

    expect(operation.type).toBe('settings.apply')
    expect(operation.object).toBe('telemetry.disabled')

    const table = await api.getSbxSettingsTable()
    const row = table.entries?.find((item) => item.key === 'telemetry.disabled')
    expect(row?.value).toBe(true)
    expect(row?.source).toBe('override')
    expect(row?.overridden).toBe(true)
  })

  it('неизвестный ключ — 400 sbx_setting.unknown_key', async () => {
    const api = createMockSbxSettingsApi()
    await expect(api.setSbxSetting('no.such.key', true)).rejects.toMatchObject({
      status: 400,
      body: { code: 'sbx_setting.unknown_key', params: { key: 'no.such.key' } },
    })
  })

  it('несовпадение типа — 400 sbx_setting.type_mismatch с expected и got', async () => {
    const api = createMockSbxSettingsApi()
    await expect(
      api.setSbxSetting('telemetry.disabled', 'yes'),
    ).rejects.toMatchObject({
      status: 400,
      body: {
        code: 'sbx_setting.type_mismatch',
        params: { key: 'telemetry.disabled', expected: 'bool', got: 'string' },
      },
    })
    // int — только целое число, не boolean
    await expect(
      api.setSbxSetting('builder.parallel_jobs', true),
    ).rejects.toMatchObject({
      status: 400,
      body: { code: 'sbx_setting.type_mismatch', params: { expected: 'int' } },
    })
    await expect(
      api.setSbxSetting('builder.parallel_jobs', 1.5),
    ).rejects.toMatchObject({ status: 400 })
    await expect(
      api.setSbxSetting('agent.retry_backoff', 2),
    ).resolves.toMatchObject({ type: 'settings.apply' })
  })

  it('маска во вводе — 400 sbx_setting.masked_value', async () => {
    const api = createMockSbxSettingsApi()
    await expect(
      api.setSbxSetting('proxy', 'http://user:••••••@host:3128'),
    ).rejects.toMatchObject({
      status: 400,
      body: { code: 'sbx_setting.masked_value', params: { key: 'proxy' } },
    })
  })

  it('locked настройка — 400 sbx_setting.locked с источником', async () => {
    const api = createMockSbxSettingsApi()
    await expect(
      api.setSbxSetting('sandbox.image', 'sbx/base:other'),
    ).rejects.toMatchObject({
      status: 400,
      body: {
        code: 'sbx_setting.locked',
        params: { key: 'sandbox.image', source: 'env' },
      },
    })
  })

  it('учётные данные в новом значении сохраняются с маской', async () => {
    const api = createMockSbxSettingsApi()
    await api.setSbxSetting('proxy', 'http://user:secret@host:3128')

    const table = await api.getSbxSettingsTable()
    const proxy = table.entries?.find((item) => item.key === 'proxy')
    expect(proxy?.value).toBe('http://user:••••••@host:3128')
    expect(proxy?.masked).toBe(true)
  })
})

describe('createMockSbxSettingsApi — settings.unset', () => {
  it('успех: значение возвращается к умолчанию, источник default', async () => {
    const api = createMockSbxSettingsApi()
    const operation = await api.unsetSbxSetting('builder.parallel_jobs')

    expect(operation.type).toBe('settings.unset')
    expect(operation.object).toBe('builder.parallel_jobs')

    const table = await api.getSbxSettingsTable()
    const row = table.entries?.find(
      (item) => item.key === 'builder.parallel_jobs',
    )
    expect(row?.value).toBe(2)
    expect(row?.source).toBe('default')
    expect(row?.overridden).toBe(false)
  })

  it('нет переопределения — 400 sbx_setting.no_override', async () => {
    const api = createMockSbxSettingsApi()
    await expect(
      api.unsetSbxSetting('diagnostics.upload'),
    ).rejects.toMatchObject({
      status: 400,
      body: {
        code: 'sbx_setting.no_override',
        params: { key: 'diagnostics.upload' },
      },
    })
  })
})

describe('createMockSbxSettingsApi — путь к реестру', () => {
  it('здоровый путь: статус healthy, реестр ответил 401', async () => {
    const api = createMockSbxSettingsApi()
    const result = await api.checkRegistryPath()
    expect(result.status).toBe('healthy')
    expect(result.httpStatus).toBe(401)
    expect(result.elapsedMs).not.toBeNull()
  })

  it('в демо-режиме — 503 registry_path.demo', async () => {
    const api = createMockSbxSettingsApi({ demo: true })
    await expect(api.checkRegistryPath()).rejects.toMatchObject({
      status: 503,
      body: { code: 'registry_path.demo' },
    })
  })
})
