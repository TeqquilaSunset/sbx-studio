// Домен песочниц (T-2.1.17, FR-DASH-03): список, карточка и порты — только
// чтение. Один интерфейс — две реализации: HTTP поверх типизированного
// клиента ядра и режим-заглушка по записям fixtures/sbx (ls, inspect, port ls).

import type { Client } from 'openapi-fetch'

import { ApiError } from '../errors'
import type { PortMapping, SandboxInfo, SandboxSummary } from '../contracts'
import type { paths } from '../schema'

export type { PortMapping, SandboxInfo, SandboxSummary } from '../contracts'

/** Поверхность домена: её реализуют HTTP-клиент и режим-заглушка */
export interface SandboxesApi {
  /** Список песочниц (`sbx ls --format json`) */
  listSandboxes(): Promise<SandboxSummary[]>
  /** Карточка песочницы (`sbx inspect`); неизвестная — 404 sandbox.not_found */
  getSandbox(name: string): Promise<SandboxInfo>
  /** Порты песочницы (`sbx port ls`) */
  listSandboxPorts(name: string): Promise<PortMapping[]>
}

export interface SandboxesHttpDeps {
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
export function createHttpSandboxesApi({
  client,
  unwrap,
}: SandboxesHttpDeps): SandboxesApi {
  return {
    listSandboxes() {
      return unwrap<SandboxSummary[]>(() => client.GET('/api/v1/sandboxes'))
    },

    getSandbox(name) {
      return unwrap<SandboxInfo>(() =>
        client.GET('/api/v1/sandboxes/{name}', {
          params: { path: { name } },
        }),
      )
    },

    listSandboxPorts(name) {
      return unwrap<PortMapping[]>(() =>
        client.GET('/api/v1/sandboxes/{name}/ports', {
          params: { path: { name } },
        }),
      )
    },
  }
}

// ---------------------------------------------------------------------------
// Режим-заглушка без ядра: данные из записей fixtures/sbx/ls.json и inspect.json
// ---------------------------------------------------------------------------

const MOCK_SANDBOXES: readonly SandboxSummary[] = [
  {
    name: 'dotnet10',
    id: '883df483-cba0-42fd-8b11-867d7eb80521',
    agent: 'shell',
    status: 'stopped',
    lastUsedAt: '2026-12-13T20:29:06.6867365Z',
    mounts: [
      'C:\\Users\\User\\Documents\\sbx-workspaces\\dotnet10:/c/Users/User/Documents/sbx-workspaces/dotnet10',
    ],
    workspaces: ['C:\\Users\\User\\Documents\\sbx-workspaces\\dotnet10'],
    createdAt: '2026-12-13T14:57:23Z',
    detached: true,
    cpus: null,
    memory: null,
    memoryMib: null,
  },
  {
    name: 'sbx-kit-builder',
    id: 'dd9ebc1c-9139-4335-b07e-8426cbdcd1d9',
    agent: 'sbx-kit-builder',
    status: 'stopped',
    lastUsedAt: '2026-12-13T20:28:36.7058422Z',
    mounts: [],
    workspaces: [],
    createdAt: '2026-12-13T06:06:10Z',
    detached: true,
    cpus: 4,
    memory: '8192m',
    memoryMib: 8192,
  },
]

const MOCK_DOTNET10_INFO: SandboxInfo = {
  id: '883df483-cba0-42fd-8b11-867d7eb80521',
  createdAt: '2026-12-13T21:57:23+07:00',
  name: 'dotnet10',
  agent: 'shell',
  kits: [
    'docker.io/sbx/shell@sha256:8a4da3740230f64897f6830595428bba6adc26b14b6cf15d7489ff58c3e000c6',
  ],
  state: 'stopped',
  createdVersion: 'v0.56.0',
  uptime: null,
  image: 'sandbox-kit-assembled:f077195d569e4632',
  imageDigest:
    'sha256:0b8efc4b0495e63e64cf536f0d1f1b20370646ffd2a99fd604f9d21d5ee66bb8',
  cpus: null,
  memory: null,
  workspace: 'C:\\Users\\User\\Documents\\sbx-workspaces\\dotnet10',
  additionalWorkspaces: [],
  network: 'dotnet10',
  networkPolicy: { scope: 'sandbox' },
  proxy: {},
  detached: true,
  mcpGateway: null,
  mcpMode: 'dynamic',
  mcpServers: [],
  runtimeMounts: [],
  sessions: 0,
  daemonVersion: 'v0.56.0',
  daemonUptime: '1h',
  hostMounts: [
    {
      containerTarget: '/c/Users/User/Documents/sbx-workspaces/dotnet10',
      hostPath: 'C:\\Users\\User\\Documents\\sbx-workspaces\\dotnet10',
      readOnly: false,
    },
  ],
  workingDir: '',
  effectiveWorkingDir: '/c/Users/User/Documents/sbx-workspaces/dotnet10',
}

const MOCK_PORTS: Readonly<Record<string, PortMapping[]>> = {
  dotnet10: [
    {
      hostIp: '127.0.0.1',
      hostPort: 4096,
      sandboxPort: 4096,
      protocol: 'tcp4',
      inactive: true,
    },
  ],
}

const cloneSummary = (item: SandboxSummary): SandboxSummary => ({
  ...item,
  mounts: [...item.mounts],
  workspaces: [...item.workspaces],
})

const cloneInfo = (info: SandboxInfo): SandboxInfo => ({
  ...info,
  kits: [...info.kits],
  additionalWorkspaces: info.additionalWorkspaces.map((mount) => ({
    ...mount,
  })),
  networkPolicy: { ...info.networkPolicy },
  proxy: { ...info.proxy },
  mcpServers: [...info.mcpServers],
  runtimeMounts: [...info.runtimeMounts],
  hostMounts: info.hostMounts.map((mount) => ({ ...mount })),
})

function mockNotFound(name: string): ApiError {
  return new ApiError(404, {
    code: 'sandbox.not_found',
    params: { name },
    technical: `mock: sandbox ${name} not found`,
    details: [],
    hints: [],
    output: '',
  })
}

function fallbackInfo(summary: SandboxSummary): SandboxInfo {
  return {
    id: summary.id,
    createdAt: summary.createdAt,
    name: summary.name,
    agent: summary.agent,
    kits: [],
    state: summary.status,
    createdVersion: '',
    uptime: null,
    image: '',
    imageDigest: '',
    cpus: summary.cpus,
    memory: summary.memory,
    workspace: summary.workspaces[0] ?? '',
    additionalWorkspaces: [],
    network: '',
    networkPolicy: {},
    proxy: {},
    detached: summary.detached,
    mcpGateway: null,
    mcpMode: null,
    mcpServers: [],
    runtimeMounts: [],
    sessions: null,
    daemonVersion: '',
    daemonUptime: null,
    hostMounts: [],
    workingDir: '',
    effectiveWorkingDir: '',
  }
}

export interface MockSandboxesOptions {
  /** Ограниченный режим e2e: sbx не найден — маршруты отвечают 503 */
  noSbx?: boolean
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

/** Домен песочниц без ядра: записи `ls.json`, `inspect.json`, `port-ls.json` */
export function createMockSandboxesApi(
  options: MockSandboxesOptions = {},
): SandboxesApi {
  const noSbx = options.noSbx ?? false
  return {
    async listSandboxes() {
      if (noSbx) throw noSbxError()
      return MOCK_SANDBOXES.map(cloneSummary)
    },

    async getSandbox(name) {
      if (noSbx) throw noSbxError()
      if (name === 'dotnet10') return cloneInfo(MOCK_DOTNET10_INFO)
      const summary = MOCK_SANDBOXES.find((item) => item.name === name)
      if (!summary) throw mockNotFound(name)
      return fallbackInfo(summary)
    },

    async listSandboxPorts(name) {
      if (noSbx) throw noSbxError()
      const summary = MOCK_SANDBOXES.find((item) => item.name === name)
      if (!summary) throw mockNotFound(name)
      return (MOCK_PORTS[name] ?? []).map((port) => ({ ...port }))
    },
  }
}
