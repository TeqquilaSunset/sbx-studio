// Домен глобальной политики (пакет 3.2, T-3.2.4, FR-NET-10): смена режима —
// операция `policy.init` (202), немедленное применение — операция
// `policy.refresh` (202). Показ режима остаётся в домене network-rules
// (`GET /network/policy`). Один интерфейс — две реализации: HTTP и
// режим-заглушка (в демо оба действия недоступны).

import type { Client } from 'openapi-fetch'

import { ApiError } from '../errors'
import type { Operation } from '../contracts'
import type { components, paths } from '../schema'

export type PolicyModeBody = components['schemas']['PolicyModeBody']
// В схеме поле — строка без перечня (неизвестный режим отвергает ядро кодом 400,
// а не стандартным 422); допустимые значения интерфейс знает сам — как ядро
// (`POLICY_MODES` в `network/policy_mode.py`).
export type PolicyMode = 'allow-all' | 'balanced' | 'deny-all'

/** Поверхность домена: её реализуют HTTP-клиент и режим-заглушка */
export interface NetworkPolicyApi {
  /**
   * Сменить режим глобальной политики (FR-NET-10): 202 и операция
   * `policy.init` — смена идёт через сброс, демон перезапускается вместе
   * с работающими песочницами.
   */
  changePolicyMode(mode: PolicyMode): Promise<Operation>
  /** Применить правила удалённого управления немедленно: 202 и операция `policy.refresh` */
  refreshPolicy(): Promise<Operation>
}

export interface NetworkPolicyHttpDeps {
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
export function createHttpNetworkPolicyApi({
  client,
  unwrap,
}: NetworkPolicyHttpDeps): NetworkPolicyApi {
  return {
    changePolicyMode(mode) {
      return unwrap<Operation>(() =>
        client.POST('/api/v1/network/policy/mode', { body: { mode } }),
      )
    },

    refreshPolicy() {
      return unwrap<Operation>(() =>
        client.POST('/api/v1/network/policy/refresh'),
      )
    },
  }
}

// ---------------------------------------------------------------------------
// Режим-заглушка: оба действия меняют настоящий sbx — в демо отказ
// `sbx.demo_no_record`; в ограниченном режиме — 503 `system.no_sbx`.
// ---------------------------------------------------------------------------

function mockNoSbxError(): ApiError {
  return new ApiError(503, {
    code: 'system.no_sbx',
    params: {},
    technical: 'sbx client is unavailable',
    details: [],
    hints: [],
    output: '',
  })
}

function mockDemoError(): ApiError {
  return new ApiError(409, {
    code: 'sbx.demo_no_record',
    params: {},
    technical: 'mock: changing global policy is unavailable in demo',
    details: [],
    hints: [],
    output: '',
  })
}

export interface MockNetworkPolicyOptions {
  /** Ограниченный режим e2e: sbx не найден — действия 503 */
  noSbx?: boolean
}

/** Домен глобальной политики без ядра: действия в демо недоступны */
export function createMockNetworkPolicyApi(
  options: MockNetworkPolicyOptions = {},
): NetworkPolicyApi {
  const noSbx = options.noSbx ?? false
  return {
    async changePolicyMode() {
      if (noSbx) throw mockNoSbxError()
      throw mockDemoError()
    },

    async refreshPolicy() {
      if (noSbx) throw mockNoSbxError()
      throw mockDemoError()
    },
  }
}
