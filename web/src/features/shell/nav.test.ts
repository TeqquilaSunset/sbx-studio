// Тесты пути к экрану для верхней строки (T-3.12.24): раздел-владелец, пункт
// меню и хвост адреса — известные подэкраны ключом словаря, имя объекта
// сегментом, адрес вне меню — пустой путь.

import { describe, expect, it } from 'vitest'

import { sectionTrail } from './nav'

describe('sectionTrail (T-3.12.24)', () => {
  it('вложенный пункт: владелец, пункт, хвоста нет', () => {
    expect(sectionTrail('/environment/keys')).toEqual({
      ownerKey: 'nav.environment',
      leafKey: 'nav.environmentKeys',
      tailKey: null,
      tail: null,
    })
  })

  it('пункт верхнего уровня: владельца нет', () => {
    expect(sectionTrail('/sandboxes')).toEqual({
      ownerKey: null,
      leafKey: 'nav.sandboxes',
      tailKey: null,
      tail: null,
    })
  })

  it('имя объекта — хвост адреса', () => {
    expect(sectionTrail('/sandboxes/dotnet10')).toEqual({
      ownerKey: null,
      leafKey: 'nav.sandboxes',
      tailKey: null,
      tail: 'dotnet10',
    })
  })

  it('известные подэкраны — ключ словаря вместо сегмента адреса', () => {
    expect(sectionTrail('/runs/new')).toEqual({
      ownerKey: null,
      leafKey: 'nav.runs',
      tailKey: 'nav.runNew',
      tail: null,
    })
    expect(sectionTrail('/environment/providers/new')).toEqual({
      ownerKey: 'nav.environment',
      leafKey: 'nav.environmentProviders',
      tailKey: 'nav.providerNew',
      tail: null,
    })
    expect(sectionTrail('/images/new')).toEqual({
      ownerKey: null,
      leafKey: 'nav.images',
      tailKey: 'nav.imageNew',
      tail: null,
    })
  })

  it('экран сборки принадлежит образу: /images/<id>/build показывает только <id>', () => {
    expect(sectionTrail('/images/dotnet10/build')).toEqual({
      ownerKey: null,
      leafKey: 'nav.images',
      tailKey: null,
      tail: 'dotnet10',
    })
  })

  it('хвост адреса декодируется', () => {
    expect(sectionTrail('/sandboxes/%D1%82%D0%B5%D1%81%D1%82').tail).toBe(
      'тест',
    )
  })

  it('журнал операций: только раздел, идентификатор операции не показывается', () => {
    expect(sectionTrail('/operations/abc')).toEqual({
      ownerKey: null,
      leafKey: 'nav.operations',
      tailKey: null,
      tail: null,
    })
  })

  it('адрес вне меню — пустой путь', () => {
    for (const path of ['/gallery', '/onboarding', '/login']) {
      expect(sectionTrail(path), path).toEqual({
        ownerKey: null,
        leafKey: null,
        tailKey: null,
        tail: null,
      })
    }
  })

  it('«Тома» — пункт группы «Интеграции»', () => {
    expect(sectionTrail('/integrations/volumes')).toEqual({
      ownerKey: 'nav.integrations',
      leafKey: 'nav.volumes',
      tailKey: null,
      tail: null,
    })
  })
})
