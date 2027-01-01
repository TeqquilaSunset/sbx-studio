// Модель каталога готовых образов (T-3.14.5, T-3.14.9, FR-REG-15, FR-REG-17):
// строки всех хранилищ одним списком, состояние строки, поиск, сортировка и
// привязка к настройкам запуска. Функции без компонентов — проверяются тестами.

import type {
  CatalogItem,
  ProfileView,
  SandboxSummary,
  StoreKind,
  StoreSummary,
  TemplateView,
} from '@/shared/api/contracts'

/** Выпуск одного хранилища — заготовка строки каталога */
export interface CatalogEntry {
  storeId: string
  storeTitle: string
  storeKind: StoreKind
  item: CatalogItem
}

/** Состояние строки: основной бейдж и правила вывода из имеющихся данных */
export type CatalogRowState = 'running' | 'newer' | 'loaded' | 'notLoaded'

/** Строка каталога готовых образов */
export interface CatalogReleaseRow {
  key: string
  storeId: string
  storeTitle: string
  storeKind: StoreKind
  item: CatalogItem
  /** Локальный шаблон этого образа и версии (для удаления с машины) */
  template: TemplateView | null
  /** Запуск без загрузки поддерживается только реестром OCI */
  useSupported: boolean
  loaded: boolean
  running: boolean
  newer: boolean
  state: CatalogRowState
  /** Профили запуска этого образа и версии */
  profiles: ProfileView[]
}

export interface CatalogBuildInput {
  entries: readonly CatalogEntry[]
  templates: readonly TemplateView[]
  /** Образы библиотеки с прочитанной версией документа */
  libraryImages: readonly { id: string; version: string }[]
  profiles: readonly ProfileView[]
  sandboxes: readonly SandboxSummary[]
}

export const CATALOG_SORTS = ['name', 'date', 'size'] as const
export type CatalogSort = (typeof CATALOG_SORTS)[number]

export const CATALOG_SORT_DIRS = ['asc', 'desc'] as const
export type CatalogSortDir = (typeof CATALOG_SORT_DIRS)[number]

export interface CatalogSearch {
  query: string
  sort: CatalogSort
  dir: CatalogSortDir
}

export function parseCatalogSort(value: unknown): CatalogSort {
  return typeof value === 'string' &&
    (CATALOG_SORTS as readonly string[]).includes(value)
    ? (value as CatalogSort)
    : 'name'
}

export function parseCatalogSortDir(value: unknown): CatalogSortDir {
  return typeof value === 'string' &&
    (CATALOG_SORT_DIRS as readonly string[]).includes(value)
    ? (value as CatalogSortDir)
    : 'asc'
}

export function parseCatalogSearch(
  search: Record<string, unknown>,
): CatalogSearch {
  return {
    query: typeof search.q === 'string' ? search.q : '',
    sort: parseCatalogSort(search.sort),
    dir: parseCatalogSortDir(search.dir),
  }
}

/** Схема адреса /catalog: в адресе только непустые и неумолчальные значения */
export function catalogSearchSchema(search: Record<string, unknown>): {
  q?: string
  sort?: CatalogSort
  dir?: CatalogSortDir
} {
  const result: { q?: string; sort?: CatalogSort; dir?: CatalogSortDir } = {}
  if (typeof search.q === 'string' && search.q !== '') result.q = search.q
  if (search.sort === 'date' || search.sort === 'size') {
    result.sort = search.sort
  }
  if (search.dir === 'desc') result.dir = search.dir
  return result
}

/** Сравнение версий по сегментам: числовые сегменты — как числа, иначе строкой */
export function compareVersions(left: string, right: string): number {
  const leftParts = left.trim().split(/[.\-+_]/)
  const rightParts = right.trim().split(/[.\-+_]/)
  const length = Math.max(leftParts.length, rightParts.length)
  for (let index = 0; index < length; index += 1) {
    const a = leftParts[index] ?? '0'
    const b = rightParts[index] ?? '0'
    const aNumeric = /^\d+$/.test(a)
    const bNumeric = /^\d+$/.test(b)
    if (aNumeric && bNumeric) {
      const diff = Number(a) - Number(b)
      if (diff !== 0) return diff < 0 ? -1 : 1
      continue
    }
    if (a === b) continue
    return a < b ? -1 : 1
  }
  return 0
}

/** Шаблон соответствует выпуску: образ (в списке образов шаблона или в
 *  имени репозитория) и тег-версия */
export function templateMatchesRelease(
  template: TemplateView,
  image: string,
  version: string,
): boolean {
  if (template.tag !== version) return false
  if (template.images.includes(image)) return true
  const repositoryName = template.repository.split('/').at(-1) ?? ''
  return repositoryName === image
}

