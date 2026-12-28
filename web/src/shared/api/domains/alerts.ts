// Домен оповещений обзора (FR-DASH-04, T-3.6.13, SC-01): блок «Требует
// внимания» читает GET /alerts — профили без шаблона и тара, образы после
// сборки, ключи провайдеров, сертификаты и оставшиеся сборочные песочницы.
// Один интерфейс — две реализации: HTTP поверх типизированного клиента ядра
// и режим-заглушка с демо-оповещениями в памяти.

import type { Client } from 'openapi-fetch'

import type { Alert, AlertsView } from '../contracts'
import type { paths } from '../schema'

export type {
  Alert,
  AlertAction,
  AlertKind,
  AlertSeverity,
  AlertsView,
} from '../contracts'

/** Поверхность домена: её реализуют HTTP-клиент и режим-заглушка */
export interface AlertsApi {
  /** Оповещения обзора: строки, непроверенные виды и момент расчёта */
  alerts(): Promise<AlertsView>
}

export interface AlertsHttpDeps {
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
export function createHttpAlertsApi({
  client,
  unwrap,
}: AlertsHttpDeps): AlertsApi {
  return {
    alerts() {
      return unwrap<AlertsView>(() =>
        client.GET('/api/v1/alerts', REQUEST_INIT),
      )
    },
  }
}

// ---------------------------------------------------------------------------
// Режим-заглушка (VITE_API_MODE=mock): демо-оповещения в памяти — по одному
// на вид (истекающий сертификат — corp.pem, через 12 дней)
// ---------------------------------------------------------------------------

const MOCK_ALERT_ITEMS: Alert[] = [
  {
    kind: 'profile_without_artifact',
    severity: 'warn',
    message: {
      code: 'alert.profile_without_artifact',
      params: { profile: 'demo', image: 'demo-shell', version: '1.0.0' },
    },
    action: {
      code: 'alert.action.build_image',
      params: { image: 'demo-shell' },
    },
  },
  {
    kind: 'image_outdated',
    severity: 'warn',
    message: {
      code: 'alert.image_outdated',
      params: { image: 'demo-agent-tools' },
    },
    action: {
      code: 'alert.action.build_image',
      params: { image: 'demo-agent-tools' },
    },
  },
  {
    kind: 'provider_key_missing',
    severity: 'warn',
    message: {
      code: 'alert.provider_key_missing',
      params: { provider: 'demo-cloud', env: 'DEMO_CLOUD_API_KEY' },
    },
    action: {
      code: 'alert.action.add_key',
      params: { env: 'DEMO_CLOUD_API_KEY' },
    },
  },
  {
    kind: 'certificate_expiring',
    severity: 'warn',
    message: {
      code: 'alert.certificate_expiring',
      params: { file: 'corp.pem', count: 12 },
    },
    action: {
      code: 'alert.action.open_certificates',
      params: {},
    },
  },
  {
    kind: 'build_sandbox_left',
    severity: 'warn',
    message: {
      code: 'alert.build_sandbox_left',
      params: { names: 'sbx-kit-demo-leftover', count: 1 },
    },
    action: {
      code: 'alert.action.open_sandboxes',
      params: {},
    },
  },
]

/** Домен оповещений без ядра: демо-строки в памяти и текущий момент расчёта */
export function createMockAlertsApi(): AlertsApi {
  return {
    async alerts() {
      return {
        items: MOCK_ALERT_ITEMS.map((item) => structuredClone(item)),
        unchecked: [],
        checkedAt: new Date().toISOString(),
      }
    },
  }
}
