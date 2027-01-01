// Реестр разделов — информационная архитектура 6.2 (целевая структура
// 01.01.2027, D-80, FR-APP-11): пункты меню, путь к экрану в верхней строке
// и подсветка активного раздела. Видимость пункта в режимах — поле `modes`:
// без поля пункт виден в обоих, `['full']` — только в полном.

import {
  Archive,
  Box,
  Boxes,
  Braces,
  Cloud,
  Cylinder,
  Database,
  HardDrive,
  HeartPulse,
  History,
  Key,
  KeyRound,
  LayoutDashboard,
  LayoutGrid,
  Layers,
  Library,
  ListChecks,
  Network,
  Package,
  Play,
  Plug,
  ScrollText,
  Server,
  Settings,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Stethoscope,
  Terminal,
} from 'lucide-react'
import type { LucideIcon } from 'lucide-react'

/** Режим интерфейса: `simple` — режим сотрудника (настройка simpleInterface) */
export type NavMode = 'simple' | 'full'

export interface NavItem {
  id: string
  /** Ключ в пространстве shell:nav.* */
  labelKey: string
  path?: string
  icon: LucideIcon
  children?: NavItem[]
  /** Режимы, в которых пункт виден; без поля — в обоих */
  modes?: readonly NavMode[]
}

export const navItems: NavItem[] = [
  {
    id: 'ready-images',
    labelKey: 'nav.readyImages',
    icon: Package,
    children: [
      // Каталог готовых образов — главный экран режима сотрудника (SC-34, T-3.14.5)
      {
        id: 'catalog',
        labelKey: 'nav.catalog',
        path: '/catalog',
        icon: LayoutGrid,
      },
      {
        id: 'dist-stores',
        labelKey: 'nav.distributionStores',
        path: '/distribution/stores',
        icon: Database,
      },
    ],
  },
  {
    id: 'sandboxes-group',
    labelKey: 'nav.sandboxes',
    icon: Boxes,
    children: [
      { id: 'runs', labelKey: 'nav.runs', path: '/runs', icon: Play },
      {
        id: 'sandboxes',
        labelKey: 'nav.sandboxesCreated',
        path: '/sandboxes',
        icon: Box,
      },
    ],
  },
  {
    id: 'images-group',
    labelKey: 'nav.images',
    icon: Layers,
    modes: ['full'],
    children: [
      {
        id: 'images',
        labelKey: 'nav.images',
        path: '/images',
        icon: HardDrive,
      },
      {
        id: 'dist-tars',
        labelKey: 'nav.distributionTars',
        path: '/distribution/tars',
        icon: Archive,
      },
      {
        id: 'dist-builds',
        labelKey: 'nav.dist-builds',
        path: '/distribution/builds',
        icon: History,
      },
    ],
  },
  {
    id: 'overview',
    labelKey: 'nav.overview',
    path: '/',
    icon: LayoutDashboard,
    modes: ['full'],
  },
  {
    id: 'environment',
    labelKey: 'nav.keysProviders',
    icon: Key,
    children: [
      {
        id: 'env-keys',
        labelKey: 'nav.environmentKeys',
        path: '/environment/keys',
        icon: KeyRound,
      },
      {
        id: 'env-providers',
        labelKey: 'nav.environmentProviders',
        path: '/environment/providers',
        icon: Cloud,
      },
      {
        id: 'env-variables',
        labelKey: 'nav.environmentVariables',
        path: '/environment/variables',
        icon: Braces,
      },
      {
        id: 'env-certificates',
        labelKey: 'nav.environmentCertificates',
        path: '/environment/certificates',
        icon: ShieldCheck,
      },
    ],
  },
  { id: 'network', labelKey: 'nav.network', path: '/network', icon: Network },
  {
    id: 'integrations',
    labelKey: 'nav.integrations',
    icon: Plug,
    modes: ['full'],
    children: [
      {
        id: 'int-mcp',
        labelKey: 'nav.integrationsMcp',
        path: '/integrations/mcp',
        icon: Server,
      },
      {
        id: 'int-volumes',
        labelKey: 'nav.volumes',
        path: '/integrations/volumes',
        icon: Cylinder,
      },
      {
        id: 'env-skills',
        labelKey: 'nav.skills',
        path: '/environment/skills',
        icon: Sparkles,
      },
    ],
  },
  {
    id: 'diagnostics',
    labelKey: 'nav.diagnostics',
    icon: Stethoscope,
    children: [
      {
        id: 'diagnostics-doctor',
        labelKey: 'nav.diagnosticsDoctor',
        path: '/diagnostics',
        icon: HeartPulse,
      },
      // Журнал операций — самостоятельный раздел (FR-OPS-01, T-3.13.12)
      {
        id: 'diagnostics-operations',
        labelKey: 'nav.operations',
        path: '/operations',
        icon: ListChecks,
      },
      {
        id: 'diagnostics-logs',
        labelKey: 'nav.diagnosticsLogs',
        path: '/diagnostics/logs',
        icon: ScrollText,
        modes: ['full'],
      },
    ],
  },
  {
    id: 'settings',
    labelKey: 'nav.settings',
    icon: Settings,
    children: [
      {
        id: 'settings-app',
        labelKey: 'nav.settingsApp',
        path: '/settings',
        icon: SlidersHorizontal,
      },
      {
        id: 'settings-sbx',
        labelKey: 'nav.settingsSbx',
        path: '/settings/sbx',
        icon: Terminal,
      },
    ],
  },
  // Библиотека — на решении владельца (13.11.4): пока остаётся в полном режиме
  {
    id: 'library',
    labelKey: 'nav.library',
    path: '/library',
    icon: Library,
    modes: ['full'],
  },
]

