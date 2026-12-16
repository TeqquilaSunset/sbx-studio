// Домен переменных окружения (пакет 2.7, FR-ENV-03/05): эффективные переменные
// образа и фактические переменные песочницы. Один интерфейс — две реализации:
// HTTP поверх типизированного клиента ядра и режим-заглушка с демо-данными.

import type { Client } from 'openapi-fetch'

import { ApiError } from '../errors'
import type { EnvEntry, SandboxEnv } from '../contracts'
import type { paths } from '../schema'

export type { EnvEntry, SandboxEnv } from '../contracts'

/** Поверхность домена: её реализуют HTTP-клиент и режим-заглушка */
export interface EnvironmentApi {
  /** Эффективные переменные образа: слои инструментов и образа с источником */
  imageEnv(imageId: string): Promise<EnvEntry[]>
  /** Фактические переменные работающей песочницы (FR-ENV-05) */
  sandboxEnv(name: string): Promise<SandboxEnv>
}

export interface EnvironmentHttpDeps {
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
export function createHttpEnvironmentApi({
  client,
  unwrap,
}: EnvironmentHttpDeps): EnvironmentApi {
  return {
    imageEnv(imageId) {
      return unwrap<EnvEntry[]>(() =>
        client.GET('/api/v1/images/{image_id}/env', {
          params: { path: { image_id: imageId } },
        }),
      )
    },

    sandboxEnv(name) {
      return unwrap<SandboxEnv>(() =>
        client.GET('/api/v1/sandboxes/{name}/env', {
          params: { path: { name } },
        }),
      )
    },
  }
}

// ---------------------------------------------------------------------------
// Режим-заглушка без ядра: демо-переменные образов и песочницы
// ---------------------------------------------------------------------------

const MOCK_IMAGE_ENV: Readonly<Record<string, EnvEntry[]>> = {
  opencode: [],
  dotnet10: [
    {
      name: 'DOTNET_CLI_TELEMETRY_OPTOUT',
      value: '1',
      source: 'image',
      secretLike: false,
    },
    {
      name: 'DOTNET_GENERATE_ASPNET_CERTIFICATE',
      value: 'false',
      source: 'tool:dotnet',
      secretLike: false,
    },
    {
      name: 'DOTNET_NOLOGO',
      value: '1',
      source: 'tool:dotnet',
      secretLike: false,
    },
    {
      name: 'DOTNET_SYSTEM_GLOBALIZATION_INVARIANT',
      value: '1',
      source: 'tool:dotnet',
      secretLike: false,
    },
    {
      name: 'PATH',
      value: '/usr/share/dotnet:${PATH}',
      source: 'tool:dotnet',
      secretLike: false,
    },
  ],
  legacy: [
    { name: '2BAD_NAME', value: '1', source: 'image', secretLike: false },
  ],
}

const MOCK_SANDBOX_ENV: Readonly<Record<string, EnvEntry[]>> = {
  dotnet10: [
    {
      name: 'HTTP_PROXY',
      value: 'http://proxy:3128',
      source: 'sbx',
      secretLike: false,
    },
    {
      name: 'HTTPS_PROXY',
      value: 'http://proxy:3128',
      source: 'sbx',
      secretLike: false,
    },
    {
      name: 'NO_PROXY',
      value: 'localhost,127.0.0.1',
      source: 'sbx',
      secretLike: false,
    },
    {
      name: 'BASH_ENV',
      value: '/etc/profile',
      source: 'sbx',
      secretLike: false,
    },
    {
      name: 'NODE_EXTRA_CA_CERTS',
      value: '/etc/ssl/certs/ca-certificates.crt',
      source: 'sbx',
      secretLike: false,
    },
    {
      name: 'GITHUB_TOKEN',
      value: 'ghp_placeholder_demo',
      source: 'sandbox',
      secretLike: true,
    },
    { name: 'PLAIN_VAR', value: 'value', source: 'sandbox', secretLike: false },
  ],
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

function imageNotFoundError(imageId: string): ApiError {
  return new ApiError(404, {
    code: 'render.image_not_found',
    params: { name: imageId },
    technical: `mock: image ${imageId} not found`,
    details: [],
    hints: [],
    output: '',
  })
}

function sandboxNotFoundError(name: string): ApiError {
  return new ApiError(404, {
    code: 'sandbox.not_found',
    params: { name },
    technical: `mock: sandbox ${name} not found`,
    details: [],
    hints: [],
    output: '',
  })
}

function sandboxStoppedError(name: string): ApiError {
  return new ApiError(409, {
    code: 'env.sandbox_stopped',
    params: { name },
    technical: `mock: sandbox ${name} is stopped`,
    details: [],
    hints: [],
    output: '',
  })
}

function cloneEntry(entry: EnvEntry): EnvEntry {
  return { ...entry }
}

const cloneSandboxEnv = (env: SandboxEnv): SandboxEnv => ({
  name: env.name,
  entries: env.entries.map(cloneEntry),
})

export interface MockEnvironmentOptions {
  /** Ограниченный режим e2e: sbx не найден — маршрут песочницы отвечает 503 */
  noSbx?: boolean
}

/** Домен переменных без ядра: эффективные переменные демо-образов и песочницы */
export function createMockEnvironmentApi(
  options: MockEnvironmentOptions = {},
): EnvironmentApi {
  const noSbx = options.noSbx ?? false
  return {
    async imageEnv(imageId) {
      const entries = MOCK_IMAGE_ENV[imageId]
      if (entries === undefined) throw imageNotFoundError(imageId)
      return entries.map(cloneEntry)
    },

    async sandboxEnv(name) {
      if (noSbx) throw noSbxError()
      if (name === 'sbx-kit-builder') throw sandboxStoppedError(name)
      const entries = MOCK_SANDBOX_ENV[name]
      if (entries === undefined) throw sandboxNotFoundError(name)
      return cloneSandboxEnv({ name, entries })
    },
  }
}
