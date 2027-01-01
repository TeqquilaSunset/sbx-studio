// Тесты модели каталога готовых образов (T-3.14.5, T-3.14.9, FR-REG-15/17):
// сравнение версий, состояние строки (загружен/запущен/новая версия), поиск,
// сортировка и адрес настроек запуска.

import { describe, expect, it } from 'vitest'

import type {
  CatalogItem,
  ProfileView,
  SandboxSummary,
  TemplateView,
} from '@/shared/api/contracts'

import {
  AGENT_DATA_VOLUME_PATH,
  buildCatalogRows,
  compareVersions,
  imagePersistsAgentData,
  latestNewerVersion,
  parseCatalogSearch,
  releaseUpdatesFor,
  rowMatchesQuery,
  rowStateOf,
  runSettingsTarget,
  sortCatalogRows,
  templateForRelease,
  type CatalogEntry,
} from './model'

function item(overrides: Partial<CatalogItem> = {}): CatalogItem {
  return {
    image: 'dotnet10',
    version: '1.0.0',
    title: '.NET 10 SDK + OpenCode',
    size: 1000,
    createdAt: '2026-12-13T08:07:42.000Z',
    digest: 'sha256:abc',
    reference: 'nexus.corp.local:8443/sbx/dotnet10:1.0.0',
    present: false,
    published: false,
    ...overrides,
  }
}

function entry(
  storeId: string,
  overrides: Partial<CatalogItem> = {},
): CatalogEntry {
  return {
    storeId,
    storeTitle: storeId === 'corp' ? 'Корпоративный Nexus' : 'Резерв',
    storeKind: 'oci',
    item: item(overrides),
  }
}

function template(
  reference: string,
  images: string[],
  tag: string,
): TemplateView {
  const cut = reference.lastIndexOf(':')
  return {
    reference,
    repository: cut === -1 ? reference : reference.slice(0, cut),
    tag,
    digest: 'sha256:tpl',
    size: 100,
    flavor: null,
    createdAt: '2026-12-16T09:00:00.000Z',
    images,
    sandboxes: [],
  }
}

function profileView(
  overrides: Partial<ProfileView['profile']> = {},
  sandbox: ProfileView['sandbox'] = null,
): ProfileView {
  return {
    profile: {
      schema: 1,
      id: 'p1',
      title: 'Профиль',
      image: 'dotnet10',
      imageVersion: '1.0.0',
      autostart: false,
      ...overrides,
    },
    sandbox,
    address: null,
  }
}

function sandbox(overrides: Partial<SandboxSummary> = {}): SandboxSummary {
  return {
    name: 'dotnet10',
    id: 'sbx-1',
    agent: 'shell',
    status: 'running',
    lastUsedAt: '2026-12-16T10:00:00.000Z',
    mounts: [],
    workspaces: [],
    createdAt: '2026-12-16T09:00:00.000Z',
    detached: false,
    cpus: null,
    memory: null,
    memoryMib: null,
    ...overrides,
  }
}

describe('compareVersions', () => {
  it('сравнивает по сегментам: числовые как числа, иначе строкой', () => {
    expect(compareVersions('1.10.0', '1.9.0')).toBe(1)
    expect(compareVersions('1.9.0', '1.10.0')).toBe(-1)
    expect(compareVersions('1.0.0', '1.0.0')).toBe(0)
    expect(compareVersions('1.0', '1.0.0')).toBe(0)
    expect(compareVersions('2.0.0', '1.9.9')).toBe(1)
    expect(compareVersions('1.0.0-rc1', '1.0.0')).toBe(1)
    expect(compareVersions('1.0.0-alpha', '1.0.0-beta')).toBe(-1)
  })
})

