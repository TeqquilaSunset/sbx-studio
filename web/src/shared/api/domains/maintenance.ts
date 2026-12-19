// Домен обслуживания sbx (пакет 3.6, T-3.6.5, T-3.6.8, T-3.6.6): выход из
// Docker, обновление и сброс. Все три действия подаются операциями (202):
// `system.logout`, `system.update`, `system.reset`. Один интерфейс — две
// реализации: HTTP поверх типизированного клиента ядра и режим-заглушка
// (mock/maintenance.ts).

import type { Client } from 'openapi-fetch'

import type { Operation } from '../contracts'
import type { components, paths } from '../schema'

export type { Operation } from '../contracts'

/** Тело сброса: сохранить ли сохранённые ключи (`--preserve-secrets`) */
export type ResetBody = components['schemas']['ResetBody']

/** Поверхность домена: её реализуют HTTP-клиент и режим-заглушка */
export interface MaintenanceApi {
  /**
   * Выйти из Docker (T-3.6.5, FR-DIA-12): 202 и операция `system.logout`;
   * работающие песочницы будут остановлены — подтверждение на интерфейсе.
   */
  submitLogout(): Promise<Operation>
  /**
   * Обновить sbx (T-3.6.8, FR-DIA-10): 202 и операция `system.update`;
   * без работающего демона — 503 `daemon.not_running`.
   */
  submitUpdate(): Promise<Operation>
  /**
   * Сбросить sbx (T-3.6.6, FR-DIA-08): 202 и операция `system.reset`
   * (`cancellable=false` — операция не отменяется).
   */
  submitReset(body: ResetBody): Promise<Operation>
}

export interface MaintenanceHttpDeps {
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
export function createHttpMaintenanceApi({
  client,
  unwrap,
}: MaintenanceHttpDeps): MaintenanceApi {
  return {
    submitLogout() {
      return unwrap<Operation>(() => client.POST('/api/v1/system/logout'))
    },

    submitUpdate() {
      return unwrap<Operation>(() => client.POST('/api/v1/system/update'))
    },

    submitReset(body) {
      return unwrap<Operation>(() =>
        client.POST('/api/v1/system/reset', { body }),
      )
    },
  }
}
