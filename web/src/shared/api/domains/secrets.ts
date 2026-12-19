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
import {
  immediateMockOperation,
  type MockOperationRunner,
} from '../mock/mock-operation'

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
      // Без источника — значение, как в версии 0.1 (умолчание контракта).
      return unwrap<Operation>(() =>
        client.POST('/api/v1/secrets', {
          body: { ...request, source: request.source ?? 'value', value },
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
  /** Редактируемая заглушка e2e: ключи и операции меняют состояние в памяти */
  interactive?: boolean
  /** Движок операций заглушки: шаги с задержкой и запись в хранилище */
  runOperation?: MockOperationRunner
}

const ENV_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*$/
const MOCK_CUSTOM_MASK = '••••••••'

/** Домен ключей без ядра: запись secret-ls.json, действия в демо недоступны */
export function createMockSecretsApi(
  options: MockSecretsOptions = {},
): SecretsApi {
  const noSbx = options.noSbx ?? false
  const interactive = options.interactive === true && !noSbx
  const runOperation = options.runOperation ?? immediateMockOperation
  const rejectUnavailable = (): Promise<never> =>
    Promise.reject(noSbx ? noSbxError() : demoNoRecordError())

  // Редактируемая заглушка: состояние списка живёт в памяти экземпляра;
  // значение ключа никуда не записывается — только маска.
  const state = cloneSecrets(MOCK_SECRETS)

  const listView = (sandbox?: string): SecretsView => {
    const view = cloneSecrets(state)
    if (sandbox === undefined || sandbox === '') return view
    return {
      service: view.service.filter((item) => item.scope === sandbox),
      custom: view.custom.filter((item) => item.scope === sandbox),
      shadowedServices: view.shadowedServices,
      envOnlyCount: view.envOnlyCount,
    }
  }

  return {
    async listSecrets(sandbox) {
      if (noSbx) throw noSbxError()
      return listView(sandbox)
    },

    async setSecret(request, value) {
      if (!interactive) return rejectUnavailable()
      const hosts = request.hosts
      const envName = request.env
      const badField =
        hosts.length === 0 || hosts.some((host) => host.includes('/'))
          ? 'hosts'
          : !ENV_NAME_RE.test(envName)
            ? 'env'
            : null
      if (badField !== null) {
        return runOperation({
          type: 'secret.set',
          title: { code: 'op.secret.set', params: { env: envName } },
          object: envName,
          steps: [
            {
              id: 'check',
              title: 'step.secret.check',
              detail: { field: badField },
            },
            { id: 'set', title: 'step.secret.set' },
            { id: 'verify', title: 'step.secret.verify' },
          ],
          failure: {
            stepId: 'check',
            error: {
              code: 'secret.invalid_spec',
              params: { field: badField },
              technical: 'mock: invalid secret spec',
              details: [],
              hints: [],
              output: '',
            },
          },
        })
      }
      const scope = request.sandbox ? request.sandbox : 'global'
      const header =
        request.headers !== undefined && request.headers.length > 0
          ? (request.headers[0] ?? null)
          : null
      // Значение не сохраняем даже в памяти заглушки: только маска
      void value
      state.custom.push({
        scope,
        targets: [...hosts],
        env: envName,
        placeholder: request.placeholder ?? '',
        maskedValue: MOCK_CUSTOM_MASK,
        headerBinding: header,
      })
      return runOperation({
        type: 'secret.set',
        title: { code: 'op.secret.set', params: { env: envName } },
        object: envName,
        steps: [
          {
            id: 'check',
            title: 'step.secret.check',
            detail: { hosts: hosts.length },
          },
          { id: 'set', title: 'step.secret.set' },
          {
            id: 'verify',
            title: 'step.secret.verify',
            detail: { verified: true },
          },
        ],
      })
    },

    async removeSecret(request) {
      if (!interactive) return rejectUnavailable()
      if (request.env == null && request.placeholder == null) {
        return runOperation({
          type: 'secret.remove',
          title: { code: 'op.secret.remove', params: {} },
          object: null,
          steps: [
            {
              id: 'check',
              title: 'step.secret.check',
              detail: { field: 'env' },
            },
            { id: 'remove', title: 'step.secret.remove' },
            { id: 'verify', title: 'step.secret.verify' },
          ],
          failure: {
            stepId: 'check',
            error: {
              code: 'secret.invalid_spec',
              params: { field: 'env' },
              technical: 'mock: secret removal needs env or placeholder',
              details: [],
              hints: [],
              output: '',
            },
          },
        })
      }
      const scopeMatches = (scope: string): boolean =>
        request.sandbox != null && request.sandbox !== ''
          ? scope === request.sandbox
          : scope === '' || scope === 'global'
      const index = state.custom.findIndex(
        (item) =>
          scopeMatches(item.scope) &&
          (request.env == null || item.env === request.env) &&
          (request.placeholder == null ||
            item.placeholder === request.placeholder),
      )
      const titleParams =
        request.env != null
          ? { env: request.env }
          : { placeholder: request.placeholder ?? '' }
      if (index === -1) {
        const errorParams: Record<string, string> = {}
        if (request.env != null) errorParams.env = request.env
        if (request.placeholder != null) {
          errorParams.placeholder = request.placeholder
        }
        return runOperation({
          type: 'secret.remove',
          title: { code: 'op.secret.remove', params: titleParams },
          object: request.env ?? request.placeholder ?? null,
          steps: [
            {
              id: 'check',
              title: 'step.secret.check',
              detail: { found: false },
            },
            { id: 'remove', title: 'step.secret.remove' },
            { id: 'verify', title: 'step.secret.verify' },
          ],
          failure: {
            stepId: 'check',
            error: {
              code: 'secret.not_found',
              params: errorParams,
              technical: 'mock: custom secret was not found',
              details: [],
              hints: [],
              output: '',
            },
          },
        })
      }
      state.custom.splice(index, 1)
      return runOperation({
        type: 'secret.remove',
        title: { code: 'op.secret.remove', params: titleParams },
        object: request.env ?? request.placeholder ?? null,
        steps: [
          { id: 'check', title: 'step.secret.check', detail: { found: true } },
          { id: 'remove', title: 'step.secret.remove' },
          {
            id: 'verify',
            title: 'step.secret.verify',
            detail: { removed: true },
          },
        ],
      })
    },
  }
}
