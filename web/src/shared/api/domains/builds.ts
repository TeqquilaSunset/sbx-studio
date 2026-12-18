// Домен истории сборок китов (T-3.5.4/3.5.5, SC-30): список записей,
// запись с подробностями, журнал, трассировка, экспорт и удаление записи.
// Один интерфейс — две реализации: HTTP поверх клиента ядра и режим-заглушка
// с демо-записями.

import type { Client } from 'openapi-fetch'

import { ApiError, asErrorBody } from '../errors'
import type {
  BuildExportBody,
  BuildExportResult,
  BuildRecord,
  BuildRecordDetail,
} from '../contracts'
import type { paths } from '../schema'

export type {
  BuildAttachment,
  BuildExportBody,
  BuildExportResult,
  BuildMaterial,
  BuildRecord,
  BuildRecordDetail,
} from '../contracts'

/** Поверхность домена: её реализуют HTTP-клиент и режим-заглушка */
export interface BuildsApi {
  /** Список последних записей истории сборок (`GET /builds?limit=`) */
  listBuilds(limit?: number): Promise<BuildRecord[]>
  /** Запись с платформой, материалами, вложениями и каталогом сборки */
  buildRecord(ref: string): Promise<BuildRecordDetail>
  /** Журнал записи как текст (`GET /builds/{ref}/log`) */
  buildLog(ref: string): Promise<string>
  /** Адрес скачивания трассировки OpenTelemetry (`GET /builds/{ref}/trace`) */
  buildTraceUrl(ref: string): string
  /** Трассировка OpenTelemetry файлом (`GET /builds/{ref}/trace`) */
  downloadBuildTrace(ref: string): Promise<Blob>
  /** Экспортировать запись в выбранную папку (`POST /builds/{ref}/export`) */
  exportBuildRecord(
    ref: string,
    body: BuildExportBody,
  ): Promise<BuildExportResult>
  /** Удалить запись с инфраструктуры сборки (`DELETE /builds/{ref}`) */
  deleteBuildRecord(ref: string): Promise<void>
}

export interface BuildsHttpDeps {
  client: Client<paths>
  unwrap: <T>(
    call: () => Promise<{
      data?: unknown
      error?: unknown
      response: Response
    }>,
  ) => Promise<T>
}

type RawCall = (
  path: string,
  init?: {
    credentials?: RequestCredentials
    body?: unknown
    params?: {
      path?: Record<string, string>
      query?: Record<string, unknown>
    }
  },
) => Promise<{ data?: unknown; error?: unknown; response: Response }>

const REQUEST_INIT = { credentials: 'same-origin' } as const

/** HTTP-реализация домена поверх клиента ядра */
export function createHttpBuildsApi({
  client,
  unwrap,
}: BuildsHttpDeps): BuildsApi {
  // Маршруты истории сборок ещё не внесены в сгенерированную схему (10.39,
  // 10.40): клиент openapi-fetch вызывается с ослабленной типизацией пути.
  const get = client.GET as unknown as RawCall
  const post = client.POST as unknown as RawCall
  const del = client.DELETE as unknown as RawCall

  return {
    async listBuilds(limit = 20) {
      const data = await unwrap<{ items: BuildRecord[] }>(() =>
        get('/api/v1/builds', {
          ...REQUEST_INIT,
          params: { query: { limit } },
        }),
      )
      return data.items
    },

    buildRecord(ref) {
      return unwrap<BuildRecordDetail>(() =>
        get('/api/v1/builds/{ref}', {
          ...REQUEST_INIT,
          params: { path: { ref } },
        }),
      )
    },

    async buildLog(ref) {
      const url = `/api/v1/builds/${encodeURIComponent(ref)}/log`
      const response = await fetch(url, { credentials: 'same-origin' })
      if (!response.ok) {
        const body = asErrorBody(await response.json().catch(() => null))
        throw new ApiError(response.status, body)
      }
      return response.text()
    },

    buildTraceUrl(ref) {
      return `/api/v1/builds/${encodeURIComponent(ref)}/trace`
    },

    // Скачивание идёт отсюда, из слоя API: обращение к сети вне shared/api
    // запрещено статическим тестом NFR-PRV-01.
    async downloadBuildTrace(ref) {
      const response = await fetch(
        `/api/v1/builds/${encodeURIComponent(ref)}/trace`,
        {
          credentials: 'same-origin',
          headers: { 'X-Sbx-Studio': '1' },
        },
      )
      if (!response.ok) {
        const body = asErrorBody(await response.json().catch(() => null))
        throw new ApiError(response.status, body)
      }
      return response.blob()
    },

    exportBuildRecord(ref, body) {
      return unwrap<BuildExportResult>(() =>
        post('/api/v1/builds/{ref}/export', {
          ...REQUEST_INIT,
          params: { path: { ref } },
          body,
        }),
      )
    },

    async deleteBuildRecord(ref) {
      await unwrap<null>(() =>
        del('/api/v1/builds/{ref}', {
          ...REQUEST_INIT,
          params: { path: { ref } },
        }),
      )
    },
  }
}

