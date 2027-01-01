// Хлебные крошки верхней строки (FR-NAV-01, D-79, 6.3): только на экранах с
// вложенностью внутри раздела — раздел › объект › вкладка. На страницах
// разделов крошек нет: заголовка страницы достаточно. Здесь же — короткое
// название страницы для истории переходов и подсказок «Назад: …».

import { i18n } from '@/app/i18n'

import { activeNavId, navItems, type NavItem } from './nav'

export type SearchInput = string | Record<string, unknown> | undefined

/** Вид крошки: раздел (ссылка на раздел/пункт), объект или вкладка */
export type CrumbKind = 'section' | 'object' | 'tab'

export interface Crumb {
  /** Устойчивый ключ для списка React */
  id: string
  kind: CrumbKind
  /** Готовый текст (имя объекта) вместо ключа словаря */
  label?: string
  /** Ключ словаря (пространство имён — `ns`, по умолчанию shell) */
  labelKey?: string
  ns?: string
  params?: Record<string, string | number>
  /** Адрес ссылки у не-текущей крошки */
  to?: string
  search?: Record<string, unknown>
}

/** Вкладки карточки песочницы — ключи словаря sandboxes */
const SANDBOX_TAB_KEYS: Readonly<Record<string, string>> = {
  overview: 'card.tabs.overview',
  ports: 'card.tabs.ports',
  network: 'card.tabs.network',
  env: 'card.tabs.env',
  provider: 'card.tabs.provider',
  certificates: 'card.tabs.certificates',
  files: 'card.tabs.files',
  journal: 'card.tabs.journal',
  terminal: 'card.tabs.terminal',
}

/** Вкладки редактора образа — ключи словаря images */
const IMAGE_TAB_KEYS: Readonly<Record<string, string>> = {
  general: 'tabs.general',
  agent: 'tabs.agent',
  tools: 'tabs.tools',
  network: 'tabs.network',
  env: 'tabs.env',
  volumes: 'tabs.volumes',
  checks: 'tabs.checks',
  templateTar: 'tabs.templateTar',
  source: 'tabs.source',
}

/** Названия страниц верхнего уровня (заголовок экрана / пункт меню) */
const PAGE_TITLES: Readonly<Record<string, { key: string; ns?: string }>> = {
  '/': { key: 'nav.overview' },
  '/catalog': { key: 'nav.catalog' },
  '/runs': { key: 'nav.runs' },
  '/sandboxes': { key: 'history.sandboxesCreated' },
  '/images': { key: 'nav.images' },
  '/network': { key: 'nav.network' },
  '/environment/keys': { key: 'nav.environmentKeys' },
  '/environment/providers': { key: 'nav.environmentProviders' },
  '/environment/variables': { key: 'nav.environmentVariables' },
  '/environment/certificates': { key: 'nav.environmentCertificates' },
  '/environment/skills': { key: 'nav.skills' },
  '/integrations/mcp': { key: 'nav.integrationsMcp' },
  '/integrations/volumes': { key: 'nav.volumes' },
  '/diagnostics': { key: 'nav.diagnosticsDoctor' },
  '/diagnostics/logs': { key: 'nav.diagnosticsLogs' },
  '/operations': { key: 'nav.operations' },
  '/settings': { key: 'history.settingsApp' },
  '/settings/sbx': { key: 'history.settingsSbx' },
  '/distribution/stores': { key: 'nav.distributionStores' },
  '/distribution/tars': { key: 'nav.distributionTars' },
  '/distribution/builds': { key: 'nav.dist-builds' },
  '/library': { key: 'nav.library' },
}

function decode(value: string): string {
  try {
    return decodeURIComponent(value)
  } catch {
    return value
  }
}

/** Параметры адреса строкой («?tab=network») или объектом — в словарь строк */
export function searchRecord(search: SearchInput): Record<string, string> {
  if (search === undefined) return {}
  if (typeof search === 'string') {
    const result: Record<string, string> = {}
    const params = new URLSearchParams(
      search.startsWith('?') ? search.slice(1) : search,
    )
    params.forEach((value, key) => {
      result[key] = value
    })
    return result
  }
  const result: Record<string, string> = {}
  for (const [key, value] of Object.entries(search)) {
    if (typeof value === 'string') result[key] = value
  }
  return result
}

function section(
  id: string,
  labelKey: string,
  to: string,
  ns = 'shell',
  search?: Record<string, unknown>,
): Crumb {
  return { id, kind: 'section', labelKey, ns, to, search }
}

function tabCrumb(
  id: string,
  ns: string,
  labelKey: string,
  params?: Record<string, string | number>,
): Crumb {
  return { id, kind: 'tab', ns, labelKey, params }
}

