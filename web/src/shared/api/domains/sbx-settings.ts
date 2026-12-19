// Домен «Настройки sbx» (T-3.6.9…T-3.6.11, FR-SET-01…05): таблица настроек
// `sbx settings ls` с карточками частых настроек, изменение и сброс одной
// настройки операциями `settings.apply`/`settings.unset` и проба сетевого
// пути к реестру (только по действию пользователя, NFR-PRV-01). Один
// интерфейс — две реализации: HTTP (клиент openapi-fetch передаётся из
// client.ts) и режим-заглушка в mock/sbx-settings.ts. Другие домены
// устраиваются так же.

import type { components } from '../schema'
import type { Operation } from '../contracts'

/** Строка таблицы настроек sbx (значение — с маской вместо учётных данных) */
export type SbxSetting = components['schemas']['SbxSetting']

/** Карточка частой настройки: идентификатор и ключи строк таблицы */
export type SbxSettingCard = components['schemas']['SbxSettingCard']

/** Таблица настроек sbx и карточки частых настроек */
export type SbxSettingsTable = components['schemas']['SbxSettingsTable']

/** Итог проверки сетевого пути к реестру (FR-SET-04) */
export type RegistryPath = components['schemas']['RegistryPath']

export type RegistryPathStatus = components['schemas']['RegistryPathStatus']

/** Пути домена, по которым ходит HTTP-реализация */
export type SbxSettingsGetPath = '/api/v1/sbx/settings'

export type SbxSettingsPostPath =
  '/api/v1/sbx/settings/{key}' | '/api/v1/system/registry-path'

export type SbxSettingsDeletePath = '/api/v1/sbx/settings/{key}'

/** Результат вызова openapi-fetch до сужения типов */
interface CallResult {
  data?: unknown
  error?: unknown
  response: Response
}

/** Минимальная поверхность openapi-fetch клиента для этого домена */
export interface SbxSettingsHttpClient {
  GET(path: SbxSettingsGetPath): Promise<CallResult>
  POST(
    path: SbxSettingsPostPath,
    init?: { body?: unknown; params?: { path?: { key?: string } } },
  ): Promise<CallResult>
  DELETE(
    path: SbxSettingsDeletePath,
    init?: { params?: { path: { key: string } } },
  ): Promise<CallResult>
}

/** Функция разворачивания ответа: проверяет конверт ошибки и отдаёт данные */
export type SbxSettingsUnwrapFn = <T>(
  call: () => Promise<CallResult>,
) => Promise<T>

/** Поверхность домена: её реализуют HTTP-клиент и режим-заглушка */
export interface SbxSettingsApi {
  /** Таблица настроек sbx с карточками частых настроек (FR-SET-01) */
  getSbxSettingsTable(): Promise<SbxSettingsTable>
  /**
   * Изменить настройку (FR-SET-02): 202 и операция `settings.apply`;
   * ошибки на подаче — 400 `sbx_setting.*`, без демона — 503
   */
  setSbxSetting(key: string, value: unknown): Promise<Operation>
  /**
   * Сбросить переопределение (FR-SET-05): 202 и операция `settings.unset`;
   * нет переопределения — 400 `sbx_setting.no_override`
   */
  unsetSbxSetting(key: string): Promise<Operation>
  /**
   * Проба сетевого пути к реестру (FR-SET-04); в демо-режиме — 503
   * `registry_path.demo`, сетевых проб в демо нет
   */
  checkRegistryPath(): Promise<RegistryPath>
}

/** HTTP-реализация: вызовы типизированным клиентом, разворачивание — из client.ts */
export function createHttpSbxSettingsApi(
  client: SbxSettingsHttpClient,
  unwrap: SbxSettingsUnwrapFn,
): SbxSettingsApi {
  return {
    async getSbxSettingsTable() {
      return unwrap<SbxSettingsTable>(() => client.GET('/api/v1/sbx/settings'))
    },

    async setSbxSetting(key, value) {
      return unwrap<Operation>(() =>
        client.POST('/api/v1/sbx/settings/{key}', {
          params: { path: { key } },
          body: { value },
        }),
      )
    },

    async unsetSbxSetting(key) {
      return unwrap<Operation>(() =>
        client.DELETE('/api/v1/sbx/settings/{key}', {
          params: { path: { key } },
        }),
      )
    },

    async checkRegistryPath() {
      return unwrap<RegistryPath>(() =>
        client.POST('/api/v1/system/registry-path'),
      )
    },
  }
}
