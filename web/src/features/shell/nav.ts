// Реестр разделов — информационная архитектура 6.2. Пути разделов без
// готовых экранов ведут на заглушку «Экран в разработке».

import {
  Archive,
  Box,
  Cloud,
  Database,
  HardDrive,
  History,
  KeyRound,
  LayoutDashboard,
  Network,
  Play,
  Plug,
  Server,
  Settings,
  Share2,
  ScrollText,
  ShieldCheck,
  Sparkles,
  Stethoscope,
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
        icon: Variable,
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
        icon: Stethoscope,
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
        id: 'int-skills',
        labelKey: 'nav.integrationsSkills',
        path: '/integrations/skills',
        icon: Sparkles,
      },
      {
        id: 'int-volumes',
        labelKey: 'nav.integrationsVolumes',
        path: '/integrations/volumes',
        icon: HardDrive,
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
        icon: Settings,
      },
      {
        id: 'settings-sbx',
        labelKey: 'nav.settingsSbx',
        path: '/settings/sbx',
        icon: Settings,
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

export function navLeaves(): NavLeaf[] {
  const leaves: NavLeaf[] = []
  for (const item of navItems) {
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

/** Название раздела для верхней строки: самый длинный префикс пути;
 * у вложенного пункта показывается название раздела-владельца (6.3) */
export function sectionTitleKey(pathname: string): string {
  if (pathname.startsWith('/operations')) return 'nav.operations'
  let best: { path: string; labelKey: string } | null = null
  for (const item of navItems) {
    const leaves = item.path
      ? [{ path: item.path, labelKey: item.labelKey }]
      : (item.children ?? [])
          .filter((child) => child.path !== undefined)
          .map((child) => ({
            path: child.path as string,
            labelKey: item.labelKey,
          }))
    for (const leaf of leaves) {
      const matches =
        leaf.path === '/' ? pathname === '/' : pathname.startsWith(leaf.path)
      if (matches && (!best || leaf.path.length > best.path.length)) {
        best = leaf
      }
    }
  }
  return best?.labelKey ?? 'nav.overview'
}
