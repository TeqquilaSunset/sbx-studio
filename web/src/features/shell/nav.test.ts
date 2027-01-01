// Тесты крошек и названий страниц (FR-NAV-01, D-79, 6.3): у страниц верхнего
// уровня крошек нет — заголовок остаётся один; у вложенных экранов —
// раздел › объект › вкладка со ссылками на уровни. Целевая структура меню —
// 01.01.2027 (T-3.14.2, T-3.14.27).

import { describe, expect, it } from 'vitest'

import '@/app/i18n-namespaces'
import { i18n } from '@/app/i18n'

import {
  breadcrumbsFor,
  crumbText,
  pageTitleFor,
  withoutObjectCrumbs,
} from './breadcrumbs'
import { activeNavId, navItems } from './nav'

function labels(path: string, search?: Record<string, unknown>): string[] {
  return breadcrumbsFor(path, search).map(crumbText)
}

describe('breadcrumbsFor (T-3.14.21)', () => {
  it('страницы верхнего уровня крошек не имеют', () => {
    for (const path of [
      '/',
      '/catalog',
      '/runs',
      '/sandboxes',
      '/library',
      '/images',
      '/network',
      '/environment/keys',
      '/environment/providers',
      '/environment/variables',
      '/environment/certificates',
      '/environment/skills',
      '/integrations/mcp',
      '/integrations/volumes',
      '/diagnostics',
      '/diagnostics/logs',
      '/operations',
      '/settings',
      '/settings/sbx',
      '/distribution/stores',
      '/distribution/tars',
      '/distribution/builds',
    ]) {
      expect(breadcrumbsFor(path), path).toEqual([])
    }
  })

  it('карточка песочницы: раздел › объект › вкладка', () => {
    const crumbs = breadcrumbsFor('/sandboxes/dotnet10', { tab: 'network' })
    expect(crumbs.map(crumbText)).toEqual(['Песочницы', 'dotnet10', 'Сеть'])
    expect(crumbs.map((crumb) => crumb.kind)).toEqual([
      'section',
      'object',
      'tab',
    ])
    expect(crumbs[0]?.to).toBe('/sandboxes')
    expect(crumbs[1]?.to).toBe('/sandboxes/dotnet10')
    expect(crumbs[2]?.to).toBeUndefined()
  })

  it('вкладка по умолчанию — «Обзор»; неизвестная вкладка — тоже', () => {
    expect(labels('/sandboxes/dotnet10')).toEqual([
      'Песочницы',
      'dotnet10',
      'Обзор',
    ])
    expect(labels('/sandboxes/dotnet10', { tab: 'state' })).toEqual([
      'Песочницы',
      'dotnet10',
      'Обзор',
    ])
  })

  it('имя объекта в крошке декодируется', () => {
    expect(
      breadcrumbsFor('/sandboxes/%D1%82%D0%B5%D1%81%D1%82')[1]?.label,
    ).toBe('тест')
  })

  it('редактор образа: «Образы › dotnet10 › Основное» и вкладка из адреса', () => {
    expect(labels('/images', { image: 'dotnet10' })).toEqual([
      'Образы',
      'dotnet10',
      'Основное',
    ])
    expect(labels('/images', { image: 'dotnet10', tab: 'source' })).toEqual([
      'Образы',
      'dotnet10',
      'Исходник',
    ])
    // Список образов без параметра image крошек не имеет
    expect(breadcrumbsFor('/images')).toEqual([])
  })

  it('сборка образа и новый образ', () => {
    expect(labels('/images/dotnet10/build')).toEqual([
      'Образы',
      'dotnet10',
      'Сборка',
    ])
    expect(labels('/images/new')).toEqual(['Образы', 'Новый образ'])
  })

  it('профили запуска: «Песочницы › Профили запуска › …»', () => {
    expect(labels('/runs/new')).toEqual([
      'Песочницы',
      'Профили запуска',
      'Новый профиль',
    ])
    expect(labels('/runs/dotnet10')).toEqual([
      'Песочницы',
      'Профили запуска',
      'dotnet10',
    ])
  })

  it('провайдер, хранилище и операция', () => {
    expect(labels('/environment/providers/new')).toEqual([
      'Ключи и провайдеры',
      'Провайдеры',
      'Новый провайдер',
    ])
    expect(labels('/environment/providers/corp')).toEqual([
      'Ключи и провайдеры',
      'Провайдеры',
      'corp',
    ])
    expect(labels('/distribution/stores/corp-nexus')).toEqual([
      'Готовые образы',
      'Хранилища',
      'corp-nexus',
    ])
    expect(labels('/operations/abc')).toEqual([
      'Диагностика',
      'Операции',
      'abc',
    ])
  })

  it('без имени несуществующего объекта остаются только разделы', () => {
    const crumbs = withoutObjectCrumbs(
      breadcrumbsFor('/sandboxes/ghost', { tab: 'network' }),
    )
    expect(crumbs.map(crumbText)).toEqual(['Песочницы'])
    expect(
      withoutObjectCrumbs(breadcrumbsFor('/distribution/stores/ghost')).map(
        crumbText,
      ),
    ).toEqual(['Готовые образы', 'Хранилища'])
  })

  it('адрес вне меню крошек не имеет', () => {
    for (const path of ['/gallery', '/onboarding', '/login', '/catalog-old']) {
      expect(breadcrumbsFor(path), path).toEqual([])
    }
  })

  it('скрытый в режиме сотрудника раздел крошек не имеет', () => {
    const simpleItems = navItems.filter(
      (item) => !item.modes || item.modes.includes('simple'),
    )
    expect(
      breadcrumbsFor('/images', { image: 'dotnet10' }, simpleItems),
    ).toEqual([])
    // Видимая карточка песочницы — с крошками
    expect(labels('/sandboxes/dotnet10')).toEqual([
      'Песочницы',
      'dotnet10',
      'Обзор',
    ])
  })
})

describe('pageTitleFor (T-3.14.21)', () => {
  it('страницы верхнего уровня — короткое название из меню', async () => {
    await i18n.changeLanguage('ru')
    expect(pageTitleFor('/diagnostics')).toBe('Доктор')
    expect(pageTitleFor('/operations')).toBe('Операции')
    expect(pageTitleFor('/settings')).toBe('Настройки приложения')
    expect(pageTitleFor('/settings/sbx')).toBe('Настройки sbx')
    expect(pageTitleFor('/sandboxes')).toBe('Созданные песочницы')
    expect(pageTitleFor('/catalog')).toBe('Каталог')
    expect(pageTitleFor('/runs')).toBe('Профили запуска')
  })

  it('вложенные экраны — крошки через разделитель', () => {
    expect(pageTitleFor('/sandboxes/dotnet10', { tab: 'network' })).toBe(
      'Песочницы › dotnet10 › Сеть',
    )
    expect(pageTitleFor('/runs/dotnet10')).toBe(
      'Песочницы › Профили запуска › dotnet10',
    )
  })

  it('скрытое имя объекта не называется', () => {
    expect(pageTitleFor('/sandboxes/ghost', undefined, navItems, true)).toBe(
      'Песочницы',
    )
  })
})

describe('activeNavId', () => {
  it('подсвечивает пункт с самым длинным путём-префиксом', () => {
    expect(activeNavId('/settings/sbx')).toBe('settings-sbx')
    expect(activeNavId('/settings')).toBe('settings-app')
    expect(activeNavId('/sandboxes/dotnet10')).toBe('sandboxes')
    expect(activeNavId('/unknown')).toBeNull()
  })
})
