// Домен «место, скорость, журнал, архив» (пакет 3.6) для режима-заглушки:
// демо-данные в памяти без личных данных. Операции очистки, смены уровня
// и сборки архива проигрываются общим движком по шагам (mock-operation);
// сценарий e2e `disk_changed` роняет очистку на шаге preview кодом
// cleanup.preview_changed. Сценарии без демона отвечают 503
// daemon.not_running на маршруты, которым демон нужен.

import { ApiError } from '../errors'
import type { DiskApi } from '../domains/diagnostics'
import type { components } from '../schema'

import {
  immediateMockOperation,
  type MockOperationRunner,
  type MockOperationSpec,
} from './mock-operation'

type DiskUsage = components['schemas']['DiskUsage']
type DiskCleanupPreview = components['schemas']['DiskCleanupPreview']
type DiskSpeed = components['schemas']['DiskSpeed']
type ArchivePlan = components['schemas']['ArchivePlan']

const MINUTE_MS = 60_000

/** Занятое место: сводки «sbx df» и том каталога состояния — демо-цифры */
const MOCK_DISK_USAGE: DiskUsage = {
  checkedAt: new Date().toISOString(),
  volume: { freeBytes: 128_849_018_880, totalBytes: 512_110_190_592 },
  summaries: [
    {
      type: 'Images',
      size: 4_500_971_520,
      reclaimable: 1_206_859_776,
      active: 12,
      totalCount: 20,
    },
    {
      type: 'Containers',
      size: 2_013_265_920,
      reclaimable: 602_931_200,
      active: 3,
      totalCount: 7,
    },
    {
      type: 'Local Volumes',
      size: 1_258_291_200,
      reclaimable: 314_572_800,
      active: 2,
      totalCount: 5,
    },
    {
      type: 'Kit Registry Cache',
      size: 838_860_800,
      reclaimable: 838_860_800,
      active: null,
      totalCount: null,
    },
  ],
  images: [
    {
      id: 'sha256:4f2a9c1e8b7d',
      names: ['kit-demo0000demo:1.0.0'],
      size: 2_147_483_648,
      uniqueSize: 1_073_741_824,
      sharedSize: 1_073_741_824,
      containers: 3,
      createdAt: new Date(Date.now() - 120 * MINUTE_MS).toISOString(),
    },
    {
      id: 'sha256:9c8b7d6e5a4f',
      names: ['kit-demo1111demo:0.9.0'],
      size: 2_353_487_872,
      uniqueSize: 1_280_000_000,
      sharedSize: 1_073_487_872,
      containers: 1,
      createdAt: new Date(Date.now() - 300 * MINUTE_MS).toISOString(),
    },
  ],
  containers: [
    {
      id: 'c-4f2a9c1e',
      name: 'sbx-dotnet10',
      image: 'kit-demo0000demo:1.0.0',
      state: 'running',
      size: 1_073_741_824,
      localVolumes: 2,
      createdAt: new Date(Date.now() - 90 * MINUTE_MS).toISOString(),
    },
    {
      id: 'c-8b7d3e02',
      name: 'sbxstudio-build-demo-image-1',
      image: 'kit-demo1111demo:0.9.0',
      state: 'exited',
      size: 602_931_200,
      localVolumes: 1,
      createdAt: new Date(Date.now() - 240 * MINUTE_MS).toISOString(),
    },
  ],
  volumes: [
    {
      name: 'sbx-vol-dotnet10-nuget',
      size: 209_715_200,
      links: 1,
    },
    {
      name: 'sbx-vol-dotnet10-tools',
      size: 104_857_600,
      links: 0,
    },
  ],
}

/** Перечень очистки: сборщик китов, сборочная приложения, обычная */
const MOCK_CLEANUP_PREVIEW: DiskCleanupPreview = {
  checkedAt: new Date().toISOString(),
  candidates: [
    {
      name: 'sbx-kit-builder',
      agent: null,
      stoppedAt: null,
      mounts: ['/var/lib/sbx/kit-builder'],
      workspaces: [],
      kind: 'kit_builder',
    },
    {
      name: 'sbxstudio-build-demo-image-1',
      agent: 'shell',
      stoppedAt: new Date(Date.now() - 45 * MINUTE_MS).toISOString(),
      mounts: [],
      workspaces: ['/var/lib/sbx/workspaces/build-demo-image-1'],
      kind: 'app_build',
    },
    {
      name: 'dotnet10',
      agent: 'opencode',
      stoppedAt: new Date(Date.now() - 20 * MINUTE_MS).toISOString(),
      mounts: ['/var/lib/sbx/volumes/dotnet10-nuget'],
      workspaces: ['/var/lib/sbx/workspaces/dotnet10'],
      kind: 'regular',
    },
  ],
  skippedUnknownStop: 1,
}