describe('templateForRelease', () => {
  it('сопоставляет по образам шаблона и тегу, предпочитает канонический docker.io', () => {
    const templates = [
      template('nexus.local/sbx/dotnet10:1.0.0', ['dotnet10'], '1.0.0'),
      template('docker.io/library/dotnet10:1.0.0', ['dotnet10'], '1.0.0'),
      template('docker.io/library/dotnet10:2.0.0', ['dotnet10'], '2.0.0'),
    ]
    expect(templateForRelease(templates, 'dotnet10', '1.0.0')?.reference).toBe(
      'docker.io/library/dotnet10:1.0.0',
    )
    expect(templateForRelease(templates, 'dotnet10', '2.0.0')?.reference).toBe(
      'docker.io/library/dotnet10:2.0.0',
    )
    expect(templateForRelease(templates, 'dotnet10', '0.9.0')).toBeNull()
  })

  it('узнаёт шаблон по имени репозитория, если список образов пуст', () => {
    const templates = [
      template('nexus.local:8443/sbx/dotnet10:1.0.0', [], '1.0.0'),
    ]
    expect(templateForRelease(templates, 'dotnet10', '1.0.0')).not.toBeNull()
  })
})

describe('buildCatalogRows и состояние строки', () => {
  it('загружен: present выпуска, шаблон или запись образа библиотеки той же версии', () => {
    const rows = buildCatalogRows({
      entries: [
        entry('corp', { image: 'a', present: true }),
        entry('corp', { image: 'b', present: false }),
        entry('corp', { image: 'c', present: false }),
        entry('corp', { image: 'd', present: false }),
      ],
      templates: [template('docker.io/library/b:1.0.0', ['b'], '1.0.0')],
      libraryImages: [{ id: 'c', version: '1.0.0' }],
      profiles: [],
      sandboxes: [],
    })
    const states = Object.fromEntries(
      rows.map((row) => [row.item.image, row.state]),
    )
    expect(states).toEqual({
      a: 'loaded',
      b: 'loaded',
      c: 'loaded',
      d: 'notLoaded',
    })
  })

  it('есть новая версия: в своде каталогов того же образа больше по сегментам', () => {
    const rows = buildCatalogRows({
      entries: [
        entry('corp', { image: 'dotnet10', version: '1.9.0' }),
        entry('backup', { image: 'dotnet10', version: '1.10.0' }),
        entry('corp', { image: 'other', version: '1.0.0' }),
      ],
      templates: [],
      libraryImages: [],
      profiles: [],
      sandboxes: [],
    })
    const byKey = new Map(rows.map((row) => [row.key, row]))
    expect(byKey.get('corp:dotnet10:1.9.0')?.state).toBe('newer')
    expect(byKey.get('backup:dotnet10:1.10.0')?.state).toBe('notLoaded')
    expect(byKey.get('corp:other:1.0.0')?.state).toBe('notLoaded')
  })

  it('запущен: профиль того же образа и версии с работающей песочницей; приоритет выше новых версий', () => {
    const rows = buildCatalogRows({
      entries: [
        entry('corp', { image: 'dotnet10', version: '1.0.0' }),
        entry('corp', { image: 'dotnet10', version: '2.0.0' }),
        entry('corp', { image: 'legacy', version: '1.0.0' }),
      ],
      templates: [],
      libraryImages: [],
      profiles: [
        profileView(
          { image: 'dotnet10', imageVersion: '1.0.0' },
          { name: 'dotnet10', state: 'running', agent: 'opencode' },
        ),
        // Профиль без версии не сопоставляется однозначно
        profileView(
          { image: 'legacy', imageVersion: null },
          { name: 'legacy', state: 'running', agent: 'shell' },
        ),
      ],
      sandboxes: [sandbox({ name: 'dotnet10', status: 'running' })],
    })
    const byVersion = new Map(
      rows
        .filter((row) => row.item.image === 'dotnet10')
        .map((row) => [row.item.version, row]),
    )
    expect(byVersion.get('1.0.0')?.state).toBe('running')
    expect(byVersion.get('2.0.0')?.state).toBe('notLoaded')
    expect(rows.find((row) => row.item.image === 'legacy')?.state).toBe(
      'notLoaded',
    )
  })

  it('запущен и по списку песочниц, если песочница профиля отмечена работающей', () => {
    const rows = buildCatalogRows({
      entries: [entry('corp', { image: 'dotnet10', version: '1.0.0' })],
      templates: [],
      libraryImages: [],
      profiles: [
        profileView(
          { image: 'dotnet10', imageVersion: '1.0.0' },
          { name: 'dotnet10', state: 'stopped', agent: 'opencode' },
        ),
      ],
      sandboxes: [sandbox({ name: 'dotnet10', status: 'running' })],
    })
    expect(rows[0]?.state).toBe('running')
  })

  it('приоритет состояний: запущен → новая версия → загружен → не загружен', () => {
    expect(rowStateOf({ running: true, newer: true, loaded: false })).toBe(
      'running',
    )
    expect(rowStateOf({ running: false, newer: true, loaded: true })).toBe(
      'newer',
    )
    expect(rowStateOf({ running: false, newer: false, loaded: true })).toBe(
      'loaded',
    )
    expect(rowStateOf({ running: false, newer: false, loaded: false })).toBe(
      'notLoaded',
    )
  })

  it('запуск без загрузки поддерживается только реестром OCI', () => {
    const rows = buildCatalogRows({
      entries: [entry('corp'), { ...entry('backup'), storeKind: 'file' }],
      templates: [],
      libraryImages: [],
      profiles: [],
      sandboxes: [],
    })
    expect(rows.find((row) => row.storeId === 'corp')?.useSupported).toBe(true)
    expect(rows.find((row) => row.storeId === 'backup')?.useSupported).toBe(
      false,
    )
  })
})