/** Локальный шаблон выпуска; предпочитается канонический docker.io/library */
export function templateForRelease(
  templates: readonly TemplateView[],
  image: string,
  version: string,
): TemplateView | null {
  const matches = templates.filter((template) =>
    templateMatchesRelease(template, image, version),
  )
  if (matches.length === 0) return null
  const canonical = `docker.io/library/${image}:${version}`
  return (
    matches.find((template) => template.reference === canonical) ??
    matches.find(
      (template) => template.repository === `docker.io/library/${image}`,
    ) ??
    matches[0] ??
    null
  )
}

/** Профиль относится к выпуску: тот же образ и та же версия (без версии
 *  сопоставление неоднозначно и строку «запущен» не даёт) */
export function profileMatchesRelease(
  view: ProfileView,
  image: string,
  version: string,
): boolean {
  const profile = view.profile
  if (profile.image !== image) return false
  const profileVersion = profile.imageVersion?.trim() ?? ''
  return profileVersion !== '' && profileVersion === version
}

/** Есть ли работающая песочница профиля выпуска */
export function isReleaseRunning(
  profiles: readonly ProfileView[],
  image: string,
  version: string,
  runningSandboxNames: ReadonlySet<string>,
): boolean {
  return profiles.some((view) => {
    if (!profileMatchesRelease(view, image, version)) return false
    const sandbox = view.sandbox
    if (sandbox === null || sandbox === undefined) return false
    return sandbox.state === 'running' || runningSandboxNames.has(sandbox.name)
  })
}

/** Строка каталога из выпуска и окружения машины */
export function buildCatalogRows(
  input: CatalogBuildInput,
): CatalogReleaseRow[] {
  const runningSandboxNames = new Set(
    input.sandboxes
      .filter((sandbox) => sandbox.status === 'running')
      .map((sandbox) => sandbox.name),
  )
  const base = input.entries.map((entry) => {
    const template = templateForRelease(
      input.templates,
      entry.item.image,
      entry.item.version,
    )
    const matchingProfiles = input.profiles.filter((view) =>
      profileMatchesRelease(view, entry.item.image, entry.item.version),
    )
    const libraryRecord = input.libraryImages.some(
      (image) =>
        image.id === entry.item.image && image.version === entry.item.version,
    )
    const loaded = entry.item.present || template !== null || libraryRecord
    const running = isReleaseRunning(
      input.profiles,
      entry.item.image,
      entry.item.version,
      runningSandboxNames,
    )
    return {
      key: `${entry.storeId}:${entry.item.image}:${entry.item.version}`,
      storeId: entry.storeId,
      storeTitle: entry.storeTitle,
      storeKind: entry.storeKind,
      item: entry.item,
      template,
      useSupported: entry.storeKind === 'oci',
      loaded,
      running,
      newer: false,
      state: 'notLoaded' as CatalogRowState,
      profiles: matchingProfiles,
    }
  })
  for (const row of base) {
    row.newer = base.some(
      (other) =>
        other.item.image === row.item.image &&
        compareVersions(other.item.version, row.item.version) > 0,
    )
    row.state = rowStateOf(row)
  }
  return base
}

/** Основной бейдж строки: один по приоритету «запущен → новая версия →
 *  загружен → не загружен» */
export function rowStateOf(row: {
  running: boolean
  newer: boolean
  loaded: boolean
}): CatalogRowState {
  if (row.running) return 'running'
  if (row.newer) return 'newer'
  if (row.loaded) return 'loaded'
  return 'notLoaded'
}

/** Поиск по образу, названию, версии и хранилищу */
export function rowMatchesQuery(
  row: CatalogReleaseRow,
  query: string,
): boolean {
  const needle = query.trim().toLowerCase()
  if (needle === '') return true
  return [
    row.item.image,
    row.item.title ?? '',
    row.item.version,
    row.storeTitle,
    row.storeId,
  ]
    .join(' ')
    .toLowerCase()
    .includes(needle)
}

function compareName(
  left: CatalogReleaseRow,
  right: CatalogReleaseRow,
  lang: string,
): number {
  const leftName = (left.item.title ?? left.item.image).toLocaleLowerCase(lang)
  const rightName = (right.item.title ?? right.item.image).toLocaleLowerCase(
    lang,
  )
  const byTitle = leftName.localeCompare(rightName, lang)
  if (byTitle !== 0) return byTitle
  const byImage = left.item.image.localeCompare(right.item.image, lang)
  if (byImage !== 0) return byImage
  return compareVersions(left.item.version, right.item.version)
}

function nullableNumber(
  left: number | null,
  right: number | null,
  direction: 1 | -1,
): number | null {
  if (left === null && right === null) return 0
  if (left === null) return 1
  if (right === null) return -1
  if (left === right) return 0
  return (left < right ? -1 : 1) * direction
}

