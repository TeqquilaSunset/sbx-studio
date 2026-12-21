// Домен песочниц (T-2.1.17, пакет 2.5, FR-DASH-03, FR-SBX-05/07): список,
// карточка и порты — чтение; создание и действия — операции; публикация,
// отмена и проверка доступности порта — синхронные вызовы. Один интерфейс —
// две реализации: HTTP поверх типизированного клиента ядра и режим-заглушка
// по записям fixtures/sbx (ls, inspect, port ls); действия в заглушке недоступны.

import type { Client } from 'openapi-fetch'

import { ApiError } from '../errors'
import type {
  AgentLog,
  CleanupItem,
  CleanupPreview,
  Operation,
  PortCheck,
  PortMapping,
  SandboxCleanupBody,
  SandboxCreateRequest,
  SandboxDirEntry,
  SandboxDirListing,
  SandboxInfo,
  SandboxPortRequest,
  SandboxRemoveRequest,
  SandboxSummary,
  TerminalOpened,
  TerminalSession,
} from '../contracts'
import type { paths } from '../schema'

export type {
  AgentLog,
  CleanupItem,
  CleanupPreview,
  Operation,
  PortCheck,
  PortMapping,
  SandboxCleanupBody,
  SandboxCreateRequest,
  SandboxDirEntry,
  SandboxDirListing,
  SandboxInfo,
  SandboxPortRequest,
  SandboxRemoveRequest,
  SandboxSummary,
  TerminalOpened,
  TerminalSession,
} from '../contracts'

/** Поверхность домена: её реализуют HTTP-клиент и режим-заглушка */
export interface SandboxesApi {
  /** Список песочниц (`sbx ls --format json`) */
  listSandboxes(): Promise<SandboxSummary[]>
  /** Карточка песочницы (`sbx inspect`); неизвестная — 404 sandbox.not_found */
  getSandbox(name: string): Promise<SandboxInfo>
  /** Порты песочницы (`sbx port ls`) */
  listSandboxPorts(name: string): Promise<PortMapping[]>
  /** Создать песочницу операцией `sandbox.create` */
  createSandbox(request: SandboxCreateRequest): Promise<Operation>
  /** Запустить песочницу операцией `sandbox.start` */
  startSandbox(name: string): Promise<Operation>
  /** Остановить песочницу операцией `sandbox.stop` */
  stopSandbox(name: string): Promise<Operation>
  /** Перезапустить песочницу операцией `sandbox.stop` с restart */
  restartSandbox(name: string): Promise<Operation>
  /** Удалить песочницу операцией `sandbox.remove` */
  removeSandbox(name: string, body: SandboxRemoveRequest): Promise<Operation>
  /** Опубликовать порт на 127.0.0.1; ошибка CLI — тело ErrorBody */
  publishPort(name: string, request: SandboxPortRequest): Promise<PortMapping[]>
  /** Отменить публикацию порта хоста */
  unpublishPort(name: string, hostPort: number): Promise<PortMapping[]>
  /** Проверить доступность `http://127.0.0.1:<hostPort>/` */
  checkPort(name: string, hostPort: number): Promise<PortCheck>
  /** Открыть внешнее окно терминала с сеансом песочницы (FR-SBX-08); без окна — 503 terminal.failed */
  openTerminal(name: string, session: TerminalSession): Promise<TerminalOpened>
  /** Содержимое папки песочницы; остановленная — 409 sandbox.not_running */
  listDir(name: string, path: string): Promise<SandboxDirListing>
  /** Хвост журнала сервера агента OpenCode; файла нет — exists: false */
  readAgentLog(name: string, limit: number): Promise<AgentLog>
  /** Предпросмотр очистки остановленных песочниц: защищённые и удаляемые */
  cleanupPreview(): Promise<CleanupPreview>
  /** Очистить выбранные остановленные песочницы операцией `sandbox.cleanup` */
  submitCleanup(body: SandboxCleanupBody): Promise<Operation>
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
  // Маршруты этапа 3 до регенерации схемы (10.38): вызов без типов схемы ядра
  const raw = client as unknown as {
    GET(
      path: string,
      init?: Record<string, unknown>,
    ): Promise<{ data?: unknown; error?: unknown; response: Response }>
    POST(
      path: string,
      init?: Record<string, unknown>,
    ): Promise<{ data?: unknown; error?: unknown; response: Response }>
  }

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

