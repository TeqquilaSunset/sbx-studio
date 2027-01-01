// Тесты пути к экрану для верхней строки (T-3.12.24): раздел-владелец, пункт
// меню и хвост адреса — известные подэкраны ключом словаря, имя объекта
// сегментом, адрес вне меню — пустой путь. Целевая структура меню —
// 01.01.2027 (T-3.14.2, T-3.14.27).

import { describe, expect, it } from 'vitest'

import { sectionTrail } from './nav'

describe('sectionTrail (T-3.12.24)', () => {
  it('вложенный пункт: владелец, пункт, хвоста нет', () => {
    expect(sectionTrail('/environment/keys')).toEqual({
      ownerKey: 'nav.keysProviders',
      leafKey: 'nav.environmentKeys',
      tailKey: null,
      tail: null,
    })
  })

  it('пункт верхнего уровня: владельца нет', () => {
    expect(sectionTrail('/network')).toEqual({
      ownerKey: null,
      leafKey: 'nav.network',
      tailKey: null,
      tail: null,
    })
    expect(sectionTrail('/library')).toEqual({
      ownerKey: null,
      leafKey: 'nav.library',
      tailKey: null,
      tail: null,
    })
  })

  it('«Профили запуска» и «Созданные» — пункты группы «Песочницы»', () => {
    expect(sectionTrail('/runs')).toEqual({
      ownerKey: 'nav.sandboxes',
      leafKey: 'nav.runs',
      tailKey: null,
      tail: null,
    })
    expect(sectionTrail('/sandboxes')).toEqual({
      ownerKey: 'nav.sandboxes',
      leafKey: 'nav.sandboxesCreated',
      tailKey: null,
      tail: null,
    })
  })

  it('имя объекта — хвост адреса', () => {
    expect(sectionTrail('/sandboxes/dotnet10')).toEqual({
      ownerKey: 'nav.sandboxes',
      leafKey: 'nav.sandboxesCreated',
      tailKey: null,
      tail: 'dotnet10',
    })
  })

  it('каталог и хранилища — пункты группы «Готовые образы»', () => {
    expect(sectionTrail('/catalog')).toEqual({
      ownerKey: 'nav.readyImages',
      leafKey: 'nav.catalog',
      tailKey: null,
      tail: null,
    })
    expect(sectionTrail('/distribution/stores/corp')).toEqual({
      ownerKey: 'nav.readyImages',
      leafKey: 'nav.distributionStores',
      tailKey: null,
      tail: 'corp',
    })
  })

  it('известные подэкраны — ключ словаря вместо сегмента адреса', () => {
    expect(sectionTrail('/runs/new')).toEqual({
      ownerKey: 'nav.sandboxes',
      leafKey: 'nav.runs',
      tailKey: 'nav.runNew',
      tail: null,
    })
    expect(sectionTrail('/environment/providers/new')).toEqual({
      ownerKey: 'nav.keysProviders',
      leafKey: 'nav.environmentProviders',
      tailKey: 'nav.providerNew',
      tail: null,
    })
    expect(sectionTrail('/images/new')).toEqual({
      ownerKey: 'nav.images',
      leafKey: 'nav.images',
      tailKey: 'nav.imageNew',
      tail: null,
    })
  })

  it('экран сборки принадлежит образу: /images/<id>/build показывает только <id>', () => {
    expect(sectionTrail('/images/dotnet10/build')).toEqual({
      ownerKey: 'nav.images',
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
    for (const path of ['/gallery', '/onboarding', '/login', '/catalog-old']) {
      expect(sectionTrail(path), path).toEqual({
        ownerKey: null,
        leafKey: null,
        tailKey: null,
        tail: null,
      })
    }
  })

  it('«Тома» и «Навыки агентов» — пункты группы «Интеграции»', () => {
    expect(sectionTrail('/integrations/volumes')).toEqual({
      ownerKey: 'nav.integrations',
      leafKey: 'nav.volumes',
      tailKey: null,
      tail: null,
    })
    expect(sectionTrail('/environment/skills')).toEqual({
      ownerKey: 'nav.integrations',
      leafKey: 'nav.skills',
      tailKey: null,
      tail: null,
    })
  })

  it('«Шаблоны и тары» и «История сборок» — пункты группы «Образы»', () => {
    expect(sectionTrail('/distribution/tars')).toEqual({
      ownerKey: 'nav.images',
      leafKey: 'nav.distributionTars',
      tailKey: null,
      tail: null,
    })
    expect(sectionTrail('/distribution/builds')).toEqual({
      ownerKey: 'nav.images',
      leafKey: 'nav.dist-builds',
      tailKey: null,
      tail: null,
    })
  })
})