describe('поиск и сортировка', () => {
  const rows = buildCatalogRows({
    entries: [
      entry('corp', {
        image: 'dotnet10',
        title: '.NET 10 SDK',
        version: '1.0.0',
        size: 300,
        createdAt: '2026-12-13T08:00:00.000Z',
      }),
      entry('backup', {
        image: 'opencode',
        title: 'OpenCode',
        version: '0.1.0',
        size: 100,
        createdAt: null,
      }),
      entry('corp', {
        image: 'tools',
        title: 'Инструменты',
        version: '2.0.0',
        size: null,
        createdAt: '2026-12-10T08:00:00.000Z',
      }),
    ],
    templates: [],
    libraryImages: [],
    profiles: [],
    sandboxes: [],
  })

  it('ищет по образу, названию, версии и хранилищу', () => {
    expect(rowMatchesQuery(rows[0]!, 'dotnet')).toBe(true)
    expect(rowMatchesQuery(rows[0]!, '.net 10')).toBe(true)
    expect(rowMatchesQuery(rows[0]!, '0.1.0')).toBe(false)
    expect(rowMatchesQuery(rows[1]!, 'резерв')).toBe(true)
    expect(rowMatchesQuery(rows[1]!, 'корпоративный')).toBe(false)
    expect(rowMatchesQuery(rows[0]!, '   ')).toBe(true)
  })

  it('сортирует по имени, дате и размеру с переключением направления; пустые — в конце', () => {
    const keys = (
      sort: 'name' | 'date' | 'size',
      dir: 'asc' | 'desc',
    ): string[] =>
      sortCatalogRows(rows, sort, dir, 'ru').map((row) => row.item.image)
    expect(keys('name', 'asc')).toEqual(['dotnet10', 'tools', 'opencode'])
    expect(keys('name', 'desc')).toEqual(['opencode', 'tools', 'dotnet10'])
    expect(keys('date', 'desc')).toEqual(['dotnet10', 'tools', 'opencode'])
    expect(keys('date', 'asc')).toEqual(['tools', 'dotnet10', 'opencode'])
    expect(keys('size', 'asc')).toEqual(['opencode', 'dotnet10', 'tools'])
    expect(keys('size', 'desc')).toEqual(['dotnet10', 'opencode', 'tools'])
  })
})

