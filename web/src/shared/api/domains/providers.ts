// Домен провайдеров (FR-PRV-01/04): список провайдеров библиотеки, активный
// провайдер песочницы и смена провайдера операцией `provider.switch`. Один
// интерфейс — две реализации: HTTP поверх типизированного клиента ядра и
// режим-заглушка с демо-провайдерами в памяти.

import type { Client } from 'openapi-fetch'

import { ApiError } from '../errors'
import type {
  Operation,
  ProviderSwitchRequest,
  ProviderView,
  SandboxProvider,
} from '../contracts'
import type { paths } from '../schema'

export type {
  Operation,
  ProviderModelView,
  ProviderSwitchRequest,
  ProviderView,
  SandboxProvider,
} from '../contracts'

/** Поверхность домена: её реализуют HTTP-клиент и режим-заглушка */
export interface ProvidersApi {
  /** Список провайдеров библиотеки; без клиента sbx `keyPresent` — null */
  listProviders(): Promise<ProviderView[]>
  /** Активный провайдер песочницы, провайдер образа и кандидаты */
  sandboxProvider(sandbox: string): Promise<SandboxProvider>
  /** Сменить провайдера песочницы; null — вернуть провайдера образа */
  switchProvider(sandbox: string, name: string | null): Promise<Operation>
}

export interface ProvidersHttpDeps {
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
export function createHttpProvidersApi({
  client,
  unwrap,
}: ProvidersHttpDeps): ProvidersApi {
  return {
    listProviders() {
      return unwrap<ProviderView[]>(() =>
        client.GET('/api/v1/providers', REQUEST_INIT),
      )
    },

    sandboxProvider(sandbox) {
      return unwrap<SandboxProvider>(() =>
        client.GET('/api/v1/sandboxes/{name}/provider', {
          ...REQUEST_INIT,
          params: { path: { name: sandbox } },
        }),
      )
    },

    switchProvider(sandbox, name) {
      const body: ProviderSwitchRequest = { name }
      return unwrap<Operation>(() =>
        client.POST('/api/v1/sandboxes/{name}/provider', {
          ...REQUEST_INIT,
          params: { path: { name: sandbox } },
          body,
        }),
      )
    },
  }
}

// ---------------------------------------------------------------------------
// Режим-заглушка (VITE_API_MODE=mock): два демо-провайдера, изменения
// недоступны — как у остальных доменов в демо-режиме.
// ---------------------------------------------------------------------------

const MOCK_PROVIDERS: ProviderView[] = [
  {
    name: 'demo-cloud',
    title: 'Демо-облако',
    endpoint: 'https://api.demo-cloud.test/v1',
    local: false,
    secretEnv: 'DEMO_CLOUD_API_KEY',
    keyPresent: false,
    defaultModel: 'demo-fast',
    models: [
      {
        id: 'demo-large',
        title: 'Демо-большая',
        context: 262144,
        output: 32768,
      },
      {
        id: 'demo-fast',
        title: 'Демо-быстрая',
        context: 131072,
        output: 16384,
      },
    ],
    images: ['demo-provider-cert'],
    certificates: ['demo-ca'],
  },
  {
    name: 'demo-local',
    title: 'Демо-локальный',
    endpoint: 'http://localhost:11434/v1',
    local: true,
    secretEnv: null,
    keyPresent: false,
    defaultModel: 'demo-local-8b',
    models: [
      {
        id: 'demo-local-8b',
        title: 'Демо-локальная 8B',
        context: 32768,
        output: 8192,
      },
    ],
    images: [],
    certificates: [],
  },
]

const cloneProvider = (provider: ProviderView): ProviderView => ({
  ...provider,
  models: (provider.models ?? []).map((model) => ({ ...model })),
  images: [...(provider.images ?? [])],
  certificates: [...(provider.certificates ?? [])],
})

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
    technical: 'mock: switching providers is unavailable in demo',
    details: [],
    hints: [],
    output: '',
  })
}

export interface MockProvidersOptions {
  /** Ограниченный режим e2e: sbx не найден — маршруты песочницы отвечают 503 */
  noSbx?: boolean
}

/** Домен провайдеров без ядра: демо-список, изменения недоступны */
export function createMockProvidersApi(
  options: MockProvidersOptions = {},
): ProvidersApi {
  const noSbx = options.noSbx ?? false
  return {
    async listProviders() {
      return MOCK_PROVIDERS.map((provider) => {
        const clone = cloneProvider(provider)
        if (noSbx) clone.keyPresent = null
        return clone
      })
    },

    async sandboxProvider(sandbox) {
      if (noSbx) throw noSbxError()
      return {
        current: null,
        image: sandbox === 'demo-provider-cert' ? 'demo-cloud' : null,
        keyEnv: sandbox === 'demo-provider-cert' ? 'DEMO_CLOUD_API_KEY' : null,
        candidates: MOCK_PROVIDERS.map((provider) => provider.name),
        agentSupported: true,
        configBroken: false,
      }
    },

    async switchProvider() {
      if (noSbx) throw noSbxError()
      throw demoNoRecordError()
    },
  }
}
