// Режим сотрудника (FR-APP-11, D-80; развивает упрощённый режим FR-APP-08,
// T-3.11.4): настройка `simpleInterface` ядра решает, какие разделы показывать.
// Чистая установка включает его сама (T-3.14.1), существующая — как сохранено;
// включается и выключается в «Настройках → Режим интерфейса». Видимость пунктов
// меню задана полем `modes` в `nav.ts`: без поля — в обоих режимах.

import { useSettings } from '@/shared/api/queries'

import type { NavItem, NavMode } from './nav'

/**
 * Адреса разделов, скрытых в режиме сотрудника: образы и библиотека целиком,
 * интеграции (MCP-серверы, тома, навыки агентов), журнал демона, шаблоны и тары,
 * история сборок. Обзор (`/`) скрыт не префиксом, а перенаправлением в каталог
 * в маршруте обзора; `/distribution/stores`, `/network`, `/environment/*`
 * (кроме навыков) видны сотруднику.
 */
const HIDDEN_PREFIXES: readonly string[] = [
  '/library',
  '/images',
  '/integrations',
  '/diagnostics/logs',
  '/distribution/tars',
  '/distribution/builds',
  '/environment/skills',
]

/** Действия палитры команд (ключевые сценарии), которые остаются
 *  в режиме сотрудника: запуск профиля, удаление песочницы, журнал операций,
 *  разрешение хоста и добавление ключа */
export const SIMPLE_MODE_ACTIONS: ReadonlySet<string> = new Set([
  'action:launch-profile',
  'action:delete-sandbox',
  'action:operations-log',
  'action:allow-host',
  'action:add-key',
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

/** Пункты меню для режима: остаются пункты, видимые в этом режиме по полю
 *  `modes`; группа без видимых пунктов пропускается */
export function navItemsForMode(
  items: readonly NavItem[],
  simple: boolean,
): NavItem[] {
  const mode: NavMode = simple ? 'simple' : 'full'
  const visible = (item: NavItem): boolean =>
    item.modes === undefined || item.modes.includes(mode)
  const result: NavItem[] = []
  for (const item of items) {
    if (!visible(item)) continue
    if (item.path) {
      result.push(item)
      continue
    }
    const children = (item.children ?? []).filter(visible)
    if (children.length > 0) result.push({ ...item, children })
  }
  return result
}

/** Режим интерфейса по настройкам ядра; `unknown` — настройки ещё читаются */
export type InterfaceMode = 'simple' | 'full' | 'unknown'

/** Режим интерфейса. Пока настройки читаются, режим неизвестен: экран,
 *  скрытый в режиме сотрудника, не монтируют и не подменяют пояснением —
 *  иначе он мелькнёт. Настройки недоступны (ошибка запроса) — полный */
export function useInterfaceMode(): InterfaceMode {
  const settings = useSettings()
  if (settings.data !== undefined) {
    return settings.data.simpleInterface === true ? 'simple' : 'full'
  }
  return settings.isError ? 'full' : 'unknown'
}

/** true — включён режим сотрудника */
export function useSimpleInterface(): boolean {
  return useInterfaceMode() === 'simple'
}
