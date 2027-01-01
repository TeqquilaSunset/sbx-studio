// Упрощённый режим интерфейса (FR-APP-08, T-3.11.4): настройка `simpleInterface`
// ядра решает, какие разделы показывать. Идея владельца: человек открыл
// приложение, подключил хранилище образов, выбрал и запустил песочницу —
// без сборки образов и настройки окружения. По умолчанию выключен (полный
// интерфейс); включается и выключается в «Настройках → Режим интерфейса».

import { useSettings } from '@/shared/api/queries'

import type { NavItem } from './nav'

/** Пункты навигации, которые остаются в упрощённом режиме:
 *  обзор, запуски, песочницы, хранилища, диагностика и настройки */
export const SIMPLE_MODE_ITEMS: ReadonlySet<string> = new Set([
  'overview',
  'runs',
  'sandboxes',
  'dist-stores',
  'diagnostics-doctor',
  'diagnostics-operations',
  'diagnostics-logs',
  'settings-app',
  'settings-sbx',
])

/** Адреса разделов, скрытых в упрощённом режиме: образы и библиотека целиком,
 *  раздача (кроме хранилищ), сеть, окружение, MCP-серверы. Журнал операций
 *  остаётся: на него ведут строки состояния любых операций */
const HIDDEN_PREFIXES: readonly string[] = [
  '/library',
  '/images',
  '/network',
  '/environment',
  '/distribution/tars',
  '/distribution/builds',
  '/integrations',
]

/** Действия палитры команд (ключевые сценарии), которые остаются
 *  в упрощённом режиме: запуск профиля, удаление песочницы и журнал операций */
export const SIMPLE_MODE_ACTIONS: ReadonlySet<string> = new Set([
  'action:launch-profile',
  'action:delete-sandbox',
  'action:operations-log',
])

/** Шаги мастера первого запуска, которых в режиме сотрудника нет:
 *  образ берётся из хранилища (шаг `store` виден — FR-ONB-12), а SSH,
 *  политика, телеметрия, библиотека, первый образ и профиль заменены
 *  каталогом и профилем компании. В сохранённом состоянии шаги остаются
 *  (пропущенными при завершении), перечень и «Далее» их минуют */
export const SIMPLE_MODE_HIDDEN_STEPS: ReadonlySet<string> = new Set([
  'ssh',
  'policy',
  'telemetry',
  'library',
  'image',
  'profile',
])

/** Адрес лежит в скрытом разделе (совпадение до границы сегмента) */
export function hiddenInSimpleMode(pathname: string): boolean {
  return HIDDEN_PREFIXES.some(
    (prefix) =>
      pathname === prefix ||
      (pathname.startsWith(prefix) && pathname[prefix.length] === '/'),
  )
}

/** Пункты меню для режима: в упрощённом остаются перечисленные в
 *  `SIMPLE_MODE_ITEMS`; группа с единственным видимым пунктом становится
 *  самостоятельным пунктом («Раздача» → «Хранилища»), без видимых — пропускается */
export function navItemsForMode(
  items: readonly NavItem[],
  simple: boolean,
): NavItem[] {
  if (!simple) return [...items]
  const result: NavItem[] = []
  for (const item of items) {
    if (item.path) {
      if (SIMPLE_MODE_ITEMS.has(item.id)) result.push(item)
      continue
    }
    const children = (item.children ?? []).filter((child) =>
      SIMPLE_MODE_ITEMS.has(child.id),
    )
    const only = children.length === 1 ? children[0] : undefined
    if (only !== undefined) {
      result.push({
        id: only.id,
        labelKey: only.labelKey,
        path: only.path,
        icon: only.icon,
      })
    } else if (children.length > 1) {
      result.push({ ...item, children })
    }
  }
  return result
}

/** Режим интерфейса по настройкам ядра; `unknown` — настройки ещё читаются */
export type InterfaceMode = 'simple' | 'full' | 'unknown'

/** Режим интерфейса. Пока настройки читаются, режим неизвестен: экран,
 *  скрытый в упрощённом режиме, не монтируют и не подменяют пояснением —
 *  иначе он мелькнёт. Настройки недоступны (ошибка запроса) — полный */
export function useInterfaceMode(): InterfaceMode {
  const settings = useSettings()
  if (settings.data !== undefined) {
    return settings.data.simpleInterface === true ? 'simple' : 'full'
  }
  return settings.isError ? 'full' : 'unknown'
}

/** true — включён упрощённый режим интерфейса */
export function useSimpleInterface(): boolean {
  return useInterfaceMode() === 'simple'
}
