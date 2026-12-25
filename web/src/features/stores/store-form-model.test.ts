// Тесты модели формы хранилища (T-3.12.16): разбор адреса Nexus одной
// строкой на реестр, файловое хранилище и префикс пути, слуг идентификатора
// из названия с транслитерацией и подбор свободного идентификатора.

import { describe, expect, it } from 'vitest'

import { parseNexusAddress, slugFromTitle, uniqueStoreId } from './model'

describe('parseNexusAddress', () => {
  it('домен без пути — реестр OCI', () => {
    expect(parseNexusAddress('nexus.corp.local')).toEqual({
      kind: 'oci',
      endpoint: 'nexus.corp.local',
      pathPrefix: '',
      fileType: null,
      repository: '',
    })
  })

  it('домен с портом — реестр OCI с портом', () => {
    expect(parseNexusAddress('nexus.corp.local:8443')).toEqual({
      kind: 'oci',
      endpoint: 'nexus.corp.local:8443',
      pathPrefix: '',
      fileType: null,
      repository: '',
    })
  })

  it('схема https отбрасывается у реестра', () => {
    expect(parseNexusAddress('https://nexus.corp.local')).toEqual({
      kind: 'oci',
      endpoint: 'nexus.corp.local',
      pathPrefix: '',
      fileType: null,
      repository: '',
    })
  })

  it('путь /repository/<имя> — файловое хранилище Nexus raw', () => {
    expect(
      parseNexusAddress(
        'https://nexus.corp.local:8443/repository/sbx-templates',
      ),
    ).toEqual({
      kind: 'file',
      endpoint: 'https://nexus.corp.local:8443',
      pathPrefix: '',
      fileType: 'nexus-raw',
      repository: 'sbx-templates',
    })
  })

  it('вложенный репозиторий файлового хранилища сохраняет путь через /', () => {
    expect(
      parseNexusAddress('https://host/repository/sbx/templates'),
    ).toMatchObject({
      kind: 'file',
      fileType: 'nexus-raw',
      repository: 'sbx/templates',
    })
  })

  it('иной путь — реестр OCI с префиксом пути', () => {
    expect(parseNexusAddress('https://host/repo/x')).toEqual({
      kind: 'oci',
      endpoint: 'host',
      pathPrefix: '/repo/x',
      fileType: null,
      repository: '',
    })
  })

  it('пробелы по краям обрезаются', () => {
    expect(parseNexusAddress('  nexus.corp.local  ')).toMatchObject({
      kind: 'oci',
      endpoint: 'nexus.corp.local',
    })
  })

  it('пустая строка, иная схема и сегмент с пробелом не разбираются', () => {
    expect(parseNexusAddress('')).toBeNull()
    expect(parseNexusAddress('   ')).toBeNull()
    expect(parseNexusAddress('ftp://x')).toBeNull()
    expect(parseNexusAddress('host/a b')).toBeNull()
  })
})

describe('slugFromTitle', () => {
  it('кириллица и латиница переводятся в слуг через дефис', () => {
    expect(slugFromTitle('Мой Nexus')).toBe('moi-nexus')
  })

  it('длинное кириллическое название транслитерируется', () => {
    const slug = slugFromTitle('Корпоративный реестр')
    expect(slug).toBe('korporativnyi-reestr')
    expect(slug).toMatch(/^[a-z0-9-]+$/)
  })

  it('без букв и цифр — запасной идентификатор store', () => {
    expect(slugFromTitle('!!')).toBe('store')
  })

  it('слуг ограничен 41 символом', () => {
    expect(slugFromTitle('a'.repeat(60))).toHaveLength(41)
  })
})

describe('uniqueStoreId', () => {
  it('свободный идентификатор остаётся как есть', () => {
    expect(uniqueStoreId('my-store', ['other'])).toBe('my-store')
  })

  it('занятый получает -2, а занятые и -2 — -3', () => {
    expect(uniqueStoreId('my-store', ['my-store'])).toBe('my-store-2')
    expect(uniqueStoreId('my-store', ['my-store', 'my-store-2'])).toBe(
      'my-store-3',
    )
  })
})
