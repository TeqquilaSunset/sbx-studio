// Опубликованные порты работающих песочниц — карта «порт хоста → песочница».
// Некритичные подсказки формы профиля о занятых портах (T-3.10.7): порт
// называется по имени держащей его песочницы; блокировки нет — занятость
// перед запуском по-прежнему проверяет ядро (`launch.port_busy`). Порты
// читаются только у работающих песочниц: чтение портов остановленной могло
// бы её поднять — так же считает и ядро (`published_port_owner`).

import { useQuery } from '@tanstack/react-query'

import { api } from '@/shared/api'
import { useSandboxes } from '@/features/sandboxes/use-sandboxes'

const EMPTY_OWNERS: Map<number, string> = new Map()

export function usePublishedPortOwners(): Map<number, string> {
  const sandboxes = useSandboxes()
  const running = (sandboxes.data ?? [])
    .filter((sandbox) => sandbox.status === 'running')
    .map((sandbox) => sandbox.name)
    .sort()
  const query = useQuery({
    queryKey: ['runs', 'published-port-owners', running],
    queryFn: async () => {
      const lists = await Promise.allSettled(
        running.map(async (name) => {
          const ports = await api.listSandboxPorts(name)
          return ports.map((port) => [port.hostPort, name] as const)
        }),
      )
      const owners = new Map<number, string>()
      for (const list of lists) {
        if (list.status !== 'fulfilled') continue
        for (const [port, name] of list.value) {
          if (!owners.has(port)) {
            owners.set(port, name)
          }
        }
      }
      return owners
    },
    enabled: sandboxes.isSuccess,
    staleTime: 10_000,
  })
  return query.data ?? EMPTY_OWNERS
}
