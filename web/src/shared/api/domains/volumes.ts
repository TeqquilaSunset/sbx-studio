// Домен постоянных томов (пакет 3.7, FR-VOL-01…03): список, карточка и
// удаление. Один интерфейс — две реализации: HTTP поверх типизированного
// клиента ядра и режим-заглушка по записи volume-ls.json (два тома dotnet10).

import type { Client } from 'openapi-fetch'

import { ApiError } from '../errors'
import type { Operation, VolumeView } from '../contracts'
import { immediateMockOperation } from '../mock/mock-operation'
import type { paths } from '../schema'

export type { VolumeView } from '../contracts'

/** Поверхность домена: её реализуют HTTP-клиент и режим-заглушка */
export interface VolumesApi {
  /** Список томов; `sandbox` ограничивает песочницей (FR-VOL-01) */
  listVolumes(sandbox?: string): Promise<VolumeView[]>
  /** Карточка тома; неизвестный — 404 volume.not_found (FR-VOL-02) */
  readVolume(name: string): Promise<VolumeView>
  /** Удалить том без песочницы (FR-VOL-03); при песочнице — 409 volume.in_use */
  deleteVolume(name: string): Promise<Operation>
}

export interface VolumesHttpDeps {
  client: Client<paths>
  unwrap: <T>(
    call: () => Promise<{
      data?: unknown
      error?: unknown
      response: Response
    }>,
  ) => Promise<T>
}

/** HTTP-реализация домена: адреса и разбор ошибок — общие из client.ts */
export function createHttpVolumesApi({
  client,
  unwrap,
}: VolumesHttpDeps): VolumesApi {
  return {
    listVolumes(sandbox) {
      return unwrap<VolumeView[]>(() =>
        client.GET('/api/v1/volumes', {
          params: {
            query: sandbox === undefined || sandbox === '' ? {} : { sandbox },
          },
        }),
      )
    },

    readVolume(name) {
      return unwrap<VolumeView>(() =>
        client.GET('/api/v1/volumes/{name}', {
          params: { path: { name } },
        }),
      )
    },

    deleteVolume(name) {
      return unwrap<Operation>(() =>
        client.DELETE('/api/v1/volumes/{name}', {
          params: { path: { name } },
        }),
      )
    },
  }
}

// ---------------------------------------------------------------------------
// Режим-заглушка без ядра: запись volume-ls.json (два тома песочницы dotnet10)
// ---------------------------------------------------------------------------

const MOCK_VOLUMES: readonly VolumeView[] = [
  {
    name: 'sbx-vol-dotnet10-nuget-4f2a9c1e',
    sandbox: 'dotnet10',
    path: '/home/agent/.nuget/packages',
    size: '2g',
    mode: '0755',
    mounted: true,
    inUse: true,
    sandboxExists: true,
  },
  {
    name: 'sbx-vol-dotnet10-tools-8b7d3e02',
    sandbox: 'dotnet10',
    path: '/home/agent/.local/share',
    size: '1g',
    mode: '0755',
    mounted: false,
    inUse: false,
    sandboxExists: true,
  },
]

function noSbxError(): ApiError {
  return new ApiError(503, {
    code: 'system.no_sbx',
    params: {},
    technical: 'sbx client is unavailable',
    details: [],
    hints: [],
    output: '',
  })
}

function demoNoRecordError(): ApiError {
  return new ApiError(409, {
    code: 'sbx.demo_no_record',
    params: {},
    technical: 'mock: changing volumes is unavailable in demo',
    details: [],
    hints: [],
    output: '',
  })
}

function volumeNotFoundError(name: string): ApiError {
  return new ApiError(404, {
    code: 'volume.not_found',
    params: { name },
    technical: `mock: volume ${name} not found`,
    details: [],
    hints: [],
    output: '',
  })
}

function volumeInUseError(volume: VolumeView): ApiError {
  return new ApiError(409, {
    code: 'volume.in_use',
    params: { name: volume.name, sandbox: volume.sandbox },
    technical: `mock: volume ${volume.name} is retained by sandbox ${volume.sandbox}`,
    details: [],
    hints: ['volume.hint.remove_sandbox'],
    output: '',
  })
}

const cloneVolume = (volume: VolumeView): VolumeView => ({ ...volume })

export interface MockVolumesOptions {
  /** Ограниченный режим e2e: sbx не найден — маршруты отвечают 503 */
  noSbx?: boolean
  /** Редактируемая заглушка e2e: удаление меняет состояние в памяти */
  interactive?: boolean
  /** Свой набор томов для тестов и сценариев */
  volumes?: readonly VolumeView[]
}

/** Домен томов без ядра: запись volume-ls.json, действия в демо недоступны */
export function createMockVolumesApi(
  options: MockVolumesOptions = {},
): VolumesApi {
  const noSbx = options.noSbx ?? false
  const interactive = options.interactive === true && !noSbx
  const state = (options.volumes ?? MOCK_VOLUMES).map(cloneVolume)

  const find = (name: string): VolumeView | undefined =>
    state.find((item) => item.name === name)

  return {
    async listVolumes(sandbox) {
      if (noSbx) throw noSbxError()
      const items = state.map(cloneVolume)
      if (sandbox === undefined || sandbox === '') return items
      return items.filter((item) => item.sandbox === sandbox)
    },

    async readVolume(name) {
      if (noSbx) throw noSbxError()
      const found = find(name)
      if (found === undefined) throw volumeNotFoundError(name)
      return cloneVolume(found)
    },

    async deleteVolume(name) {
      if (noSbx) throw noSbxError()
      if (!interactive) throw demoNoRecordError()
      const index = state.findIndex((item) => item.name === name)
      if (index === -1) throw volumeNotFoundError(name)
      const volume = state[index] as VolumeView
      if (volume.sandboxExists || volume.inUse) throw volumeInUseError(volume)
      state.splice(index, 1)
      if (find(name) !== undefined) {
        throw new ApiError(409, {
          code: 'volume.remove_failed',
          params: { name },
          technical: `mock: volume ${name} is still listed after removal`,
          details: [],
          hints: [],
          output: '',
        })
      }
      return immediateMockOperation({
        type: 'system.volume_remove',
        title: { code: 'op.volume.remove', params: { name } },
        object: name,
        queueClass: `volume:${name}`,
        steps: [
          { id: 'check', title: 'step.volume.check' },
          { id: 'remove', title: 'step.volume.remove' },
          { id: 'verify', title: 'step.volume.verify' },
        ],
      })
    },
  }
}
