// Тесты упрощённого режима интерфейса (FR-APP-08, T-3.11.4): состав пунктов
// меню, скрытые адреса и шаги мастера.

import { describe, expect, it } from 'vitest'

import { navItems } from './nav'
import {
  SIMPLE_MODE_HIDDEN_STEPS,
  hiddenInSimpleMode,
  navItemsForMode,
} from './interface-mode'

describe('interface-mode (FR-APP-08)', () => {
  it('в полном режиме меню не меняется', () => {
    expect(navItemsForMode(navItems, false)).toEqual(navItems)
  })

  it('в упрощённом остаются обзор, запуски, песочницы, хранилища, диагностика и настройки', () => {
    const items = navItemsForMode(navItems, true)
    expect(items.map((item) => item.id)).toEqual([
      'overview',
      'runs',
      'sandboxes',
      'dist-stores',
      'diagnostics',
      'settings',
    ])
    // Группа с единственным видимым пунктом стала самостоятельным пунктом
    const stores = items.find((item) => item.id === 'dist-stores')
    expect(stores?.path).toBe('/distribution/stores')
    expect(stores?.labelKey).toBe('nav.distributionStores')
    // «Интеграции» (MCP-серверы и Тома) в упрощённом режиме скрыты целиком
    expect(items.find((item) => item.id === 'integrations')).toBeUndefined()
    // Группы с несколькими пунктами остались группами
    expect(
      items
        .find((item) => item.id === 'diagnostics')
        ?.children?.map((child) => child.id),
    ).toEqual([
      'diagnostics-doctor',
      'diagnostics-operations',
      'diagnostics-logs',
    ])
    expect(
      items
        .find((item) => item.id === 'settings')
        ?.children?.map((child) => child.id),
    ).toEqual(['settings-app', 'settings-sbx'])
  })

  it('скрытые адреса — по границе сегмента; хранилища и журнал операций открыты', () => {
    const hidden = [
      '/images',
      '/images/dotnet10/build',
      '/network',
      '/environment/keys',
      '/integrations/volumes',
      '/distribution/tars',
      '/distribution/builds',
      '/integrations/mcp',
    ]
    for (const path of hidden) {
      expect(hiddenInSimpleMode(path), path).toBe(true)
    }
    const open = [
      '/',
      '/runs',
      '/runs/new',
      '/sandboxes/demo',
      '/diagnostics',
      '/diagnostics/logs',
      '/distribution/stores',
      '/distribution/stores/corp-nexus',
      '/settings',
      '/settings/sbx',
      '/operations/abc',
      '/onboarding',
      '/imagess',
    ]
    for (const path of open) {
      expect(hiddenInSimpleMode(path), path).toBe(false)
    }
  })

  it('в мастере режима сотрудника скрыты шаги про образ, SSH, политику, телеметрию, библиотеку и профиль', () => {
    expect([...SIMPLE_MODE_HIDDEN_STEPS].sort()).toEqual([
      'image',
      'library',
      'policy',
      'profile',
      'ssh',
      'telemetry',
    ])
    // Ключ модели и подключение хранилища в режиме сотрудника видны
    expect(SIMPLE_MODE_HIDDEN_STEPS.has('key')).toBe(false)
    expect(SIMPLE_MODE_HIDDEN_STEPS.has('store')).toBe(false)
  })
})
