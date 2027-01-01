// Тесты истории посещений (FR-NAV-02/03/04, T-3.14.24): кольцевой список
// записей, названия страниц, переходы назад/вперёд, замена без новой записи,
// очистка «вперёд» новым переходом.

import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import '@/app/i18n-namespaces'
import { i18n } from '@/app/i18n'

import {
  MAX_TRAIL_RECORDS,
  RECENT_PAGES_LIMIT,
  entries,
  getNavigationSnapshot,
  recentEntries,
  record,
  resetHistoryTrail,
  titleFor,
} from './history-trail'

function loc(
  index: number,
  href: string,
  pathname = href.split('?')[0] ?? href,
  search = href.includes('?') ? `?${href.split('?')[1] ?? ''}` : '',
) {
  return { index, key: `k${index}`, href, pathname, search }
}

beforeEach(() => {
  resetHistoryTrail()
})

afterEach(async () => {
  await i18n.changeLanguage('ru')
  resetHistoryTrail()
})

describe('history-trail: записи и переходы (T-3.14.24)', () => {
  it('push добавляет запись, replace правит текущую, возврат двигает указатель', () => {
    record(loc(0, '/diagnostics'), 'replace')
    record(loc(1, '/operations', '/operations'), 'push')
    record(loc(2, '/runs'), 'push')

    expect(entries().map((entry) => entry.href)).toEqual([
      '/diagnostics',
      '/operations',
      '/runs',
    ])
    expect(entries().map((entry) => entry.title)).toEqual([
      'Доктор',
      'Операции',
      'Профили запуска',
    ])
    expect(getNavigationSnapshot().canGoBack).toBe(true)
    expect(getNavigationSnapshot().canGoForward).toBe(false)
    expect(getNavigationSnapshot().previous?.href).toBe('/operations')

    // Вкладка (replace) не добавляет запись и меняет адрес текущей
    record(loc(2, '/network?tab=access', '/network', '?tab=access'), 'replace')
    expect(entries()).toHaveLength(3)
    expect(entries()[2]?.href).toBe('/network?tab=access')
    expect(getNavigationSnapshot().current?.href).toBe('/network?tab=access')

    // Назад: указатель на предыдущей записи, впереди есть запись
    record(loc(1, '/operations'), 'back')
    expect(getNavigationSnapshot().canGoBack).toBe(true)
    expect(getNavigationSnapshot().canGoForward).toBe(true)
    expect(getNavigationSnapshot().previous?.href).toBe('/diagnostics')
    expect(getNavigationSnapshot().next?.href).toBe('/network?tab=access')

    // Вперёд
    record(loc(2, '/network?tab=access', '/network', '?tab=access'), 'forward')
    expect(getNavigationSnapshot().next).toBeNull()
  })

  it('новый переход после возврата убирает записи «вперёд»', () => {
    record(loc(0, '/diagnostics'), 'replace')
    record(loc(1, '/operations'), 'push')
    record(loc(2, '/runs'), 'push')
    record(loc(1, '/operations'), 'back')
    expect(getNavigationSnapshot().canGoForward).toBe(true)

    record(loc(2, '/sandboxes'), 'push')
    expect(getNavigationSnapshot().canGoForward).toBe(false)
    expect(entries().map((entry) => entry.href)).toEqual([
      '/diagnostics',
      '/operations',
      '/sandboxes',
    ])
  })

  it('последние страницы — до текущей, новые сверху, без текущей', () => {
    record(loc(0, '/diagnostics'), 'replace')
    record(loc(1, '/operations'), 'push')
    record(loc(2, '/runs'), 'push')
    record(loc(3, '/sandboxes'), 'push')

    const recent = recentEntries()
    expect(recent.map((entry) => entry.href)).toEqual([
      '/runs',
      '/operations',
      '/diagnostics',
    ])
    expect(recent[0]?.title).toBe('Профили запуска')
    expect(recent).toHaveLength(3)
  })

  it('кольцо хранит не больше MAX_TRAIL_RECORDS последних записей', () => {
    record(loc(0, '/diagnostics'), 'replace')
    for (let index = 1; index <= MAX_TRAIL_RECORDS + 5; index += 1) {
      record(loc(index, `/operations`), 'push')
    }
    const list = entries()
    expect(list).toHaveLength(MAX_TRAIL_RECORDS)
    expect(list[0]?.index).toBe(6)
    expect(list[list.length - 1]?.index).toBe(MAX_TRAIL_RECORDS + 5)
    expect(recentEntries()).toHaveLength(RECENT_PAGES_LIMIT)
  })

  it('название страницы считает вложенность и вкладки', () => {
    expect(titleFor('/diagnostics')).toBe('Доктор')
    expect(titleFor('/settings')).toBe('Настройки приложения')
    expect(titleFor('/settings/sbx')).toBe('Настройки sbx')
    expect(titleFor('/sandboxes', '?tab=network')).toBe('Созданные песочницы')
    expect(titleFor('/sandboxes/dotnet10', '?tab=network')).toBe(
      'Песочницы › dotnet10 › Сеть',
    )
    expect(titleFor('/images', '?image=dotnet10&tab=source')).toBe(
      'Образы › dotnet10 › Исходник',
    )
    expect(titleFor('/runs/dotnet10')).toBe(
      'Песочницы › Профили запуска › dotnet10',
    )
    expect(titleFor('/distribution/stores/corp-nexus')).toBe(
      'Готовые образы › Хранилища › corp-nexus',
    )
  })

  it('название пересчитывается под язык интерфейса', async () => {
    record(loc(0, '/diagnostics'), 'replace')
    expect(entries()[0]?.title).toBe('Доктор')
    await i18n.changeLanguage('en')
    expect(entries()[0]?.title).toBe('Doctor')
  })
})
