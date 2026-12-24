// Реестр разделов — информационная архитектура 6.2. Пути разделов без
// готовых экранов ведут на заглушку «Экран в разработке».

import {
  Archive,
  Box,
  Braces,
  Cloud,
  Cylinder,
  Database,
  HardDrive,
  HeartPulse,
  History,
  KeyRound,
  LayoutDashboard,
  Library,
  Network,
  Play,
  Plug,
  ScrollText,
  Server,
  Settings,
  Share2,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Stethoscope,
  Terminal,
  Variable,
} from 'lucide-react'
import type { LucideIcon } from 'lucide-react'

export interface NavItem {
  id: string
  /** Ключ в пространстве shell:nav.* */
  labelKey: string
  path?: string
  icon: LucideIcon
  children?: NavItem[]
}

export const navItems: NavItem[] = [
  {
    id: 'overview',
    labelKey: 'nav.overview',
    path: '/',
    icon: LayoutDashboard,
  },
  { id: 'runs', labelKey: 'nav.runs', path: '/runs', icon: Play },
  { id: 'sandboxes', labelKey: 'nav.sandboxes', path: '/sandboxes', icon: Box },
  // Библиотека целиком одним видом — только чтение (SC-33, T-3.11.15)
  { id: 'library', labelKey: 'nav.library', path: '/library', icon: Library },
  { id: 'images', labelKey: 'nav.images', path: '/images', icon: HardDrive },
  { id: 'network', labelKey: 'nav.network', path: '/network', icon: Network },
  {
    id: 'environment',
    labelKey: 'nav.environment',
    icon: Variable,
    children: [
      {
        id: 'env-variables',
        labelKey: 'nav.environmentVariables',
        path: '/environment/variables',
        icon: Braces,
      },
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
        id: 'env-certificates',
        labelKey: 'nav.environmentCertificates',
        path: '/environment/certificates',
        icon: ShieldCheck,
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
    id: 'distribution',
    labelKey: 'nav.distribution',
    icon: Share2,
    children: [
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
      {
        id: 'dist-stores',
        labelKey: 'nav.distributionStores',
        path: '/distribution/stores',
        icon: Database,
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
      {
        id: 'diagnostics-logs',
        labelKey: 'nav.diagnosticsLogs',
        path: '/diagnostics/logs',
        icon: ScrollText,
      },
    ],
  },
  {
    id: 'integrations',
    labelKey: 'nav.integrations',
    icon: Plug,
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
        path: '/environment/volumes',
        icon: Cylinder,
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
]

/** Плоский список листьев с путями — для палитры команд */
export interface NavLeaf {
  id: string
  labelKey: string
  path: string
}

/** Плоский список листьев с путями — для палитры команд; пункты можно
 *  передать по режиму интерфейса (упрощённый скрывает часть разделов) */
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
  path: string
  ownerLabelKey: string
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
      ? [{ id: item.id, path: item.path }]
      : (item.children ?? [])
          .filter((child) => child.path !== undefined)
          .map((child) => ({ id: child.id, path: child.path as string }))
    for (const leaf of leaves) {
      if (
        pathContains(pathname, leaf.path) &&
        (!best || leaf.path.length > best.path.length)
      ) {
        best = { id: leaf.id, path: leaf.path, ownerLabelKey: item.labelKey }
      }
    }
  }
  return best
}

/** Название раздела для верхней строки: у вложенного пункта показывается
 *  название раздела-владельца (6.3) */
export function sectionTitleKey(
  pathname: string,
  items: readonly NavItem[] = navItems,
): string {
  if (pathname.startsWith('/operations')) return 'nav.operations'
  return longestPrefixLeaf(pathname, items)?.ownerLabelKey ?? 'nav.overview'
}

/** Пункт, подсвеченный на адресе (боковая навигация); вне разделов — null.
 *  Правило маршрутизатора «адрес начинается с пути» не подходит: оно
 *  подсвечивает и /settings, и /settings/sbx на экране настроек sbx */
export function activeNavId(
  pathname: string,
  items: readonly NavItem[] = navItems,
): string | null {
  if (pathname.startsWith('/operations')) return null
  return longestPrefixLeaf(pathname, items)?.id ?? null
}
