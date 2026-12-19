// Домен «Доктор» (T-2.1.10, FR-DIA-01..03): состояние окружения, обновление,
// отчёт `sbx diagnose`, хвост журнала демона и действия над демоном (T-3.6.1,
// FR-DIA-07). Один интерфейс — две реализации: HTTP (клиент openapi-fetch
// передаётся из client.ts) и режим-заглушка в mock/. Типы-алиасы — в
// contracts.ts; домен их переэкспортирует, чтобы компоненты импортировали всё
// из одного модуля. Другие домены устраиваются так же.

import type { components } from '../schema'
import type { Operation } from '../contracts'
import type {
  DaemonLogTail,
  DiagnoseReport,
  EnvironmentHealth,
} from '../contracts'

export type {
  DaemonLogLine,
  DaemonLogTail,
  DiagnoseCheck,
  DiagnoseReport,
  DiagnoseSummary,
  EnvironmentHealth,
  HealthAction,
  HealthCheck,
  HealthSummary,
  Operation,
  SbxHealth,
} from '../contracts'

// --- пакет 3.6: место, скорость, журнал, архив ---

/** Занятое место по `sbx df` и на томе (T-3.6.2, FR-DIA-05) */
export type DiskUsage = components['schemas']['DiskUsage']
/** Сводка одного типа ресурсов */
export type DiskSummary = components['schemas']['DiskSummary']
/** Перечень того, что уберёт очистка */
export type DiskCleanupPreview = components['schemas']['DiskCleanupPreview']
/** Остановленная песочница из перечня очистки */
export type DiskCleanupCandidate = components['schemas']['DiskCleanupCandidate']
/** Род кандидата очистки: обычная, сборщик китов, сборочная приложения */
export type DiskCleanupCandidateKind =
  components['schemas']['DiskCleanupCandidateKind']
/** Итог пробной записи (T-3.6.3, FR-DIA-04) */
export type DiskSpeed = components['schemas']['DiskSpeed']
/** Вердикт замера скорости */
export type DiskSpeedVerdict = components['schemas']['DiskSpeedVerdict']
/** Уровни журнала демона по категориям (T-3.6.4, FR-DIA-11) */
export type DaemonLogLevels = components['schemas']['DaemonLogLevels']
/** Тело смены уровня журнала */
export type LogLevelBody = components['schemas']['LogLevelBody']
/** Состав диагностического архива (T-3.6.7, FR-DIA-09) */
export type ArchivePlan = components['schemas']['ArchivePlan']
/** Строка состава архива */
export type ArchiveEntry = components['schemas']['ArchiveEntry']
/** Идентификатор части архива */
export type ArchiveEntryId = components['schemas']['ArchiveEntryId']
/** Тело запроса архива */
export type ArchiveRequest = components['schemas']['ArchiveRequest']

/** Действие над демоном sbx (FR-DIA-07); операция — `system.daemon.<action>` */
export type DaemonAction = 'start' | 'restart' | 'stop'

/** Пути домена, по которым ходит HTTP-реализация */
export type DiagnosticsGetPath =
  | '/api/v1/system/health'
  | '/api/v1/system/diagnose'
  | '/api/v1/system/daemon-logs'
  // --- пакет 3.6: место, скорость, журнал, архив ---
  | '/api/v1/system/disk-usage'
  | '/api/v1/system/disk-cleanup/preview'
  | '/api/v1/system/log-level'
  | '/api/v1/system/diagnostics-archive'

export type DiagnosticsPostPath =
  | '/api/v1/system/health/refresh'
  | '/api/v1/system/daemon'
  // --- пакет 3.6: место, скорость, журнал, архив ---
  | '/api/v1/system/disk-cleanup'
  | '/api/v1/system/disk-speed'
  | '/api/v1/system/diagnostics-archive'

export type DiagnosticsPutPath = '/api/v1/system/log-level'

/** Результат вызова openapi-fetch до сужения типов */
interface CallResult {
  data?: unknown
  error?: unknown
  response: Response
}

/** Минимальная поверхность openapi-fetch клиента для этого домена */
export interface DiagnosticsHttpClient {
  GET(
    path: DiagnosticsGetPath,
    init?: { params?: { query?: Record<string, unknown> } },
  ): Promise<CallResult>
  POST(
    path: DiagnosticsPostPath,
    init?: { body?: unknown },
  ): Promise<CallResult>
  PUT(path: DiagnosticsPutPath, init?: { body?: unknown }): Promise<CallResult>
}

/** Функция разворачивания ответа: проверяет конверт ошибки и отдаёт данные */
export type UnwrapFn = <T>(call: () => Promise<CallResult>) => Promise<T>

