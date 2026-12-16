// Домен ключей (пакет 2.7, FR-SEC-01/02/04): список, создание/обновление
// пользовательского ключа и удаление. Один интерфейс — две реализации: HTTP
// поверх типизированного клиента ядра и режим-заглушка по записи secret-ls.json.

import type { Client } from 'openapi-fetch'

import { ApiError } from '../errors'
import type {
  Operation,
  SecretRemoveRequest,
  SecretSetInput,
  SecretsView,
} from '../contracts'
import type { paths } from '../schema'

export type {
  CustomSecretView,
  Operation,
  SecretRemoveRequest,
  SecretSetInput,
  SecretsView,
  ServiceSecretView,
} from '../contracts'

/** Поверхность домена: её реализуют HTTP-клиент и режим-заглушка */
export interface SecretsApi {
  /** Список ключей; `sandbox` фильтрует по области песочницы (FR-SEC-01) */
  listSecrets(sandbox?: string): Promise<SecretsView>
  /**
   * Создать или обновить пользовательский ключ операцией `secret.set`;
   * значение передаётся отдельным аргументом и только в теле запроса.
   */
  setSecret(request: SecretSetInput, value: string): Promise<Operation>
  /** Удалить пользовательский ключ операцией `secret.remove` (FR-SEC-04) */
  removeSecret(request: SecretRemoveRequest): Promise<Operation>
}

export interface SecretsHttpDeps {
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
export function createHttpSecretsApi({
  client,
  unwrap,
}: SecretsHttpDeps): SecretsApi {
  return {
    listSecrets(sandbox) {
      return unwrap<SecretsView>(() =>
        client.GET('/api/v1/secrets', {
          params: {
            query: sandbox === undefined || sandbox === '' ? {} : { sandbox },
          },
        }),
      )
    },

    setSecret(request, value) {
      return unwrap<Operation>(() =>
        client.POST('/api/v1/secrets', {
          body: { ...request, value },
        }),
      )
    },

    removeSecret(request) {
      return unwrap<Operation>(() =>
        client.POST('/api/v1/secrets/remove', { body: request }),
      )
    },
  }
}

// ---------------------------------------------------------------------------
// Режим-заглушка без ядра: запись secret-ls.json (один сервисный ключ)
// ---------------------------------------------------------------------------

const MOCK_SECRETS: SecretsView = {
  service: [
    {
      scope: 'global',
      type: 'service',
      name: 'sbxstudio-probe-ch03',
      maskedValue: '(stored)',
    },
  ],
  custom: [],
  shadowedServices: [],
  envOnlyCount: 0,
}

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
    technical: 'mock: changing secrets is unavailable in demo',
    details: [],
    hints: [],
    output: '',
  })
}

const cloneSecrets = (view: SecretsView): SecretsView => ({
  service: view.service.map((item) => ({ ...item })),
  custom: view.custom.map((item) => ({
    ...item,
    targets: [...item.targets],
  })),
  shadowedServices: [...view.shadowedServices],
  envOnlyCount: view.envOnlyCount,
})

export interface MockSecretsOptions {
  /** Ограниченный режим e2e: sbx не найден — маршруты отвечают 503 */
  noSbx?: boolean
}

/** Домен ключей без ядра: запись secret-ls.json, действия в демо недоступны */
export function createMockSecretsApi(
  options: MockSecretsOptions = {},
): SecretsApi {
  const noSbx = options.noSbx ?? false
  const rejectUnavailable = (): Promise<never> =>
    Promise.reject(noSbx ? noSbxError() : demoNoRecordError())
  return {
    async listSecrets(sandbox) {
      if (noSbx) throw noSbxError()
      const view = cloneSecrets(MOCK_SECRETS)
      if (sandbox === undefined || sandbox === '') return view
      return {
        service: view.service.filter((item) => item.scope === sandbox),
        custom: view.custom.filter((item) => item.scope === sandbox),
        shadowedServices: view.shadowedServices,
        envOnlyCount: view.envOnlyCount,
      }
    },

    setSecret() {
      return rejectUnavailable()
    },

    removeSecret() {
      return rejectUnavailable()
    },
  }
}