/** Замер скорости: 32 МБ за 850 мс — «качается» */
function mockDiskSpeed(): DiskSpeed {
  return {
    checkedAt: new Date().toISOString(),
    bytesWritten: 33_554_432,
    elapsedMs: 850,
    bytesPerSecond: 39_475_800,
    verdict: 'flowing',
    thresholdBytesPerSecond: 1_048_576,
  }
}

const ARCHIVE_ZIP_PATH =
  'C:/sbx-demo/Downloads/sbx-studio-diagnostics-20261219-120000.zip'

/** Состав архива: журнал демона недоступен без демона */
function mockArchivePlan(daemonRunning: boolean): ArchivePlan {
  const daemonLog = daemonRunning
    ? { available: true, reason: null }
    : { available: false, reason: 'daemon.not_running' }
  return {
    entries: [
      {
        id: 'app_log',
        available: true,
        includedByDefault: true,
        sizeBytes: 65_536,
        reason: null,
      },
      {
        id: 'app_settings',
        available: true,
        includedByDefault: true,
        sizeBytes: 4_096,
        reason: null,
      },
      {
        id: 'doctor',
        available: true,
        includedByDefault: true,
        sizeBytes: 12_288,
        reason: null,
      },
      {
        id: 'daemon_log',
        available: daemonLog.available,
        includedByDefault: true,
        sizeBytes: daemonLog.available ? 258_048 : null,
        reason: daemonLog.reason,
      },
      {
        id: 'diagnose',
        available: true,
        includedByDefault: true,
        sizeBytes: 18_432,
        reason: null,
      },
      {
        id: 'sbx_settings',
        available: daemonRunning,
        includedByDefault: true,
        sizeBytes: daemonRunning ? 61_440 : null,
        reason: daemonRunning ? null : 'daemon.not_running',
      },
      {
        id: 'environment',
        available: true,
        includedByDefault: true,
        sizeBytes: 2_048,
        reason: null,
      },
    ],
    defaultDestination: 'C:/sbx-demo/Downloads',
  }
}

export interface MockDiskOptions {
  /** Ограниченный режим e2e: sbx не найден */
  noSbx?: boolean
  /** Текущее состояние демона в заглушке окружения */
  daemonDown?: () => boolean
  /** Сценарий e2e: перечень изменился после просмотра */
  previewChanged?: boolean
  /** Проигрыватель операций заглушки: шаги по таймеру */
  runOperation?: MockOperationRunner
}

/** Ошибка «демон не работает» — как в ядре (503 daemon.not_running) */
function daemonNotRunning(technical: string): ApiError {
  return new ApiError(503, {
    code: 'daemon.not_running',
    params: {},
    technical,
    details: [],
    hints: [],
    output: '',
  })
}

/** Спецификация операции очистки (шаги по контракту А) */
function cleanupOperationSpec(
  candidates: string[],
  previewChanged: boolean,
): MockOperationSpec {
  const steps: MockOperationSpec['steps'] = [
    { id: 'preview', title: 'step.disk_cleanup.preview' },
    { id: 'command', title: 'step.disk_cleanup.command' },
    {
      id: 'verify',
      title: 'step.disk_cleanup.verify',
      detail: { removed: candidates.length, remaining: 0 },
    },
  ]
  return {
    type: 'system.disk_cleanup',
    title: { code: 'op.system.disk_cleanup' },
    object: null,
    queueClass: 'settings',
    steps,
    // Сценарий e2e: перечень успел измениться — ничего не удалено
    ...(previewChanged
      ? {
          failure: {
            stepId: 'preview',
            error: {
              code: 'cleanup.preview_changed',
              params: { added: 1, removed: 2 },
              technical: 'mock: cleanup preview changed after confirmation',
              details: [],
              hints: [],
              output: '',
            },
          },
        }
      : {}),
    delayMs: 150,
  }
}