/** Поверхность домена: её реализуют HTTP-клиент и режим-заглушка */
export interface DiagnosticsApi {
  /** Состояние окружения из кеша ядра (5 минут); без свежего кеша — без сети */
  getHealth(): Promise<EnvironmentHealth>
  /** Полная проверка, включая сетевые пробы; результат идёт в кеш ядра */
  refreshHealth(): Promise<EnvironmentHealth>
  /** Отчёт `sbx diagnose --json` без потерь (FR-DIA-02) */
  getDiagnoseReport(): Promise<DiagnoseReport>
  /** Хвост журнала демона; предел — 100 000 строк */
  getDaemonLogTail(maxLines?: number): Promise<DaemonLogTail>
  /**
   * Действие над демоном sbx (T-3.6.1, FR-DIA-07): 202 и операция
   * `system.daemon.<action>`; без sbx — 503 `system.no_sbx`
   */
  daemonAction(action: DaemonAction): Promise<Operation>
}

/** Поверхность домена «место, скорость, журнал, архив» (пакет 3.6) */
export interface DiskApi {
  /** Занятое место: сводки, том, подробности; без демона — 503 `daemon.not_running` */
  getDiskUsage(): Promise<DiskUsage>
  /** Перечень очистки: `sbx prune --dry-run`, ничего не удаляет */
  getCleanupPreview(): Promise<DiskCleanupPreview>
  /**
   * Очистка подтверждённых кандидатов: 202 и операция `system.disk_cleanup`
   * (шаги `preview`/`command`/`verify`); перечень изменился — `cleanup.preview_changed`
   */
  submitDiskCleanup(candidates: string[]): Promise<Operation>
  /** Пробная запись в каталог состояния `sbx`: скорость и вердикт */
  measureDiskSpeed(): Promise<DiskSpeed>
  /** Действующие уровни журнала демона (`general`, `proxy`) */
  getLogLevels(): Promise<DaemonLogLevels>
  /**
   * Смена уровня журнала демона: 202 и операция `system.log_level`
   * (шаги `command`/`verify`)
   */
  submitLogLevel(body: LogLevelBody): Promise<Operation>
  /** Состав диагностического архива и папка по умолчанию */
  getArchivePlan(): Promise<ArchivePlan>
  /**
   * Сборка диагностического архива: 202 и операция
   * `system.diagnostics_export` (шаги `collect`/`redact`/`write`);
   * папка недоступна — 400 `archive.destination_invalid`
   */
  submitArchive(request: ArchiveRequest): Promise<Operation>
}

/** HTTP-реализация: вызовы типизированным клиентом, разворачивание — из client.ts */
export function createHttpDiagnosticsApi(
  client: DiagnosticsHttpClient,
  unwrap: UnwrapFn,
): DiagnosticsApi {
  return {
    async getHealth() {
      return unwrap<EnvironmentHealth>(() =>
        client.GET('/api/v1/system/health'),
      )
    },

    async refreshHealth() {
      return unwrap<EnvironmentHealth>(() =>
        client.POST('/api/v1/system/health/refresh'),
      )
    },

    async getDiagnoseReport() {
      return unwrap<DiagnoseReport>(() => client.GET('/api/v1/system/diagnose'))
    },

    async getDaemonLogTail(maxLines?: number) {
      return unwrap<DaemonLogTail>(() =>
        client.GET('/api/v1/system/daemon-logs', {
          ...(maxLines === undefined
            ? {}
            : { params: { query: { maxLines } } }),
        }),
      )
    },

    async daemonAction(action) {
      return unwrap<Operation>(() =>
        client.POST('/api/v1/system/daemon', { body: { action } }),
      )
    },
  }
}

/** HTTP-реализация домена «место, скорость, журнал, архив» (пакет 3.6) */
export function createHttpDiskApi(
  client: DiagnosticsHttpClient,
  unwrap: UnwrapFn,
): DiskApi {
  return {
    async getDiskUsage() {
      return unwrap<DiskUsage>(() => client.GET('/api/v1/system/disk-usage'))
    },

    async getCleanupPreview() {
      return unwrap<DiskCleanupPreview>(() =>
        client.GET('/api/v1/system/disk-cleanup/preview'),
      )
    },

    async submitDiskCleanup(candidates) {
      return unwrap<Operation>(() =>
        client.POST('/api/v1/system/disk-cleanup', {
          body: { candidates },
        }),
      )
    },

    async measureDiskSpeed() {
      return unwrap<DiskSpeed>(() => client.POST('/api/v1/system/disk-speed'))
    },

    async getLogLevels() {
      return unwrap<DaemonLogLevels>(() =>
        client.GET('/api/v1/system/log-level'),
      )
    },

    async submitLogLevel(body) {
      return unwrap<Operation>(() =>
        client.PUT('/api/v1/system/log-level', { body }),
      )
    },

    async getArchivePlan() {
      return unwrap<ArchivePlan>(() =>
        client.GET('/api/v1/system/diagnostics-archive'),
      )
    },

    async submitArchive(request) {
      return unwrap<Operation>(() =>
        client.POST('/api/v1/system/diagnostics-archive', { body: request }),
      )
    },
  }
}
