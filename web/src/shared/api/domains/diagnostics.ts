// Домен «Доктор» (T-2.1.10, FR-DIA-01..03): состояние окружения, обновление,
// отчёт `sbx diagnose`, хвост журнала демона и действия над демоном (T-3.6.1,
// FR-DIA-07). Один интерфейс — две реализации: HTTP (клиент openapi-fetch
// передаётся из client.ts) и режим-заглушка в mock/. Типы-алиасы — в
// contracts.ts; домен их переэкспортирует, чтобы компоненты импортировали всё
// из одного модуля. Другие домены устраиваются так же.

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

/** Действие над демоном sbx (FR-DIA-07); операция — `system.daemon.<action>` */
export type DaemonAction = 'start' | 'restart' | 'stop'

/** Пути домена, по которым ходит HTTP-реализация */
export type DiagnosticsGetPath =
  | '/api/v1/system/health'
  | '/api/v1/system/diagnose'
  | '/api/v1/system/daemon-logs'

export type DiagnosticsPostPath = '/api/v1/system/health/refresh'

/** Маршрут действия над демоном; в схеме появится после интеграции ядра */
export type DaemonPostPath = '/api/v1/system/daemon'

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

/** HTTP-реализация: вызовы типизированным клиентом, разворачивание — из client.ts */
export function createHttpDiagnosticsApi(
  client: DiagnosticsHttpClient,
  unwrap: UnwrapFn,
): DiagnosticsApi {
  // Маршрут действия над демоном появится в сгенерированной схеме позже
  // (T-3.6.1): до этого клиент вызывается с ослабленной типизацией пути;
  // после регенерации обёртка уходит (как в домене хранилищ).
  const post = client.POST as unknown as (
    path: string,
    init?: { body?: unknown },
  ) => Promise<CallResult>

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
        post('/api/v1/system/daemon', { body: { action } }),
      )
    },
  }
}