    createSandbox(request) {
      return unwrap<Operation>(() =>
        client.POST('/api/v1/sandboxes', { body: request }),
      )
    },

    startSandbox(name) {
      return unwrap<Operation>(() =>
        client.POST('/api/v1/sandboxes/{name}/start', {
          params: { path: { name } },
        }),
      )
    },

    stopSandbox(name) {
      return unwrap<Operation>(() =>
        client.POST('/api/v1/sandboxes/{name}/stop', {
          params: { path: { name } },
        }),
      )
    },

    restartSandbox(name) {
      return unwrap<Operation>(() =>
        client.POST('/api/v1/sandboxes/{name}/restart', {
          params: { path: { name } },
        }),
      )
    },

    removeSandbox(name, body) {
      return unwrap<Operation>(() =>
        client.POST('/api/v1/sandboxes/{name}/remove', {
          params: { path: { name } },
          body,
        }),
      )
    },

    publishPort(name, request) {
      return unwrap<PortMapping[]>(() =>
        client.POST('/api/v1/sandboxes/{name}/ports', {
          params: { path: { name } },
          body: request,
        }),
      )
    },

    unpublishPort(name, hostPort) {
      return unwrap<PortMapping[]>(() =>
        client.DELETE('/api/v1/sandboxes/{name}/ports/{host_port}', {
          params: { path: { name, host_port: hostPort } },
        }),
      )
    },

    checkPort(name, hostPort) {
      return unwrap<PortCheck>(() =>
        client.GET('/api/v1/sandboxes/{name}/ports/{host_port}/check', {
          params: { path: { name, host_port: hostPort } },
        }),
      )
    },

    openTerminal(name, session) {
      return unwrap<TerminalOpened>(() =>
        client.POST('/api/v1/sandboxes/{name}/terminal', {
          params: { path: { name } },
          body: { session },
        }),
      )
    },

    listDir(name, path) {
      return unwrap<SandboxDirListing>(() =>
        client.GET('/api/v1/sandboxes/{name}/files', {
          params: { path: { name }, query: { path } },
        }),
      )
    },

    readAgentLog(name, limit) {
      return unwrap<AgentLog>(() =>
        client.GET('/api/v1/sandboxes/{name}/agent-log', {
          params: { path: { name }, query: { limit } },
        }),
      )
    },

    cleanupPreview() {
      return unwrap<CleanupPreview>(() => raw.GET('/api/v1/sandboxes/cleanup'))
    },

