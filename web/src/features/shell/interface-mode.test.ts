// Тесты режима сотрудника (FR-APP-11, развивает FR-APP-08): состав пунктов
// меню по полю `modes`, скрытые адреса и шаги мастера. Целевая структура
// меню — 01.01.2027 (13.11.2).

import { describe, expect, it } from 'vitest'

import { navItems } from './nav'
import {
  SIMPLE_MODE_HIDDEN_STEPS,
  hiddenInSimpleMode,
  navItemsForMode,
} from './interface-mode'

describe('interface-mode (FR-APP-11)', () => {
  it('в полном режиме меню не меняется', () => {
    expect(navItemsForMode(navItems, false)).toEqual(navItems)
  })

  it('в режиме сотрудника — 6 пунктов и 13 листьев', () => {
    const items = navItemsForMode(navItems, true)
    expect(items.map((item) => item.id)).toEqual([
      'ready-images',
      'sandboxes-group',
      'environment',
      'network',
      'diagnostics',
      'settings',
    ])
    const leaves = items.flatMap((item) =>
      item.path ? [item.id] : (item.children ?? []).map((child) => child.id),
    )
    expect(leaves).toHaveLength(13)
    // «Готовые образы»: каталог и хранилища
    expect(
      items
        .find((item) => item.id === 'ready-images')
        ?.children?.map((child) => child.id),
    ).toEqual(['catalog', 'dist-stores'])
    // «Песочницы»: профили запуска и созданные
    expect(
      items
        .find((item) => item.id === 'sandboxes-group')
        ?.children?.map((child) => child.id),
    ).toEqual(['runs', 'sandboxes'])
    // «Ключи и провайдеры»: ключи, провайдеры, переменные, сертификаты
    expect(
      items
        .find((item) => item.id === 'environment')
        ?.children?.map((child) => child.id),
    ).toEqual([
      'env-keys',
      'env-providers',
      'env-variables',
      'env-certificates',
    ])
    // «Диагностика»: Доктор и Операции, без журнала демона
    expect(
      items
        .find((item) => item.id === 'diagnostics')
        ?.children?.map((child) => child.id),
    ).toEqual(['diagnostics-doctor', 'diagnostics-operations'])
    // «Настройки»: Приложение и sbx
    expect(
      items
        .find((item) => item.id === 'settings')
        ?.children?.map((child) => child.id),
    ).toEqual(['settings-app', 'settings-sbx'])
    // «Образы», «Обзор», «Интеграции» и «Библиотека» скрыты целиком
    expect(items.find((item) => item.id === 'images-group')).toBeUndefined()
    expect(items.find((item) => item.id === 'overview')).toBeUndefined()
    expect(items.find((item) => item.id === 'integrations')).toBeUndefined()
    expect(items.find((item) => item.id === 'library')).toBeUndefined()
  })

  it('в полном режиме — группы «Образы», «Интеграции», «Обзор» и «Библиотека»', () => {
    const items = navItemsForMode(navItems, false)
    expect(
      items
        .find((item) => item.id === 'images-group')
        ?.children?.map((child) => child.id),
    ).toEqual(['images', 'dist-tars', 'dist-builds'])
    expect(
      items
        .find((item) => item.id === 'integrations')
        ?.children?.map((child) => child.id),
    ).toEqual(['int-mcp', 'int-volumes', 'env-skills'])
    expect(
      items
        .find((item) => item.id === 'diagnostics')
        ?.children?.map((child) => child.id),
    ).toEqual([
      'diagnostics-doctor',
      'diagnostics-operations',
      'diagnostics-logs',
    ])
    expect(items.find((item) => item.id === 'overview')).toBeDefined()
    expect(items.find((item) => item.id === 'library')).toBeDefined()
  })

  it('скрытые в режиме сотрудника адреса — по границе сегмента; хранилища, сеть и ключи открыты', () => {
    const hidden = [
      '/images',
      '/images/dotnet10/build',
      '/library',
      '/integrations/volumes',
      '/integrations/mcp',
      '/diagnostics/logs',
      '/diagnostics/logs/extra',
      '/distribution/tars',
      '/distribution/builds',
      '/environment/skills',
    ]
    for (const path of hidden) {
      expect(hiddenInSimpleMode(path), path).toBe(true)
    }
    const open = [
      '/',
      '/catalog',
      '/runs',
      '/runs/new',
      '/sandboxes/demo',
      '/network',
      '/network?tab=access',
      '/environment/keys',
      '/environment/providers',
      '/environment/variables',
      '/environment/certificates',
      '/diagnostics',
      '/distribution/stores',
      '/distribution/stores/corp-nexus',
      '/settings',
      '/settings/sbx',
      '/operations/abc',
      '/onboarding',
      '/imagess',
      '/environment/skillss',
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