/** Сортировка строк: имя, дата или размер; направление переключается.
 *  Пустые дата и размер — всегда в конце; равенство решает ключ строки */
export function sortCatalogRows(
  rows: readonly CatalogReleaseRow[],
  sort: CatalogSort,
  dir: CatalogSortDir,
  lang: string,
): CatalogReleaseRow[] {
  const direction = dir === 'desc' ? -1 : 1
  return [...rows].sort((left, right) => {
    let result: number
    if (sort === 'name') {
      result = compareName(left, right, lang) * direction
    } else if (sort === 'date') {
      const leftDate =
        left.item.createdAt === null
          ? null
          : new Date(left.item.createdAt).getTime()
      const rightDate =
        right.item.createdAt === null
          ? null
          : new Date(right.item.createdAt).getTime()
      const leftValue =
        leftDate !== null && !Number.isNaN(leftDate) ? leftDate : null
      const rightValue =
        rightDate !== null && !Number.isNaN(rightDate) ? rightDate : null
      result = nullableNumber(leftValue, rightValue, direction) ?? 0
    } else {
      result = nullableNumber(left.item.size, right.item.size, direction) ?? 0
    }
    if (result !== 0) return result
    return left.key.localeCompare(right.key)
  })
}

/** Адрес настроек запуска выпуска: форма существующего профиля или нового */
export type RunSettingsTarget =
  { kind: 'edit'; profileId: string } | { kind: 'create'; image: string }

export function runSettingsTarget(
  profiles: readonly ProfileView[],
  image: string,
  version: string,
): RunSettingsTarget {
  const exact = profiles.find((view) =>
    profileMatchesRelease(view, image, version),
  )
  const byImage = profiles.find((view) => view.profile.image === image)
  const chosen = exact ?? byImage
  if (chosen !== undefined && chosen.profile.id !== '') {
    return { kind: 'edit', profileId: chosen.profile.id }
  }
  return { kind: 'create', image }
}

/** Заголовок строки для словаря: название выпуска или имя образа */
export function releaseTitle(item: {
  image: string
  title?: string | null
}): string {
  const title = item.title?.trim() ?? ''
  return title === '' ? item.image : title
}

/** Подпись хранилища: название или идентификатор */
export function storeLabel(store: Pick<StoreSummary, 'id' | 'title'>): string {
  return store.title || store.id
}

/** Папка данных агента OpenCode внутри песочницы (FR-SBX-17) */
export const AGENT_DATA_VOLUME_PATH = '/home/agent/.local/share/opencode'

/**
 * Объявляет ли документ образа постоянный том данных агента (FR-SBX-17):
 * том с путём папки данных агента и не в оперативной памяти (`tmpfs`).
 * Нет документа — считаем, что данные агента не сохраняются.
 */
export function imagePersistsAgentData(
  document: Record<string, unknown> | null | undefined,
): boolean {
  if (document === null || document === undefined) return false
  const volumes = document['volumes']
  if (!Array.isArray(volumes)) return false
  return volumes.some((volume: unknown) => {
    if (volume === null || typeof volume !== 'object') return false
    const record = volume as Record<string, unknown>
    return record['path'] === AGENT_DATA_VOLUME_PATH && record['tmpfs'] !== true
  })
}

/** Самая новая версия образа в каталогах, если она новее закреплённой */
export function latestNewerVersion(
  entries: readonly CatalogEntry[],
  image: string,
  currentVersion: string,
): string | null {
  const current = currentVersion.trim()
  if (current === '') return null
  let latest: string | null = null
  for (const entry of entries) {
    if (entry.item.image !== image) continue
    if (compareVersions(entry.item.version, current) <= 0) continue
    if (latest === null || compareVersions(entry.item.version, latest) > 0) {
      latest = entry.item.version
    }
  }
  return latest
}

/** Есть ли для профиля более новая версия его образа в каталогах хранилищ */
export interface ReleaseUpdate {
  profile: ProfileView
  image: string
  currentVersion: string
  latestVersion: string
}

/** Профили с закреплённой версией, для которых в каталогах есть версия новее */
export function releaseUpdatesFor(
  entries: readonly CatalogEntry[],
  profiles: readonly ProfileView[],
): ReleaseUpdate[] {
  const updates: ReleaseUpdate[] = []
  for (const view of profiles) {
    const currentVersion = view.profile.imageVersion?.trim() ?? ''
    if (currentVersion === '') continue
    const latestVersion = latestNewerVersion(
      entries,
      view.profile.image,
      currentVersion,
    )
    if (latestVersion === null) continue
    updates.push({
      profile: view,
      image: view.profile.image,
      currentVersion,
      latestVersion,
    })
  }
  return updates
}