    submitCleanup(body) {
      return unwrap<Operation>(() =>
        raw.POST('/api/v1/sandboxes/cleanup', { body }),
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
  /**
   * Редактируемая заглушка e2e: действия и порты меняют состояние в памяти,
   * а операции записываются в хранилище заглушки для панели и ожидания.
   */
  interactive?: boolean
  /** Хранилище операций заглушки: получает каждую завершённую операцию */
  recordOperation?: (operation: Operation) => void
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

function mockNotRunningError(name: string): ApiError {
  return new ApiError(409, {
    code: 'sandbox.not_running',
    params: { name },
    technical: 'mock: sandbox is not running',
    details: [],
    hints: ['sandbox.hint.start_first'],
    output: '',
  })
}

function mockNotFoundError(path: string): ApiError {
  return new ApiError(409, {
    code: 'sandbox.files.not_found',
    params: { path },
    technical: 'mock: path not found',
    details: [],
    hints: [],
    output: '',
  })
}

const MOCK_STAMP = 1797477065
const MOCK_AGENT_LOG_PATH = '/home/agent/.local/share/opencode/log/opencode.log'
const MOCK_AGENT_LOG: readonly string[] = [
  '2026-12-17 10:12:01 INFO service listening on http://0.0.0.0:4096',
  '2026-12-17 10:12:02 INFO provider configuration loaded',
  '2026-12-17 10:12:04 INFO server ready',
]
const MOCK_LISTINGS: Readonly<Record<string, readonly SandboxDirEntry[]>> = {
  '/': [
    { name: 'bin', kind: 'link', target: 'usr/bin' },
    { name: 'etc', kind: 'dir', modifiedAt: MOCK_STAMP },
    { name: 'home', kind: 'dir', modifiedAt: MOCK_STAMP - 100 },
    { name: 'tmp', kind: 'dir', modifiedAt: MOCK_STAMP },
    { name: 'usr', kind: 'dir', modifiedAt: MOCK_STAMP - 200 },
  ],
  '/home/agent': [
    { name: '.config', kind: 'dir', modifiedAt: MOCK_STAMP - 50 },
    { name: 'workspace', kind: 'dir', modifiedAt: MOCK_STAMP - 60 },
    { name: 'AGENTS.md', kind: 'file', size: 17567, modifiedAt: MOCK_STAMP },
    { name: 'заметки.txt', kind: 'file', size: 6, modifiedAt: MOCK_STAMP + 1 },
  ],
  '/home/agent/workspace': [
    { name: 'src', kind: 'dir', modifiedAt: MOCK_STAMP - 10 },
    { name: 'README.md', kind: 'file', size: 1204, modifiedAt: MOCK_STAMP - 5 },
  ],
}

function demoNoRecordError(): ApiError {
  return new ApiError(409, {
    code: 'sbx.demo_no_record',
    params: {},
    technical: 'mock: changing sandboxes is unavailable in demo',
    details: [],
    hints: [],
    output: '',
  })
}

let mockSandboxOperationSeq = 0

function makeSandboxOperation(
  type: string,
  titleCode: string,
  name: string,
  steps: Operation['steps'] = [],
  error: Operation['error'] = null,
): Operation {
  mockSandboxOperationSeq += 1
  const now = new Date().toISOString()
  const failed = error !== null
  return {
    id: `op-sandbox-mock-${mockSandboxOperationSeq}`,
    type,
    status: failed ? 'failed' : 'succeeded',
    title: { code: titleCode, params: { name } },
    object: name,
    queueClass: type === 'sandbox.create' ? null : `sandbox:${name}`,
    createdAt: now,
    startedAt: now,
    finishedAt: now,
    steps: steps.map((step) => ({
      ...step,
      startedAt: now,
      finishedAt: now,
    })),
    progress: null,
    cancellable: false,
    logSize: 0,
    logLines: 0,
    error,
  }
}

function failedStep(
  id: string,
  code: string,
  detail: Record<string, string | number | boolean> = {},
): Operation['steps'] {
  return [
    {
      id,
      title: { code, params: {} },
      status: 'failed',
      detail,
    },
  ]
}

function successSteps(ids: string[]): Operation['steps'] {
  const titles: Record<string, string> = {
    check: 'step.sandbox.check',
    create: 'step.sandbox.create',
    verify: 'step.sandbox.verify',
    start: 'step.sandbox.start',
    stop: 'step.sandbox.stop',
    remove: 'step.sandbox.remove',
  }
  return ids.map((id) => ({
    id,
    title: { code: titles[id] ?? 'step.sandbox.check', params: {} },
    status: 'succeeded',
  }))
}

function notFoundBody(name: string): Operation['error'] {
  return {
    code: 'sandbox.not_found',
    params: { name },
    technical: `mock: sandbox ${name} not found`,
    details: [],
    hints: [],
    output: '',
  }
}

/** Домен песочниц без ядра: записи `ls.json`, `inspect.json`, `port-ls.json` */
export function createMockSandboxesApi(
  options: MockSandboxesOptions = {},
): SandboxesApi & {
  /** Запуск профиля создал песочницу: добавить/поднять её в списке (e2e) */
  registerLaunched(name: string, agent: string): void
} {
  const noSbx = options.noSbx ?? false
  const interactive = options.interactive === true && !noSbx
  const rejectUnavailable = (): Promise<never> =>
    Promise.reject(noSbx ? noSbxError() : demoNoRecordError())

  // Редактируемая заглушка e2e: состояние живёт в памяти экземпляра
  const summaries: SandboxSummary[] = MOCK_SANDBOXES.map(cloneSummary)
  const infos = new Map<string, SandboxInfo>()
  for (const summary of summaries) {
    infos.set(
      summary.name,
      summary.name === 'dotnet10'
        ? cloneInfo(MOCK_DOTNET10_INFO)
        : fallbackInfo(summary),
    )
  }
  const ports: Record<string, PortMapping[]> = {}
  for (const [name, list] of Object.entries(MOCK_PORTS)) {
    ports[name] = list.map((port) => ({ ...port }))
  }
  const mockNotRunning = (name: string): boolean =>
    infos.get(name)?.state !== 'running'
  const mockListing = (name: string, path: string): SandboxDirListing => {
    const entries = MOCK_LISTINGS[path]
    if (entries === undefined) throw mockNotFoundError(path)
    const parent =
      path === '/' ? null : path.slice(0, path.lastIndexOf('/')) || '/'
    return {
      sandbox: name,
      path,
      parent,
      entries: entries.map((entry) => ({ ...entry })),
    }
  }

  const record = (operation: Operation): Operation => {
    options.recordOperation?.(operation)
    return operation
  }

  const isSystemName = (name: string, agent: string): boolean =>
    name === 'sbx-kit-builder' || agent === 'sbx-kit-builder'

  const cleanupItems = (): CleanupItem[] =>
    summaries
      .filter((item) => item.status === 'stopped')
      .map((item) => {
        const system = isSystemName(item.name, item.agent)
        return {
          name: item.name,
          agent: item.agent,
          status: item.status,
          image: infos.get(item.name)?.image ?? '',
          system,
          removable: !system,
          reason: null,
        }
      })

  const makeCleanupOperation = (
    removed: number,
    failed: number,
    total: number,
  ): Operation => {
    mockSandboxOperationSeq += 1
    const at = new Date().toISOString()
    const isFailed = failed > 0
    const error: Operation['error'] = isFailed
      ? {
          code: 'sandbox.cleanup_failed',
          params: { failed, total },
          technical: `mock: ${failed} of ${total} sandboxes were not removed`,
          details: [],
          hints: [],
          output: '',
        }
      : null
    return {
      id: `op-sandbox-mock-cleanup-${mockSandboxOperationSeq}`,
      type: 'sandbox.cleanup',
      status: isFailed ? 'failed' : 'succeeded',
      title: { code: 'op.sandbox.cleanup', params: {} },
      object: null,
      queueClass: 'sandbox',
      createdAt: at,
      startedAt: at,
      finishedAt: at,
      steps: [
        {
          id: 'cleanup',
          title: { code: 'step.cleanup', params: {} },
          status: isFailed ? 'failed' : 'succeeded',
          detail: { removed, failed },
          startedAt: at,
          finishedAt: at,
        },
      ],
      progress: null,
      cancellable: false,
      logSize: 0,
      logLines: 0,
      error,
    }
  }

  return {
    async listSandboxes() {
      if (noSbx) throw noSbxError()
      return summaries.map(cloneSummary)
    },

    // Запуск профиля в заглушке создаёт настоящую песочницу — отражаем это
    // в списке: без этого диалоги, читающие список песочниц (проверка
    // ключа, подключение MCP), не видят песочницу запущенного профиля
    registerLaunched(name, agent) {
      if (!interactive) return
      const now = new Date().toISOString()
      const summary = summaries.find((item) => item.name === name)
      if (summary) {
        summary.status = 'running'
        summary.lastUsedAt = now
      } else {
        summaries.push({
          name,
          id: `mock-${name}`,
          agent,
          status: 'running',
          lastUsedAt: now,
          mounts: [],
          workspaces: [],
          createdAt: now,
          detached: false,
          cpus: null,
          memory: null,
          memoryMib: null,
        })
      }
      const info = infos.get(name)
      if (info) {
        info.state = 'running'
        info.uptime = '0s'
        return
      }
      const launched = summaries.find((item) => item.name === name)
      if (launched) {
        infos.set(name, {
          ...fallbackInfo(launched),
          state: 'running',
          uptime: '0s',
          image: 'sandbox-kit:mock',
          imageDigest: '',
          daemonVersion: 'v0.56.0',
          daemonUptime: '1h',
          createdVersion: 'v0.56.0',
        })
      }
    },

    async getSandbox(name) {
      if (noSbx) throw noSbxError()
      const info = infos.get(name)
      if (!info) throw mockNotFound(name)
      return cloneInfo(info)
    },

    async listSandboxPorts(name) {
      if (noSbx) throw noSbxError()
      if (!infos.has(name)) throw mockNotFound(name)
      return (ports[name] ?? []).map((port) => ({ ...port }))
    },

    async createSandbox(request) {
      if (!interactive) return rejectUnavailable()
      if (infos.has(request.name)) {
        const error = {
          code: 'sandbox.already_exists',
          params: { name: request.name },
          technical: `mock: sandbox ${request.name} already exists`,
          details: [],
          hints: [],
          output: '',
        }
        return record(
          makeSandboxOperation(
            'sandbox.create',
            'op.sandbox.create',
            request.name,
            failedStep('check', 'step.sandbox.check', { name: request.name }),
            error,
          ),
        )
      }
      const now = new Date().toISOString()
      const workspaces = [...(request.workspaces ?? [])]
      const summary: SandboxSummary = {
        name: request.name,
        id: `mock-${request.name}`,
        agent: request.agent ?? 'shell',
        status: 'running',
        lastUsedAt: now,
        mounts: workspaces.map((workspace) => workspace),
        workspaces,
        createdAt: now,
        detached: false,
        cpus: request.cpus ?? null,
        memory: request.memory ?? null,
        memoryMib: null,
      }
      const info: SandboxInfo = {
        ...fallbackInfo(summary),
        state: 'running',
        uptime: '0s',
        image: request.template ?? 'sandbox-kit:mock',
        imageDigest: '',
        daemonVersion: 'v0.56.0',
        daemonUptime: '1h',
        createdVersion: 'v0.56.0',
        hostMounts: workspaces.map((workspace, index) => ({
          containerTarget: `/workspace/${index}`,
          hostPath: workspace,
          readOnly: false,
        })),
      }
      summaries.push(summary)
      infos.set(summary.name, info)
      ports[summary.name] = []
      return record(
        makeSandboxOperation(
          'sandbox.create',
          'op.sandbox.create',
          request.name,
          successSteps(['check', 'create', 'verify']),
        ),
      )
    },

    async startSandbox(name) {
      if (!interactive) return rejectUnavailable()
      const info = infos.get(name)
      if (!info) {
        return record(
          makeSandboxOperation(
            'sandbox.start',
            'op.sandbox.start',
            name,
            failedStep('check', 'step.sandbox.check', { found: false }),
            notFoundBody(name),
          ),
        )
      }
      info.state = 'running'
      info.uptime = '0s'
      const summary = summaries.find((item) => item.name === name)
      if (summary) {
        summary.status = 'running'
        summary.lastUsedAt = new Date().toISOString()
      }
      return record(
        makeSandboxOperation(
          'sandbox.start',
          'op.sandbox.start',
          name,
          successSteps(['check', 'start', 'verify']),
        ),
      )
    },

    async stopSandbox(name) {
      if (!interactive) return rejectUnavailable()
      const info = infos.get(name)
      if (!info) {
        return record(
          makeSandboxOperation(
            'sandbox.stop',
            'op.sandbox.stop',
            name,
            failedStep('check', 'step.sandbox.check', { found: false }),
            notFoundBody(name),
          ),
        )
      }
      info.state = 'stopped'
      info.uptime = null
      const summary = summaries.find((item) => item.name === name)
      if (summary) summary.status = 'stopped'
      return record(
        makeSandboxOperation(
          'sandbox.stop',
          'op.sandbox.stop',
          name,
          successSteps(['check', 'stop', 'verify']),
        ),
      )
    },

    async restartSandbox(name) {
      if (!interactive) return rejectUnavailable()
      const info = infos.get(name)
      if (!info) {
        return record(
          makeSandboxOperation(
            'sandbox.stop',
            'op.sandbox.restart',
            name,
            failedStep('check', 'step.sandbox.check', { found: false }),
            notFoundBody(name),
          ),
        )
      }
      info.state = 'running'
      info.uptime = '0s'
      const summary = summaries.find((item) => item.name === name)
      if (summary) {
        summary.status = 'running'
        summary.lastUsedAt = new Date().toISOString()
      }
      return record(
        makeSandboxOperation(
          'sandbox.stop',
          'op.sandbox.restart',
          name,
          successSteps(['check', 'stop', 'start', 'verify-start']),
        ),
      )
    },

    async removeSandbox(name, body) {
      if (!interactive) return rejectUnavailable()
      const info = infos.get(name)
      if (!info) {
        return record(
          makeSandboxOperation(
            'sandbox.remove',
            'op.sandbox.remove',
            name,
            failedStep('check', 'step.sandbox.check', { found: false }),
            notFoundBody(name),
          ),
        )
      }
      if (body.confirmName != null && body.confirmName !== name) {
        const error = {
          code: 'sandbox.name_mismatch',
          params: { name },
          technical: `confirmName does not match sandbox ${name}`,
          details: [],
          hints: [],
          output: '',
        }
        return record(
          makeSandboxOperation(
            'sandbox.remove',
            'op.sandbox.remove',
            name,
            failedStep('check', 'step.sandbox.check', { name }),
            error,
          ),
        )
      }
      const index = summaries.findIndex((item) => item.name === name)
      if (index >= 0) summaries.splice(index, 1)
      infos.delete(name)
      delete ports[name]
      return record(
        makeSandboxOperation(
          'sandbox.remove',
          'op.sandbox.remove',
          name,
          successSteps(['check', 'remove', 'verify']),
        ),
      )
    },

    async publishPort(name, request) {
      if (!interactive) return rejectUnavailable()
      if (!infos.has(name)) throw mockNotFound(name)
      const hostPort = request.hostPort ?? request.sandboxPort
      const list = ports[name] ?? []
      const next: PortMapping = {
        hostIp: '127.0.0.1',
        hostPort,
        sandboxPort: request.sandboxPort,
        protocol: request.protocol ?? 'tcp4',
        inactive: false,
      }
      ports[name] = [...list.filter((port) => port.hostPort !== hostPort), next]
      return ports[name].map((port) => ({ ...port }))
    },

    async unpublishPort(name, hostPort) {
      if (!interactive) return rejectUnavailable()
      if (!infos.has(name)) throw mockNotFound(name)
      ports[name] = (ports[name] ?? []).filter(
        (port) => port.hostPort !== hostPort,
      )
      return ports[name].map((port) => ({ ...port }))
    },

    async checkPort(name, hostPort) {
      if (!interactive) return rejectUnavailable()
      if (!infos.has(name)) throw mockNotFound(name)
      const published = (ports[name] ?? []).some(
        (port) => port.hostPort === hostPort,
      )
      return published
        ? { reachable: true, statusCode: 200, error: null }
        : { reachable: false, statusCode: null, error: 'ConnectError' }
    },

    async openTerminal(name, session) {
      if (!interactive) return rejectUnavailable()
      if (!infos.has(name)) throw mockNotFound(name)
      const command =
        session === 'agent'
          ? `sbx run --name ${name}`
          : session === 'shell'
            ? `sbx exec -it ${name} bash`
            : `sbx exec -it ${name} -- opencode`
      return { sandbox: name, session, kind: 'windows_terminal', command }
    },

    async listDir(name, path) {
      if (!infos.has(name)) throw mockNotFound(name)
      if (mockNotRunning(name)) throw mockNotRunningError(name)
      return mockListing(name, path)
    },

    async readAgentLog(name, limit) {
      if (!infos.has(name)) throw mockNotFound(name)
      if (mockNotRunning(name)) throw mockNotRunningError(name)
      return {
        sandbox: name,
        path: MOCK_AGENT_LOG_PATH,
        exists: true,
        lines: MOCK_AGENT_LOG.slice(0, limit),
      }
    },

    async cleanupPreview() {
      if (noSbx) throw noSbxError()
      return { items: cleanupItems() }
    },

    async submitCleanup(body) {
      if (noSbx) throw noSbxError()
      if (!interactive) return rejectUnavailable()
      const names = body.names ?? []
      let removed = 0
      let failed = 0
      for (const name of names) {
        const index = summaries.findIndex((item) => item.name === name)
        const summary = index >= 0 ? summaries[index] : undefined
        if (
          !summary ||
          summary.status !== 'stopped' ||
          isSystemName(summary.name, summary.agent)
        ) {
          failed += 1
          continue
        }
        summaries.splice(index, 1)
        infos.delete(name)
        delete ports[name]
        removed += 1
      }
      return record(makeCleanupOperation(removed, failed, names.length))
    },
  }
}