/** Плоский список листьев с путями — для палитры команд */
export interface NavLeaf {
  id: string
  labelKey: string
  path: string
}

/** Плоский список листьев с путями — для палитры команд; пункты можно
 *  передать по режиму интерфейса (режим сотрудника скрывает часть разделов) */
export function navLeaves(items: readonly NavItem[] = navItems): NavLeaf[] {
  const leaves: NavLeaf[] = []
  for (const item of items) {
    if (item.path) {
      leaves.push({ id: item.id, labelKey: item.labelKey, path: item.path })
    }
    for (const child of item.children ?? []) {
      if (child.path) {
        leaves.push({
          id: child.id,
          labelKey: child.labelKey,
          path: child.path,
        })
      }
    }
  }
  return leaves
}

/** Лист навигации, подошедший адресу: сам пункт и раздел-владелец */
interface NavLeafMatch {
  id: string
  labelKey: string
  path: string
  /** Группа-владелец; null — пункт верхнего уровня */
  ownerKey: string | null
}

/** Адрес лежит в пути пункта: совпадение до границы сегмента
 *  (/settings не подходит адресу /settingsx) */
function pathContains(pathname: string, path: string): boolean {
  if (path === '/') return pathname === '/'
  return (
    pathname.startsWith(path) &&
    (pathname.length === path.length || pathname[path.length] === '/')
  )
}

/** Лист с самым длинным путём-префиксом адреса. Вложенные адреса без своего
 *  пункта (карточка песочницы, каталог хранилища) остаются за разделом;
 *  когда адрес подходит двум пунктам (/settings и /settings/sbx), остаётся
 *  более длинный — подсвечен ровно один */
function longestPrefixLeaf(
  pathname: string,
  items: readonly NavItem[],
): NavLeafMatch | null {
  let best: NavLeafMatch | null = null
  for (const item of items) {
    const leaves = item.path
      ? [{ id: item.id, labelKey: item.labelKey, path: item.path }]
      : (item.children ?? [])
          .filter((child) => child.path !== undefined)
          .map((child) => ({
            id: child.id,
            labelKey: child.labelKey,
            path: child.path as string,
          }))
    for (const leaf of leaves) {
      if (
        pathContains(pathname, leaf.path) &&
        (!best || leaf.path.length > best.path.length)
      ) {
        best = {
          id: leaf.id,
          labelKey: leaf.labelKey,
          path: leaf.path,
          ownerKey: item.path ? null : item.labelKey,
        }
      }
    }
  }
  return best
}

export interface SectionTrail {
  /** Раздел-владелец (группа); null — пункт верхнего уровня */
  ownerKey: string | null
  /** Пункт меню, к которому относится адрес; null — адрес вне меню */
  leafKey: string | null
  /** Хвост адреса за пределами пути пункта: название подэкрана или имя объекта */
  tailKey: string | null
  tail: string | null
}

/** Известные подэкраны: часть адреса за путём пункта — ключ словаря,
 *  а не сегмент адреса */
const KNOWN_TAILS: Readonly<Record<string, string>> = {
  '/runs/new': 'nav.runNew',
  '/environment/providers/new': 'nav.providerNew',
  '/images/new': 'nav.imageNew',
}

/** Сегмент адреса для показа: декодированный, если запись корректна */
function decodeTail(value: string): string {
  try {
    return decodeURIComponent(value)
  } catch {
    return value
  }
}

/** Путь к экрану для верхней строки (6.3): раздел-владелец, пункт меню и
 *  хвост адреса (подэкран или имя объекта) */
export function sectionTrail(
  pathname: string,
  items: readonly NavItem[] = navItems,
): SectionTrail {
  const empty: SectionTrail = {
    ownerKey: null,
    leafKey: null,
    tailKey: null,
    tail: null,
  }
  // Идентификатор операции — технический, в путь экрана не попадает
  if (pathname.startsWith('/operations')) {
    return { ...empty, leafKey: 'nav.operations' }
  }
  const leaf = longestPrefixLeaf(pathname, items)
  if (leaf === null) return empty
  const rest = pathname.slice(leaf.path.length).replace(/^\/+/, '')
  if (rest === '') {
    return {
      ownerKey: leaf.ownerKey,
      leafKey: leaf.labelKey,
      tailKey: null,
      tail: null,
    }
  }
  const tailKey = KNOWN_TAILS[`${leaf.path}/${rest}`] ?? null
  if (tailKey !== null) {
    return {
      ownerKey: leaf.ownerKey,
      leafKey: leaf.labelKey,
      tailKey,
      tail: null,
    }
  }
  // Экран сборки принадлежит образу: /images/<id>/build показывает только <id>
  const segments = rest.split('/')
  const tailSource =
    leaf.id === 'images' && segments.length === 2 && segments[1] === 'build'
      ? (segments[0] ?? '')
      : rest
  return {
    ownerKey: leaf.ownerKey,
    leafKey: leaf.labelKey,
    tailKey: null,
    tail: decodeTail(tailSource),
  }
}

/** Пункт, подсвеченный на адресе (боковая навигация); вне разделов — null.
 *  Правило маршрутизатора «адрес начинается с пути» не подходит: оно
 *  подсвечивает и /settings, и /settings/sbx на экране настроек sbx */
export function activeNavId(
  pathname: string,
  items: readonly NavItem[] = navItems,
): string | null {
  return longestPrefixLeaf(pathname, items)?.id ?? null
}