/** Домен «место, скорость, журнал, архив» без ядра: демо-данные в памяти */
export function createMockDiskApi(options: MockDiskOptions = {}): DiskApi {
  const noSbx = options.noSbx ?? false
  const daemonDown = options.daemonDown ?? (() => false)
  const runOperation = options.runOperation ?? immediateMockOperation
  const previewChanged = options.previewChanged ?? false

  // Уровни журнала демона: состояние в памяти, смена применяется сразу
  const levels: { general: string; proxy: string } = {
    general: 'info',
    proxy: 'info',
  }

  const requireDaemon = (technical: string) => {
    if (noSbx || daemonDown()) throw daemonNotRunning(technical)
  }

  return {
    async getDiskUsage() {
      requireDaemon('mock: disk usage requires the sbx daemon')
      return {
        ...MOCK_DISK_USAGE,
        checkedAt: new Date().toISOString(),
        images: MOCK_DISK_USAGE.images?.map((image) => ({ ...image })),
        containers: MOCK_DISK_USAGE.containers?.map((container) => ({
          ...container,
        })),
        volumes: MOCK_DISK_USAGE.volumes?.map((volume) => ({ ...volume })),
        summaries: MOCK_DISK_USAGE.summaries?.map((summary) => ({
          ...summary,
        })),
      }
    },

    async getCleanupPreview() {
      requireDaemon('mock: cleanup preview requires the sbx daemon')
      return {
        ...MOCK_CLEANUP_PREVIEW,
        checkedAt: new Date().toISOString(),
        candidates: MOCK_CLEANUP_PREVIEW.candidates?.map((candidate) => ({
          ...candidate,
          mounts: [...(candidate.mounts ?? [])],
          workspaces: [...(candidate.workspaces ?? [])],
        })),
      }
    },

    async submitDiskCleanup(candidates) {
      requireDaemon('mock: cleanup requires the sbx daemon')
      if (candidates.length === 0) {
        throw new ApiError(400, {
          code: 'cleanup.empty',
          params: {},
          technical: 'mock: cleanup candidates list is empty',
          details: [],
          hints: [],
          output: '',
        })
      }
      return runOperation(cleanupOperationSpec(candidates, previewChanged))
    },

    async measureDiskSpeed() {
      // Контракт Б: демон для замера не нужен
      return mockDiskSpeed()
    },

    async getLogLevels() {
      requireDaemon('mock: log levels require the sbx daemon')
      return { checkedAt: new Date().toISOString(), ...levels }
    },

    async submitLogLevel(body) {
      requireDaemon('mock: log level change requires the sbx daemon')
      // Состояние меняется сразу: перечитанные уровни уже новые
      if (body.target === 'general' || body.target === 'all') {
        levels.general = body.level
      }
      if (body.target === 'proxy' || body.target === 'all') {
        levels.proxy = body.level
      }
      return runOperation({
        type: 'system.log_level',
        title: {
          code: 'op.system.log_level',
          params: { target: body.target, level: body.level },
        },
        object: null,
        queueClass: 'settings',
        steps: [
          { id: 'command', title: 'step.log_level.command' },
          {
            id: 'verify',
            title: 'step.log_level.verify',
            detail: { general: levels.general, proxy: levels.proxy },
          },
        ],
        delayMs: 150,
      })
    },

    async getArchivePlan() {
      // Контракт Г: план работает и без демона — части помечены недоступными
      return mockArchivePlan(!noSbx && !daemonDown())
    },

    async submitArchive(request) {
      // Проверка папки — как в ядре, упрощённо: пустой или относительный путь
      const destination = request.destination.trim()
      if (
        destination === '' ||
        (!destination.startsWith('/') && !/^[A-Za-z]:[\\/]/.test(destination))
      ) {
        throw new ApiError(400, {
          code: 'archive.destination_invalid',
          params: { reason: 'not_absolute' },
          technical: 'mock: archive destination must be an absolute path',
          details: [],
          hints: [],
          output: '',
        })
      }
      if (request.entries.length === 0) {
        throw new ApiError(400, {
          code: 'api.unknown',
          params: {},
          technical: 'mock: archive entries list is empty',
          details: [],
          hints: [],
          output: '',
        })
      }
      return runOperation({
        type: 'system.diagnostics_export',
        title: { code: 'op.system.diagnostics_export' },
        object: null,
        queueClass: 'settings',
        steps: [
          {
            id: 'collect',
            title: 'step.archive.collect',
            detail: { parts: request.entries.length },
          },
          {
            id: 'redact',
            title: 'step.archive.redact',
            detail: { secrets: 3, personal: 7 },
          },
          {
            id: 'write',
            title: 'step.archive.write',
            detail: { path: ARCHIVE_ZIP_PATH, sizeBytes: 48_211, files: 7 },
          },
        ],
        delayMs: 150,
      })
    },
  }
}