// ---------------------------------------------------------------------------
// Режим-заглушка (VITE_API_MODE=mock): демо-записи истории сборок в памяти
// ---------------------------------------------------------------------------

const DEMO_LOG = [
  '#1 [internal] load build definition from Dockerfile',
  '#2 [internal] load metadata for docker.io/library/ubuntu:24.04',
  '#3 [1/5] RUN apt-get update',
  '#4 [2/5] COPY kit.yaml /kit.yaml',
  '#5 [3/5] RUN /kit/checks.sh',
  '#6 [4/5] RUN dotnet --info',
  '#7 [5/5] RUN dotnet build --no-restore',
  '#8 exporting to oci image format',
  '#9 naming to docker.io/library/dotnet10:1.0.0 done',
].join('\n')

const DEMO_RECORDS: readonly BuildRecordDetail[] = [
  {
    ref: 'demo-build-dotnet10',
    image: 'dotnet10',
    name: 'dotnet10',
    status: 'completed',
    startedAt: '2026-12-16T10:00:00.000Z',
    completedAt: '2026-12-16T10:02:41.000Z',
    durationSec: 161,
    stepsCompleted: 10,
    stepsTotal: 10,
    stepsCached: 4,
    platform: ['linux/amd64'],
    materials: [
      {
        uri: 'docker.io/library/ubuntu:24.04',
        digests: [
          'sha256:1111111111111111111111111111111111111111111111111111111111111111',
        ],
      },
    ],
    attachments: [
      {
        digest:
          'sha256:2222222222222222222222222222222222222222222222222222222222222222',
        type: 'application/vnd.in-toto+json',
      },
    ],
    context: 'builds/dotnet10',
  },
  {
    ref: 'demo-build-opencode',
    image: 'opencode',
    name: 'opencode',
    status: 'error',
    startedAt: '2026-12-15T14:20:00.000Z',
    completedAt: '2026-12-15T14:20:48.000Z',
    durationSec: 48,
    stepsCompleted: 4,
    stepsTotal: 10,
    stepsCached: 1,
    platform: ['linux/amd64', 'linux/arm64'],
    materials: [
      {
        uri: 'registry.npmjs.org/opencode-ai',
        digests: [
          'sha256:3333333333333333333333333333333333333333333333333333333333333333',
        ],
      },
    ],
    attachments: [],
    context: 'builds/opencode',
  },
  {
    ref: 'demo-build-external',
    image: null,
    name: 'external-tooling',
    status: 'canceled',
    startedAt: null,
    completedAt: null,
    durationSec: 0,
    stepsCompleted: 0,
    stepsTotal: 10,
    stepsCached: 0,
    platform: ['linux/amd64'],
    materials: [],
    attachments: [],
    context: null,
  },
]

function buildNotFound(ref: string): ApiError {
  return new ApiError(404, {
    code: 'build.not_found',
    params: { ref },
    technical: `mock: build record ${ref} not found`,
    details: [],
    hints: [],
    output: '',
  })
}

export interface MockBuildsOptions {
  /** Свои записи вместо демо (тестам) */
  records?: readonly BuildRecordDetail[]
}

/** Домен истории сборок без ядра: демо-записи в памяти */
export function createMockBuildsApi(
  options: MockBuildsOptions = {},
): BuildsApi {
  let records = (options.records ?? DEMO_RECORDS).map((record) =>
    structuredClone(record),
  )

  const requireRecord = (ref: string): BuildRecordDetail => {
    const found = records.find((record) => record.ref === ref)
    if (!found) throw buildNotFound(ref)
    return found
  }

  return {
    async listBuilds(limit = 20) {
      return records
        .slice(0, Math.max(0, limit))
        .map((record) => structuredClone(record))
    },

    async buildRecord(ref) {
      return structuredClone(requireRecord(ref))
    },

    async buildLog(ref) {
      requireRecord(ref)
      return DEMO_LOG
    },

    buildTraceUrl(ref) {
      return `/api/v1/builds/${encodeURIComponent(ref)}/trace`
    },

    async downloadBuildTrace(ref) {
      requireRecord(ref)
      return new Blob([JSON.stringify({ trace: ref }, null, 2)], {
        type: 'application/json',
      })
    },

    async exportBuildRecord(ref, body) {
      requireRecord(ref)
      const destination = body.destination.replace(/[\\/]+$/, '')
      return { path: `${destination}/build-${ref}.json` }
    },

    async deleteBuildRecord(ref) {
      requireRecord(ref)
      records = records.filter((record) => record.ref !== ref)
    },
  }
}
