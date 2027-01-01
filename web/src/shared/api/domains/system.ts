// Системные возможности машины (T-3.14.13, FR-REG-13): ресурсы хоста и
// занятость работающими песочницами, GET /api/v1/system/resources. Один
// интерфейс — две реализации: HTTP поверх типизированного клиента ядра и
// режим-заглушка с фиксированными числами (в редактируемой заглушке есть
// занятость, в обычной её нет — `used: null`, как без клиента sbx).

import type { Client } from 'openapi-fetch'

import type { SystemResources } from '../contracts'
import type { paths } from '../schema'

export type {
  MachineResources,
  SystemResources,
  UsedResources,
} from '../contracts'

/** Поверхность домена: её реализуют HTTP-клиент и режим-заглушка */
export interface SystemApi {
  /** Возможности машины и занятость работающих песочниц */
  systemResources(): Promise<SystemResources>
}

export interface SystemHttpDeps {
  client: Client<paths>
  unwrap: <T>(
    call: () => Promise<{
      data?: unknown
      error?: unknown
      response: Response
    }>,
  ) => Promise<T>
}

const REQUEST_INIT = { credentials: 'same-origin' } as const

/** HTTP-реализация домена поверх типизированного клиента ядра */
export function createHttpSystemApi({
  client,
  unwrap,
}: SystemHttpDeps): SystemApi {
  return {
    systemResources() {
      return unwrap<SystemResources>(() =>
        client.GET('/api/v1/system/resources', REQUEST_INIT),
      )
    },
  }
}

export interface MockSystemOptions {
  /** Редактируемая заглушка e2e: занятость известна (4 CPU, 8 ГиБ, 1 песочница) */
  editable?: boolean
}

/** Машина заглушки: 8 CPU и 16 ГиБ — как у типовой рабочей машины */
const MOCK_MACHINE = { cpus: 8, memoryBytes: 16 * 1024 ** 3 } as const
/** Занятость заглушки: 4 CPU и 8 ГиБ, одна работающая песочница */
const MOCK_USED = {
  cpus: 4,
  memoryBytes: 8 * 1024 ** 3,
  sandboxes: 1,
} as const

/** Домен ресурсов машины без ядра: числа в памяти, без изменений состояния */
export function createMockSystemApi(
  options: MockSystemOptions = {},
): SystemApi {
  const used = options.editable === true ? { ...MOCK_USED } : null
  return {
    async systemResources() {
      return {
        machine: { ...MOCK_MACHINE },
        used: used === null ? null : { ...used },
      }
    },
  }
}
