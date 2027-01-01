// Таблица действий «Доктора» (SC-18, T-2.1.10): каждый код ядра ведёт на
// свой маршрут, запускает повторную проверку или действие над демоном
// (T-3.6.1, FR-DIA-07); неизвестный код безопасно обновляет проверку.
// «Отключить телеметрию» ведёт в «Настройки sbx» (T-3.11.11).

import { describe, expect, it } from 'vitest'

import { healthActionTarget, type HealthActionTarget } from './health-actions'

const EXPECTED: Record<string, HealthActionTarget> = {
  'health.action.recheck': { kind: 'refresh' },
  'health.action.open_onboarding': { kind: 'navigate', to: '/onboarding' },
  'health.action.start_daemon': { kind: 'daemon', action: 'start' },
  'health.action.login': { kind: 'navigate', to: '/login' },
  'health.action.enable_virtualization': {
    kind: 'navigate',
    to: '/onboarding',
  },
  'health.action.set_policy': { kind: 'navigate', to: '/network' },
  // Телеметрия меняется в «Настройках sbx» (T-3.11.11)
  'health.action.disable_telemetry': { kind: 'navigate', to: '/settings/sbx' },
  'health.action.setup_ssh': { kind: 'navigate', to: '/onboarding' },
  'health.action.bootstrap_builder': { kind: 'navigate', to: '/images' },
  'health.action.open_sbx_settings': { kind: 'navigate', to: '/settings/sbx' },
  // Версия sbx ниже проверенной — блок «Обслуживание sbx» с «Обновить sbx»
  'health.action.update_sbx': {
    kind: 'navigate',
    to: '/diagnostics',
    hash: 'maintenance',
  },
  'health.action.open_library': { kind: 'navigate', to: '/settings' },
  'health.action.open_image': { kind: 'navigate', to: '/images' },
  // Блок «Занятое место» открывается в поле зрения — якорь (пакет 3.6)
  'health.action.free_space': {
    kind: 'navigate',
    to: '/diagnostics',
    hash: 'disk',
  },
  'health.action.open_sandboxes': { kind: 'navigate', to: '/sandboxes' },
  'health.action.open_approvals': {
    kind: 'navigate',
    to: '/network',
    search: { tab: 'access' },
  },
  'health.action.open_certificates': {
    kind: 'navigate',
    to: '/environment/certificates',
  },
  'health.action.open_stores': { kind: 'navigate', to: '/distribution/stores' },
  'health.action.set_server_password': { kind: 'navigate', to: '/runs' },
  // «Применить заново» профиля компании (T-3.14.16): хранилище из params
  'health.action.apply_company_profile': { kind: 'company', storeId: '' },
}

describe('healthActionTarget (SC-18, таблица 6.6)', () => {
  it('известные коды действий ведут на свой маршрут или обновление', () => {
    for (const [code, target] of Object.entries(EXPECTED)) {
      expect(healthActionTarget(code), code).toEqual(target)
    }
  })

  it('«Открыть описание» передаёт образ из параметров действия', () => {
    expect(
      healthActionTarget('health.action.open_image', { image: 'tooling' }),
    ).toEqual({ kind: 'navigate', to: '/images', search: { image: 'tooling' } })
    expect(healthActionTarget('health.action.open_image', {})).toEqual({
      kind: 'navigate',
      to: '/images',
    })
  })

  it('неизвестный код безопасно запускает повторную проверку', () => {
    expect(healthActionTarget('health.action.unknown')).toEqual({
      kind: 'refresh',
    })
  })

  it('строка «Уровень журнала демона» ведёт к карточке уровня с якорем', () => {
    expect(
      healthActionTarget('health.action.open_sbx_settings', {}, 'log_level'),
    ).toEqual({ kind: 'navigate', to: '/settings/sbx', hash: 'log-level' })
    expect(
      healthActionTarget('health.action.open_sbx_settings', {}, 'proxy'),
    ).toEqual({ kind: 'navigate', to: '/settings/sbx' })
  })

  it('«Задать пароль» открывает профиль из параметра, иначе список', () => {
    expect(
      healthActionTarget('health.action.set_server_password', {}, undefined),
    ).toEqual({ kind: 'navigate', to: '/runs' })
    expect(
      healthActionTarget(
        'health.action.set_server_password',
        { profile: 'my-profile' },
        'server-password',
      ),
    ).toEqual({ kind: 'navigate', to: '/runs/my-profile' })
  })

  it('«Открыть сертификаты» одной песочницы ведёт на вкладку её карточки', () => {
    expect(
      healthActionTarget(
        'health.action.open_certificates',
        {},
        'sandbox-certificates',
      ),
    ).toEqual({ kind: 'navigate', to: '/environment/certificates' })
    expect(
      healthActionTarget(
        'health.action.open_certificates',
        { sandbox: 'demo-agent' },
        'sandbox-certificates',
      ),
    ).toEqual({
      kind: 'navigate',
      to: '/sandboxes/demo-agent',
      search: { tab: 'certificates' },
    })
  })

  it('«Применить заново» берёт хранилище из params.storeId; без него — пусто', () => {
    expect(
      healthActionTarget('health.action.apply_company_profile', {
        storeId: 'corp-nexus',
      }),
    ).toEqual({ kind: 'company', storeId: 'corp-nexus' })
    expect(
      healthActionTarget('health.action.apply_company_profile', {}),
    ).toEqual({ kind: 'company', storeId: '' })
    expect(
      healthActionTarget('health.action.apply_company_profile', {
        storeId: 42,
      }),
    ).toEqual({ kind: 'company', storeId: '' })
  })
})