describe('адрес настроек запуска и разбор адреса', () => {
  it('есть профиль образа — форма профиля; нет — новый с выбранным образом', () => {
    const profiles = [
      profileView({ id: 'p-other', image: 'other', imageVersion: '1.0.0' }),
      profileView({ id: 'p-dotnet', image: 'dotnet10', imageVersion: '1.0.0' }),
    ]
    expect(runSettingsTarget(profiles, 'dotnet10', '1.0.0')).toEqual({
      kind: 'edit',
      profileId: 'p-dotnet',
    })
    expect(runSettingsTarget(profiles, 'dotnet10', '2.0.0')).toEqual({
      kind: 'edit',
      profileId: 'p-dotnet',
    })
    expect(runSettingsTarget(profiles, 'fresh', '1.0.0')).toEqual({
      kind: 'create',
      image: 'fresh',
    })
  })

  it('разбирает поиск, сортировку и направление из адреса', () => {
    expect(parseCatalogSearch({})).toEqual({
      query: '',
      sort: 'name',
      dir: 'asc',
    })
    expect(
      parseCatalogSearch({ q: 'dotnet', sort: 'size', dir: 'desc' }),
    ).toEqual({ query: 'dotnet', sort: 'size', dir: 'desc' })
    expect(parseCatalogSearch({ q: 5, sort: 'bad', dir: 'bad' })).toEqual({
      query: '',
      sort: 'name',
      dir: 'asc',
    })
  })
})

describe('обновления выпусков и данные агента (FR-REG-17, FR-SBX-17)', () => {
  const entries: CatalogEntry[] = [
    entry('corp', { image: 'app', version: '1.0.0' }),
    entry('corp', { image: 'app', version: '2.0.0' }),
    entry('backup', { image: 'app', version: '1.5.0' }),
    entry('corp', { image: 'other', version: '9.0.0' }),
  ]

  it('находит самую новую версию образа новее закреплённой', () => {
    expect(latestNewerVersion(entries, 'app', '1.0.0')).toBe('2.0.0')
    expect(latestNewerVersion(entries, 'app', '1.5.0')).toBe('2.0.0')
    expect(latestNewerVersion(entries, 'app', '2.0.0')).toBeNull()
    expect(latestNewerVersion(entries, 'app', '2.1.0')).toBeNull()
    expect(latestNewerVersion(entries, 'other', '1.0.0')).toBe('9.0.0')
    expect(latestNewerVersion(entries, 'missing', '1.0.0')).toBeNull()
    expect(latestNewerVersion(entries, 'app', '')).toBeNull()
  })

  it('перечень обновлений: только профили с закреплённой версией и версией новее', () => {
    const profiles = [
      profileView({ id: 'old', image: 'app', imageVersion: '1.0.0' }),
      profileView({ id: 'latest', image: 'app', imageVersion: '2.0.0' }),
      profileView({ id: 'unpinned', image: 'app', imageVersion: null }),
      profileView({ id: 'other', image: 'other', imageVersion: '8.0.0' }),
      profileView({ id: 'unknown', image: 'missing', imageVersion: '1.0.0' }),
    ]
    const updates = releaseUpdatesFor(entries, profiles)
    expect(
      updates.map((item) => [
        item.profile.profile.id,
        item.currentVersion,
        item.latestVersion,
      ]),
    ).toEqual([
      ['old', '1.0.0', '2.0.0'],
      ['other', '8.0.0', '9.0.0'],
    ])
  })

  it('данные агента сохраняются только томом на папку агента и не в tmpfs', () => {
    expect(
      imagePersistsAgentData({
        volumes: [{ path: AGENT_DATA_VOLUME_PATH, size: '2g' }],
      }),
    ).toBe(true)
    expect(
      imagePersistsAgentData({
        volumes: [{ path: AGENT_DATA_VOLUME_PATH, tmpfs: true }],
      }),
    ).toBe(false)
    expect(imagePersistsAgentData({ volumes: [{ path: '/data/other' }] })).toBe(
      false,
    )
    expect(imagePersistsAgentData({ volumes: [] })).toBe(false)
    expect(imagePersistsAgentData({} as Record<string, unknown>)).toBe(false)
    expect(imagePersistsAgentData(undefined)).toBe(false)
    expect(imagePersistsAgentData(null)).toBe(false)
  })
})