/** Крошки адреса: у страниц верхнего уровня и скрытых разделов — пусто */
export function breadcrumbsFor(
  pathname: string,
  search?: SearchInput,
  items: readonly NavItem[] = navItems,
): Crumb[] {
  // Адрес скрытого в текущем режиме раздела (или вне меню) крошек не имеет
  if (activeNavId(pathname, items) === null) return []
  const params = searchRecord(search)

  // Карточка песочницы + её вкладка: «Песочницы › dotnet10 › Сеть»
  const sandbox = /^\/sandboxes\/([^/]+)$/.exec(pathname)
  if (sandbox?.[1] !== undefined) {
    const rawName = sandbox[1]
    const name = decode(rawName)
    const requested = params.tab ?? ''
    const tabId = Object.hasOwn(SANDBOX_TAB_KEYS, requested)
      ? requested
      : 'overview'
    const tabKey = SANDBOX_TAB_KEYS[tabId] ?? 'card.tabs.overview'
    return [
      section('sandboxes', 'nav.sandboxes', '/sandboxes'),
      {
        id: 'sandbox',
        kind: 'object',
        label: name,
        to: `/sandboxes/${encodeURIComponent(name)}`,
      },
      tabCrumb('tab', 'sandboxes', tabKey),
    ]
  }

  // Редактор образа по адресу /images?image=<id>&tab=<вкладка>
  if (pathname === '/images' && typeof params.image === 'string') {
    const imageId = params.image
    const requested = params.tab ?? ''
    const tabId = Object.hasOwn(IMAGE_TAB_KEYS, requested)
      ? requested
      : 'general'
    const tabKey = IMAGE_TAB_KEYS[tabId] ?? 'tabs.general'
    return [
      section('images', 'nav.images', '/images'),
      {
        id: 'image',
        kind: 'object',
        label: imageId,
        to: '/images',
        search: { image: imageId },
      },
      tabCrumb('tab', 'images', tabKey),
    ]
  }

  // Экран сборки образа: «Образы › dotnet10 › Сборка»
  const imageBuild = /^\/images\/([^/]+)\/build$/.exec(pathname)
  if (imageBuild?.[1] !== undefined && imageBuild[1] !== 'new') {
    const imageId = decode(imageBuild[1])
    return [
      section('images', 'nav.images', '/images'),
      {
        id: 'image',
        kind: 'object',
        label: imageId,
        to: '/images',
        search: { image: imageId },
      },
      tabCrumb('build', 'shell', 'crumbs.build'),
    ]
  }

  // Мастер нового образа: «Образы › Новый образ»
  if (pathname === '/images/new') {
    return [
      section('images', 'nav.images', '/images'),
      { id: 'new', kind: 'object', labelKey: 'nav.imageNew' },
    ]
  }

  // Новый профиль и профиль запуска: «Песочницы › Профили запуска › …»
  if (pathname === '/runs/new') {
    return [
      section('sandboxes', 'nav.sandboxes', '/runs'),
      section('runs', 'nav.runs', '/runs'),
      { id: 'new', kind: 'object', labelKey: 'nav.runNew' },
    ]
  }
  const run = /^\/runs\/([^/]+)$/.exec(pathname)
  if (run?.[1] !== undefined) {
    return [
      section('sandboxes', 'nav.sandboxes', '/runs'),
      section('runs', 'nav.runs', '/runs'),
      { id: 'run', kind: 'object', label: decode(run[1]) },
    ]
  }

  // Провайдер: «Ключи и провайдеры › Провайдеры › …»
  if (pathname === '/environment/providers/new') {
    return [
      section('environment', 'nav.keysProviders', '/environment/keys'),
      section(
        'providers',
        'nav.environmentProviders',
        '/environment/providers',
      ),
      { id: 'new', kind: 'object', labelKey: 'nav.providerNew' },
    ]
  }
  const provider = /^\/environment\/providers\/([^/]+)$/.exec(pathname)
  if (provider?.[1] !== undefined) {
    return [
      section('environment', 'nav.keysProviders', '/environment/keys'),
      section(
        'providers',
        'nav.environmentProviders',
        '/environment/providers',
      ),
      { id: 'provider', kind: 'object', label: decode(provider[1]) },
    ]
  }

  // Каталог хранилища: «Готовые образы › Хранилища › corp-nexus»
  const store = /^\/distribution\/stores\/([^/]+)$/.exec(pathname)
  if (store?.[1] !== undefined) {
    return [
      section('ready-images', 'nav.readyImages', '/catalog'),
      section('stores', 'nav.distributionStores', '/distribution/stores'),
      { id: 'store', kind: 'object', label: decode(store[1]) },
    ]
  }

  // Операция: «Диагностика › Операции › id»
  const operation = /^\/operations\/([^/]+)$/.exec(pathname)
  if (operation?.[1] !== undefined) {
    return [
      section('diagnostics', 'nav.diagnostics', '/diagnostics'),
      section('operations', 'nav.operations', '/operations'),
      { id: 'operation', kind: 'object', label: decode(operation[1]) },
    ]
  }

  return []
}

/** Текст крошки (ключ словаря или готовое имя объекта) */
export function crumbText(crumb: Crumb): string {
  if (crumb.label !== undefined) return crumb.label
  if (crumb.labelKey === undefined) return ''
  const value = i18n.t(crumb.labelKey, {
    ns: crumb.ns ?? 'shell',
    ...(crumb.params ?? {}),
  })
  return typeof value === 'string' ? value : String(value)
}

/** Крошки без имени несуществующего объекта (состояние «не найдено») */
export function withoutObjectCrumbs(crumbs: readonly Crumb[]): Crumb[] {
  return crumbs.filter((crumb) => crumb.kind === 'section')
}

/** Название страницы для истории переходов и подсказок «Назад: …» */
export function pageTitleFor(
  pathname: string,
  search?: SearchInput,
  items: readonly NavItem[] = navItems,
  suppressed = false,
): string {
  const all = breadcrumbsFor(pathname, search, items)
  const crumbs = suppressed ? withoutObjectCrumbs(all) : all
  if (crumbs.length > 0) {
    return crumbs.map(crumbText).join(' › ')
  }
  const title = PAGE_TITLES[pathname]
  if (title !== undefined) {
    const value = i18n.t(title.key, { ns: title.ns ?? 'shell' })
    if (typeof value === 'string') return value
  }
  return pathname
}
