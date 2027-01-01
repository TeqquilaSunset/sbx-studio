// Режим-заглушка без ядра (VITE_API_MODE=mock): полная реализация SbxApi
// в памяти. Три операции — успешная, с ошибкой и бесконечная «долгая»
// с потоком строк (отменяемая, после отмены cancelling → interrupted);
// статус с demo: true; вход считается выполненным.
//
// Документы библиотеки (группы, образы, рендер) живут в мире-заглушке
// (world.ts). Мир тянет зависимость `yaml`, поэтому подключается ленивым
// import() — только в режиме-заглушке; в производственной сборке ветка
// вырезается и `yaml` в чанки не попадает.

import { createMockDiagnosticsApi } from './diagnostics'
import { createMockMaintenanceApi } from './maintenance'
// --- пакет 3.6: место, скорость, журнал, архив ---
import { createMockDiskApi } from './disk'
import { createMockAlertsApi } from '../domains/alerts'
import { createMockCertificatesApi } from '../domains/certificates'
import { createMockNetworkRulesApi } from '../domains/network-rules'
import { createMockNetworkInspectApi } from '../domains/network-inspect'
import { createMockNetworkPolicyApi } from '../domains/network-policy'
// --- пакет 3.2: входящие разрешения ---
import { createMockNetworkApprovalsApi } from '../domains/network-approvals'
import { createMockSandboxesApi } from '../domains/sandboxes'
import { ApiError } from '../client'
import { createMockLoginApi } from '../domains/login'
import { createMockBuildsApi } from '../domains/builds'
import { createMockDistributionApi } from '../domains/distribution'
import { createMockEnvironmentApi } from '../domains/environment'
import { createMockPipelineApi } from '../domains/pipeline'
import { createMockProfilesApi } from '../domains/profiles'
import { createMockProvidersApi } from '../domains/providers'
import { createMockSecretsApi } from '../domains/secrets'
import { createMockSystemApi } from '../domains/system'
import { createMockSkillsApi } from '../domains/skills'
// --- пакет 3.7: MCP-серверы ---
import { createMockMcpApi } from '../domains/mcp'
// --- пакет 3.3: встроенный терминал ---
import { createMockPtyApi } from '../domains/pty'
// --- пакет 3.6: настройки sbx ---
import { createMockSbxSettingsApi } from './sbx-settings'
import { createMockStoresApi } from '../domains/stores'
import { createMockVolumesApi } from '../domains/volumes'
import type {
  EventConnectionState,
  EventsConnection,
  EventsHandlers,
  SbxApi,
} from '../client'
import { createCatalogMock } from '../domains/catalog'
import {
  createMockOnboardingApi,
  defaultMockOnboardingState,
  type OnboardingStepId,
} from '../domains/onboarding'
import type {
  BrowseResult,
  DocumentEnvelope,
  ImageDeleteOptions,
  ImageDuplicateBody,
  ImageReferences,
  ImageRenameBody,
  ImageState,
  LibraryCreateRequest,
  LibraryOut,
  OnboardingState,
  Operation,
  OperationList,
  SbxEvent,
  Settings,
  SettingsPatch,
  SourceFile,
  SourcePutRequest,
  SystemStatus,
  ValidateOut,
} from '../contracts'
import type { FileNode, LibraryRef, LogLine, OperationStep } from '../contracts'
import { MOCK_CATALOG } from './catalog'
import type {
  MockOperationRunner,
  MockOperationSpec,
  MockOperationStepSpec,
} from './mock-operation'

/** Тип модуля мира: грузится ленивым import() (только режим-заглушка) */
type WorldModule = typeof import('./world')

const CANCEL_GRACE_MS = 2_000
const STREAM_INTERVAL_MS = 300

/*
   Мир тяжёлый (yaml): подключается один раз и только по требованию.
   Ветку import() охраняет проверка режима — при сборке без
   VITE_API_MODE=mock она ложная, и мир в сборку не попадает.
*/
let worldPromise: Promise<WorldModule> | null = null

function world(): Promise<WorldModule> {
  if (import.meta.env.VITE_API_MODE === 'mock') {
    worldPromise ??= import('./world')
    return worldPromise
  }
  return Promise.reject(new Error('mock: world is available only in mock mode'))
}

/** Пути, в которых у заглушки «лежит» манифест библиотеки */
const manifestPaths = new Set<string>(['C:/sbx-demo/library'])

interface MockEntry {
  op: Operation
  lines: LogLine[]
  streaming: boolean
}

const iso = (date: Date) => date.toISOString()
const minutesAgo = (minutes: number) =>
  iso(new Date(Date.now() - minutes * 60_000))

function makeLine(
  line: number,
  ts: string,
  text: string,
  level: LogLine['level'] = 'info',
  stream: LogLine['stream'] = 'stdout',
): LogLine {
  return { line, ts, stream, level, text }
}

/** Настройки режима-заглушки: значения по умолчанию, как в ядре (5.4) */
function seedSettings(): Settings {
  return {
    version: 1,
    language: 'auto',
    theme: 'system',
    accent: 'blue',
    libraries: [
      {
        id: 'lib-1a2b3c4d',
        name: 'Демо-библиотека',
        path: 'C:/sbx-demo/library',
      },
    ],
    currentLibrary: 'lib-1a2b3c4d',
    workspacesRoot: null,
    serverPort: 0,
    shell: { autostart: false, closeToTray: true },
    logging: { level: 'info', retentionDays: 14, maxOperations: 200 },
    hiddenHosts: [],
    // Внутренние адреса в обход прокси для запросов приложения (T-3.14.17)
    proxyBypass: [],
    advancedMode: false,
    // Упрощённый режим интерфейса (T-3.11.4): как в ядре, по умолчанию выключен
    simpleInterface: false,
    // Место пароля сервера агента (T-3.11.14): как в ядре, по умолчанию хранилище ОС
    serverPasswordStore: 'keyring',
    demo: false,
    // Запускать демон sbx при старте приложения (T-3.6.1): как в ядре, по умолчанию включено
    daemonAutoStart: true,
    // Системные уведомления о запросах доступа (T-3.2.1): как в ядре, по умолчанию выключено
    approvalSystemNotifications: false,
    onboarding: defaultMockOnboardingState(),
  }
}

const cloneSettings = (settings: Settings): Settings => ({
  ...settings,
  libraries: (settings.libraries ?? []).map((library) => ({ ...library })),
  logging: { ...settings.logging },
  shell: { ...settings.shell },
  onboarding: { ...settings.onboarding },
})

/*
   Настройки живут на уровне модуля: клиент создаётся один раз на процесс.
   Тесты сбрасывают их между сценариями через resetMockSettings.
*/
let settingsStore = seedSettings()

/** Тестам: вернуть настройки заглушки (и мир библиотеки) к значениям по умолчанию */
export function resetMockSettings(): void {
  settingsStore = seedSettings()
  manifestPaths.clear()
  manifestPaths.add('C:/sbx-demo/library')
}

/** lib-xxxxxxxx по образцу ядра (store/settings.py) */
function newLibraryId(): string {
  const bytes = new Uint8Array(4)
  crypto.getRandomValues(bytes)
  return (
    'lib-' + [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('')
  )
}

const basename = (path: string): string => {
  const parts = path.split(/[\\/]/).filter((part) => part !== '')
  return parts.at(-1) ?? path
}

/** Текущая библиотека — одна из списка (правило store._normalize ядра) */
function normalizeCurrent(settings: Settings): Settings {
  const ids = (settings.libraries ?? []).map((library) => library.id)
  if (!settings.currentLibrary || !ids.includes(settings.currentLibrary)) {
    settings.currentLibrary = ids[0] ?? null
  }
  return settings
}

const libraryOut = (ref: LibraryRef): LibraryOut => ({
  id: ref.id,
  name: ref.name,
  path: ref.path,
  isCurrent: ref.id === settingsStore.currentLibrary,
})

function buildFiniteLog(startedAt: string): LogLine[] {
  const base = new Date(startedAt).getTime()
  const entries: Array<[string]> = [
    [
      'image nginx-base:1.0 v1.0.0: agent=opencode, tools=[], groups=[], certificates=[]',
    ],
    ['resolving versions: catalog pinned, 0 releases fetched'],
    ['rendered 4 files, 0 assets'],
    ['asset: nothing to place (0 assets)'],
    ['kit written: 4 written, 0 unchanged, 0 removed'],
    ['re-render check: files match manifest hashes'],
  ]
  return entries.map(([text], index) =>
    makeLine(index + 1, iso(new Date(base + index * 4_000)), text),
  )
}

function buildFailedLog(startedAt: string): LogLine[] {
  const base = new Date(startedAt).getTime()
  const entries: Array<[string, LogLine['level']]> = [
    ['validating image alpine-tools:0.3', 'info'],
    [
      'image alpine-tools:0.3 v0.9.9: agent=shell, tools=[python, python]',
      'info',
    ],
    ['resolving versions: catalog pinned, 0 releases fetched', 'info'],
    ['rendered 4 files, 1 asset', 'info'],
    [
      'asset assets/certs/ca.crt: size=1204, digest=sha256:1f2a9c0b..., cached',
      'info',
    ],
    [
      'kit issue: render.kit.dockerfile_unknown_copy_source ({source: helper.sh})',
      'error',
    ],
    ['own kit check found 1 issue(s)', 'error'],
  ]
  return entries.map(([text, level], index) =>
    makeLine(
      index + 1,
      iso(new Date(base + index * 2_000)),
      text,
      level,
      level === 'info' ? 'stdout' : 'stderr',
    ),
  )
}

const at = (startIso: string, ms: number) =>
  iso(new Date(new Date(startIso).getTime() + ms))

// Заголовки шагов вне рендера: у проверки библиотеки и её отчёта свои коды
const STEP_TITLES: Readonly<Record<string, string>> = {
  kit: 'step.kit',
  check: 'step.check',
  report: 'step.report',
}

const renderStep = (
  id: string,
  status: OperationStep['status'],
  startIso: string,
  offsetMs: number,
  finishedMs: number | null,
): OperationStep => ({
  id,
  title: { code: STEP_TITLES[id] ?? `step.render.${id}` },
  status,
  detail: {},
  startedAt: startIso === '' ? null : at(startIso, offsetMs),
  finishedAt:
    finishedMs === null || startIso === '' ? null : at(startIso, finishedMs),
})

function seedEntries(now: number): Map<string, MockEntry> {
  const store = new Map<string, MockEntry>()

  const okStarted = new Date(now - 120 * 60_000).toISOString()
  const ok: Operation = {
    id: 'img-nginx-build',
    type: 'image.render',
    status: 'succeeded',
    title: { code: 'op.image.render', params: { name: 'nginx-base:1.0' } },
    object: 'nginx-base:1.0',
    params: { name: 'nginx-base:1.0' },
    queueClass: 'build',
    createdAt: minutesAgo(125),
    startedAt: okStarted,
    finishedAt: at(okStarted, 58_000),
    steps: [
      renderStep('load', 'succeeded', okStarted, 0, 16_000),
      renderStep('resolve', 'succeeded', okStarted, 16_000, 41_000),
      renderStep('render', 'succeeded', okStarted, 41_000, 47_000),
      renderStep('assets', 'succeeded', okStarted, 47_000, 52_000),
      renderStep('write', 'succeeded', okStarted, 52_000, 58_000),
      renderStep('verify', 'succeeded', okStarted, 58_000, 58_000),
    ],
    progress: null,
    cancellable: false,
    logSize: 0,
    logLines: 0,
    error: null,
  }
  const okLines = buildFiniteLog(okStarted)
  ok.logLines = okLines.length
  store.set(ok.id, { op: ok, lines: okLines, streaming: false })

  const failStarted = new Date(now - 65 * 60_000).toISOString()
  const failed: Operation = {
    id: 'img-alpine-validate',
    type: 'image.validate',
    status: 'failed',
    title: { code: 'op.image.validate', params: { name: 'alpine-tools:0.3' } },
    object: 'alpine-tools:0.3',
    params: { name: 'alpine-tools:0.3' },
    queueClass: 'build',
    createdAt: minutesAgo(66),
    startedAt: failStarted,
    finishedAt: at(failStarted, 20_000),
    steps: [
      renderStep('load', 'succeeded', failStarted, 0, 6_000),
      renderStep('resolve', 'succeeded', failStarted, 6_000, 10_000),
      renderStep('render', 'succeeded', failStarted, 10_000, 14_000),
      renderStep('assets', 'succeeded', failStarted, 14_000, 16_000),
      renderStep('kit', 'failed', failStarted, 16_000, 20_000),
    ],
    progress: null,
    cancellable: false,
    logSize: 0,
    logLines: 0,
    error: {
      code: 'render.kit_invalid',
      params: { name: 'alpine-tools:0.3' },
      technical: 'own kit check found 1 issue(s)',
      details: [
        {
          file: 'Dockerfile',
          code: 'render.kit.dockerfile_unknown_copy_source',
          params: { source: 'helper.sh' },
        },
      ],
      hints: [],
      output: '',
    },
  }
  const failedLines = buildFailedLog(failStarted)
  failed.logLines = failedLines.length
  store.set(failed.id, { op: failed, lines: failedLines, streaming: false })

  const longStarted = new Date(now - 4 * 60_000).toISOString()
  const running: Operation = {
    id: 'lib-demo-check',
    type: 'library.check',
    status: 'running',
    title: { code: 'op.library.check' },
    object: null,
    params: {},
    queueClass: 'library',
    createdAt: minutesAgo(4),
    startedAt: longStarted,
    finishedAt: null,
    steps: [
      renderStep('check', 'running', longStarted, 0, null),
      renderStep('report', 'pending', '', 0, null),
    ],
    progress: null,
    cancellable: true,
    logSize: 0,
    logLines: 0,
    error: null,
  }
  store.set(running.id, { op: running, lines: [], streaming: true })

  return store
}

/** Соединение событий в памяти: подписчики, буфер и передача сообщений */
export class MockEventsConnection implements EventsConnection {
  private handlers: EventsHandlers = {
    onEvent: () => {},
    onReset: () => {},
    onStateChange: () => {},
  }
  private seq = 100
  private closed = false
  /** Приложение установило обработчики и принимает события */
  private handlersReady = false

  setHandlers(handlers: EventsHandlers) {
    this.handlers = handlers
    this.handlersReady = true
  }

  /** Тестовому хуку: событие до получателя, если приложение уже подключено */
  get acceptsEvents(): boolean {
    return this.handlersReady && !this.closed
  }

  /** Доставляет событие подписчикам */
  emit(kind: SbxEvent['kind'], op: string | undefined, data: unknown) {
    if (this.closed) return
    const event: SbxEvent = {
      seq: this.seq + 1,
      ts: new Date().toISOString(),
      kind,
      ...(op === undefined ? {} : { op }),
      data,
    }
    this.seq = event.seq
    this.handlers.onEvent(event)
  }

  /** Тестам: сообщение управления reset, как от сервера при старом `since` */
  emitReset(from: number) {
    if (this.closed) return
    this.seq = from
    this.handlers.onReset(from)
  }

  connect() {
    if (this.closed) return
    // Подключение асинхронное, как у настоящего WebSocket
    queueMicrotask(() => {
      this.handlers.onStateChange('open' satisfies EventConnectionState)
    })
  }

  setTopics() {
    // Заглушка доставляет все темы
  }

  ping() {}

  close() {
    this.closed = true
    this.handlers.onStateChange('closed')
  }

  getLastSeq() {
    return this.seq
  }
}

const cloneOp = (op: Operation): Operation => ({
  ...op,
  params: op.params == null ? op.params : structuredClone(op.params),
  steps: (op.steps ?? []).map((step) => ({ ...step })),
  progress: op.progress ? { ...op.progress } : null,
})

const terminal = (op: Operation) =>
  op.status === 'succeeded' ||
  op.status === 'failed' ||
  op.status === 'interrupted'

export interface MockOptions {
  /** Дополнительные операции (например, журнал на 100 000 строк для теста) */
  extraOperations?: Operation[]
  /** Строки журнала для дополнительных операций */
  extraLogs?: Record<string, LogLine[]>
  /** Тестам: доступ к соединению событий для отправки сообщений */
  onConnection?: (connection: MockEventsConnection) => void
}

/*
   Тестовый хук e2e (только режим-заглушка): внешний «редактор» меняет мир
   заглушки и сообщает о изменении тем же событием library.changed, каким
   его сообщает настоящее ядро (FR-LIB-06, 10.7.5).
*/
interface MockTestHook {
  editExternal(
    kind: 'group' | 'image',
    id: string,
    change: (document: Record<string, unknown>) => void,
  ): Promise<void>
  /** Сценарий e2e «approvals» (T-3.2.1): добавить демо-запрос событием */
  pushApproval?(approvalId: string): Promise<void>
}

declare global {
  interface Window {
    sbxMock?: MockTestHook
    /** Тестовый хук e2e: сценарий заглушки, читается до загрузки приложения */
    sbxMockEnvironment?:
      | 'no_sbx'
      | 'daemon_down'
      | 'editable'
      // --- пакет 3.6: место, скорость, журнал, архив ---
      | 'disk'
      | 'disk_changed'
      // --- пакет 3.2: входящие разрешения ---
      | 'approvals'
  }
}

const sleepMs = (ms: number) =>
  new Promise((resolve) => setTimeout(resolve, ms))

export function createMockApi(options: MockOptions = {}): SbxApi {
  const store = seedEntries(Date.now())
  for (const op of options.extraOperations ?? []) {
    const lines = options.extraLogs?.[op.id] ?? []
    store.set(op.id, { op: cloneOp(op), lines, streaming: false })
  }

  // Тестовый хук e2e (только режим-заглушка): ограниченный режим без sbx.
  // Статус в нём не демо — иначе интерфейс считал бы окружение исправным.
  const noSbx =
    import.meta.env.VITE_API_MODE === 'mock' &&
    typeof window !== 'undefined' &&
    window.sbxMockEnvironment === 'no_sbx'

  // Редактируемая заглушка e2e: демо выключено, действия с песочницами
  // меняют состояние в памяти (сценарий мастера и удаления).
  const editable =
    import.meta.env.VITE_API_MODE === 'mock' &&
    typeof window !== 'undefined' &&
    window.sbxMockEnvironment === 'editable'

  // Сценарий e2e «демон остановлен» (T-3.6.1): sbx найден, демон не отвечает;
  // действие над демоном возвращает окружение в рабочее состояние.
  const daemonDownScenario =
    import.meta.env.VITE_API_MODE === 'mock' &&
    typeof window !== 'undefined' &&
    window.sbxMockEnvironment === 'daemon_down'

  // --- пакет 3.6: место, скорость, журнал, архив ---
  // Сценарии e2e блока места: не-демо окружение с работающим демоном;
  // `disk_changed` роняет очистку на сверке перечня (cleanup.preview_changed)
  const diskScenario =
    import.meta.env.VITE_API_MODE === 'mock' &&
    typeof window !== 'undefined' &&
    (window.sbxMockEnvironment === 'disk' ||
      window.sbxMockEnvironment === 'disk_changed')

  // --- пакет 3.2: входящие разрешения ---
  // Сценарий e2e «approvals»: не-демо окружение, список запросов стартует
  // пустым и наполняется тестовым хуком window.sbxMock.pushApproval
  const approvalsScenario =
    import.meta.env.VITE_API_MODE === 'mock' &&
    typeof window !== 'undefined' &&
    window.sbxMockEnvironment === 'approvals'

  // Состояние демона заглушки: сценарий начинает с остановленного,
  // действия start/restart/stop меняют его (см. diagnosticsMock ниже)
  let mockDaemonDown = daemonDownScenario

  const baseStatus: SystemStatus = {
    version: '0.2.0',
    demo: true,
    pid: 4242,
    port: 52341,
    startedAt: minutesAgo(17),
    sbx: {
      clientVersion: '1.14.2',
      serverVersion: '1.14.2',
      daemonState: 'running',
    },
    warning: null,
    devOrigin: null,
  }
  const status: SystemStatus = noSbx
    ? {
        ...baseStatus,
        demo: false,
        sbx: null,
        warning: { code: 'sbx.not_found', params: {} },
      }
    : daemonDownScenario
      ? {
          ...baseStatus,
          demo: false,
          sbx: { ...baseStatus.sbx!, daemonState: 'stopped' },
        }
      : editable
        ? { ...baseStatus, demo: false }
        : diskScenario
          ? { ...baseStatus, demo: false }
          : approvalsScenario
            ? { ...baseStatus, demo: false }
            : baseStatus

  let connection: MockEventsConnection | null = null

  // Движок операций заглушки: шаги проигрываются по таймеру, состояние
  // живёт в общем хранилище операций и рассылается событиями op.updated.
  let mockLiveSeq = 0
  const runMockOperation: MockOperationRunner = (spec: MockOperationSpec) => {
    mockLiveSeq += 1
    const id = `op-live-${mockLiveSeq}`
    const now = new Date().toISOString()
    const steps: OperationStep[] = spec.steps.map((step) => ({
      id: step.id,
      title: { code: step.title, params: {} },
      status: 'pending',
      detail: {},
      startedAt: null,
      finishedAt: null,
    }))
    const operation: Operation = {
      id,
      type: spec.type,
      status: 'running',
      title: { code: spec.title.code, params: spec.title.params ?? {} },
      object: spec.object,
      queueClass: spec.queueClass ?? null,
      createdAt: now,
      startedAt: now,
      finishedAt: null,
      steps,
      progress: spec.progress
        ? {
            done: 0,
            total: spec.progress.total,
            unit: spec.progress.unit,
            rate: spec.progress.rate ?? null,
          }
        : null,
      cancellable: spec.cancellable ?? false,
      logSize: 0,
      logLines: 0,
      error: null,
    }
    store.set(id, { op: cloneOp(operation), lines: [], streaming: false })
    const delay = spec.delayMs ?? 120
    const emit = (next: Operation) => {
      const entry = store.get(id)
      if (!entry) return
      entry.op = cloneOp(next)
      connection?.emit('op.updated', id, { operation: cloneOp(entry.op) })
    }
    const first = operation.steps?.[0]
    if (first) {
      first.status = 'running'
      first.startedAt = now
    }
    emit(operation)
    let index = 0
    const advance = () => {
      const current = store.get(id)?.op
      if (!current || current.status !== 'running') return
      const next = cloneOp(current)
      const step = next.steps?.[index]
      const specStep: MockOperationStepSpec | undefined = spec.steps[index]
      if (!step || !specStep) return
      step.finishedAt = new Date().toISOString()
      if (spec.failure && spec.failure.stepId === specStep.id) {
        step.status = 'failed'
        step.detail = specStep.detail ?? {}
        next.status = 'failed'
        next.finishedAt = step.finishedAt
        next.error = spec.failure.error
        emit(next)
        return
      }
      step.status = specStep.status ?? 'succeeded'
      step.detail = specStep.detail ?? {}
      if (spec.progress) {
        const doneSteps = index + 1
        next.progress = {
          done: Math.round(
            (spec.progress.total * doneSteps) / spec.steps.length,
          ),
          total: spec.progress.total,
          unit: spec.progress.unit,
          rate: spec.progress.rate ?? null,
        }
      }
      if (index + 1 >= spec.steps.length) {
        next.status = 'succeeded'
        next.finishedAt = step.finishedAt
        if (spec.progress) {
          next.progress = {
            done: spec.progress.total,
            total: spec.progress.total,
            unit: spec.progress.unit,
            rate: spec.progress.rate ?? null,
          }
        }
        emit(next)
        return
      }
      index += 1
      const nextStep = next.steps?.[index]
      if (nextStep) {
        nextStep.status = 'running'
        nextStep.startedAt = new Date().toISOString()
      }
      emit(next)
      setTimeout(advance, delay)
    }
    setTimeout(advance, delay)
    return cloneOp(operation)
  }

  const login = createMockLoginApi({
    emit: (data) => {
      connection?.emit('login', undefined, data)
    },
  })
  const ensureConnection = () => {
    if (!connection) {
      connection = new MockEventsConnection()
      options.onConnection?.(connection)
      startStreaming()
    }
    return connection
  }

  // --- пакет 3.2: входящие разрешения ---
  // Демо-режим (по умолчанию) — два демо-запроса без ответа; сценарий
  // «approvals» — изменяемый список с событиями approval.updated
  const mockApprovals = createMockNetworkApprovalsApi({
    noSbx,
    demo:
      !noSbx &&
      !editable &&
      !daemonDownScenario &&
      !diskScenario &&
      !approvalsScenario,
    mutable: approvalsScenario,
    runOperation: runMockOperation,
    notify: (approvals) => {
      connection?.emit('approval.updated', undefined, { approvals })
    },
  })

  /** Поток «долгой» операции: строки журнала проверки, редкие предупреждения */
  const startStreaming = () => {
    const entry = store.get('lib-demo-check')
    if (!entry || !entry.streaming) return
    let tick = 0
    const timer = setInterval(() => {
      if (entry.op.status !== 'running' || !connection) {
        clearInterval(timer)
        return
      }
      tick += 1
      const slow = tick % 20 === 0
      const text = slow
        ? `check: slow file groups/local-tools.yaml: retry scheduled`
        : `checking library: file ${tick % 9} of 9 yaml documents`
      const line = makeLine(
        entry.lines.length + 1,
        new Date().toISOString(),
        text,
        slow ? 'warning' : 'info',
      )
      entry.lines.push(line)
      entry.op.logLines = entry.lines.length
      entry.op.logSize += line.text.length + 1
      connection.emit('op.log', entry.op.id, line)
      if (tick % 4 === 0) {
        connection.emit('op.updated', entry.op.id, {
          operation: cloneOp(entry.op),
        })
      }
    }, STREAM_INTERVAL_MS)
  }

  // Тестовый хук e2e: внешний «редактор» меняет мир и шлёт library.changed.
  // Ветка вырезается при сборке без режима-заглушки.
  if (import.meta.env.VITE_API_MODE === 'mock') {
    window.sbxMock = {
      async editExternal(kind, id, change) {
        const worldModule = await world()
        worldModule.editExternalDocument(kind, id, change)
        // Событие доходит, только когда интерфейс уже принял обработчики;
        // иначе ждем подключения, как настоящий наблюдатель файла ядра
        const activeConnection = ensureConnection()
        for (let attempt = 0; attempt < 100; attempt += 1) {
          if (activeConnection.acceptsEvents) {
            activeConnection.emit('library.changed', undefined, { files: [] })
            return
          }
          await sleepMs(50)
        }
        throw new Error('mock: app did not connect to the event stream')
      },

      // --- пакет 3.2: сценарий «approvals» — демо-запрос приходит событием,
      // как приходит от ядра с опросом `policy approval ls`
      async pushApproval(approvalId) {
        const activeConnection = ensureConnection()
        for (let attempt = 0; attempt < 100; attempt += 1) {
          if (activeConnection.acceptsEvents) break
          await sleepMs(50)
        }
        if (!activeConnection.acceptsEvents) {
          throw new Error('mock: app did not connect to the event stream')
        }
        mockApprovals.pushDemoApproval(approvalId)
      },
    }
  }

  // --- Библиотеки: над настройками, правила ошибок — как в ядре (FR-LIB-01) ---

  const requireLibraryRef = (id: string): LibraryRef => {
    const ref = (settingsStore.libraries ?? []).find(
      (library) => library.id === id,
    )
    if (!ref) {
      throw new ApiError(404, {
        code: 'library.not_found',
        params: { id },
        technical: `mock: library ${id} not found`,
        details: [],
        hints: [],
        output: '',
      })
    }
    return ref
  }

  const normalizePath = (path: string): string =>
    path.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()

  const attach = (ref: LibraryRef): LibraryOut => {
    const next = cloneSettings(settingsStore)
    next.libraries = [...(next.libraries ?? []), { ...ref }]
    if (!next.currentLibrary) next.currentLibrary = ref.id
    settingsStore = next
    return libraryOut(ref)
  }

  /** Ошибка с кодом ядра: коды переводятся словарями интерфейса */
  const libraryError = (
    status: number,
    code: string,
    params: Record<string, string>,
    technical: string,
  ): ApiError =>
    new ApiError(status, {
      code,
      params,
      technical,
      details: [],
      hints: [],
      output: '',
    })

  const catalogDomain = createCatalogMock(MOCK_CATALOG)

  // --- Мастер первого запуска: состояние в настройках, операции в store ---
  let mockPolicyMode = 'deny-all'
  let mockTelemetryDisabled = true
  let mockSshConfigured = true
  let mockOperationSeq = 0

  const createOnboardingOperation = (
    type:
      | 'policy.apply'
      | 'settings.apply'
      | 'system.ssh_setup'
      | 'system.ssh_remove',
    key?: string,
  ): Operation => {
    mockOperationSeq += 1
    const startedAt = iso(new Date())
    const id = `op-onboarding-${mockOperationSeq}`
    if (type === 'policy.apply') mockPolicyMode = 'deny-all'
    if (type === 'settings.apply') mockTelemetryDisabled = true
    if (type === 'system.ssh_setup') mockSshConfigured = true
    if (type === 'system.ssh_remove') mockSshConfigured = false

    const isPolicy = type === 'policy.apply'
    const isSettings = type === 'settings.apply'
    const isSsh = !isPolicy && !isSettings
    const title = isPolicy
      ? { code: 'op.policy.apply', params: {} }
      : isSettings
        ? { code: 'op.settings.apply', params: { key: key ?? '' } }
        : {
            code:
              type === 'system.ssh_setup'
                ? 'op.system.ssh_setup'
                : 'op.system.ssh_remove',
            params: {},
          }
    const steps: OperationStep[] = isSsh
      ? [
          {
            id: type === 'system.ssh_setup' ? 'setup' : 'remove',
            title: {
              code:
                type === 'system.ssh_setup'
                  ? 'step.system.setup'
                  : 'step.system.remove',
              params: {},
            },
            status: 'succeeded',
            detail: {},
            startedAt,
            finishedAt: startedAt,
          },
          {
            id: 'verify',
            title: { code: 'step.system.verify', params: {} },
            status: 'succeeded',
            detail: { status: type === 'system.ssh_setup' ? 'ok' : 'warn' },
            startedAt,
            finishedAt: startedAt,
          },
        ]
      : [
          {
            id: isPolicy ? 'check' : 'set',
            title: isPolicy
              ? { code: 'step.policy.check', params: {} }
              : { code: 'step.settings.set', params: { key: key ?? '' } },
            status: 'succeeded',
            detail: isPolicy
              ? { mode: 'deny-all' }
              : { key: key ?? '', requiresRestart: false },
            startedAt,
            finishedAt: startedAt,
          },
        ]
    const operation: Operation = {
      id,
      type,
      status: 'succeeded',
      title,
      object: isSettings ? (key ?? null) : null,
      queueClass: isPolicy ? 'policy' : 'settings',
      createdAt: startedAt,
      startedAt,
      finishedAt: startedAt,
      steps,
      progress: null,
      cancellable: false,
      logSize: 0,
      logLines: 1,
      error: null,
    }
    const text = isPolicy
      ? 'global network policy is deny-all'
      : isSettings
        ? `running sbx settings set ${key ?? ''} true`
        : type === 'system.ssh_setup'
          ? 'running sbx setup ssh'
          : 'running sbx setup ssh remove'
    const lines = [makeLine(1, startedAt, text)]
    store.set(id, { op: operation, lines, streaming: false })
    return cloneOp(operation)
  }

  // Переменные ключей, записанные в редактируемой заглушке: сценарий «нужен
  // ключ» (T-3.14.8) снимается после записи ключа провайдера demo-cloud
  const storedSecretEnvs = new Set<string>()
  // Заглушка хранилищ создаётся до мастера: шаг «Хранилище» считает подключённые
  const storesMock = createMockStoresApi({
    interactive: editable,
    runOperation: runMockOperation,
    launchKeyMissing: (body) =>
      editable &&
      body.image === 'corp-oc' &&
      !storedSecretEnvs.has('DEMO_CLOUD_API_KEY')
        ? { provider: 'demo-cloud', env: 'DEMO_CLOUD_API_KEY' }
        : null,
  })

  let mockProfileCount = editable ? 0 : 1
  const onboardingMock = createMockOnboardingApi({
    getState: () =>
      (settingsStore.onboarding ??
        defaultMockOnboardingState()) as unknown as OnboardingState,
    setState: (next) => {
      settingsStore = { ...settingsStore, onboarding: next }
    },
    isSimpleMode: () => settingsStore.simpleInterface === true,
    getStepData: (stepId: OnboardingStepId): unknown => {
      const current = (settingsStore.libraries ?? []).find(
        (library) => library.id === settingsStore.currentLibrary,
      )
      switch (stepId) {
        case 'sbx':
          return {
            found: true,
            path: 'C:/sbx-demo/bin/sbx.exe',
            clientVersion: 'v0.56.0',
            verified: true,
            verifiedRange: '0.55.2-0.56.0',
          }
        case 'install':
          return true
        case 'login':
          return 'authenticated'
        case 'ssh':
          return { configured: mockSshConfigured }
        case 'policy':
          return mockPolicyMode
        case 'telemetry':
          return { disabled: mockTelemetryDisabled }
        case 'library':
          return current
            ? { connected: true, id: current.id, name: current.name }
            : { connected: false, id: null, name: null }
        case 'image':
          return { count: current ? 3 : 0 }
        case 'key':
          // Шаг «Ключ модели» (FR-ONB-09): у демо-провайдеров ключей нет
          return {
            providers: [
              { name: 'demo-cloud', title: 'Демо-облако', keyPresent: false },
              {
                name: 'demo-local',
                title: 'Демо-локальный',
                keyPresent: false,
              },
            ],
            total: 2,
            withKey: 0,
          }
        case 'store':
          return { count: storesMock.storeCount() }
        case 'profile':
          return {
            profiles: mockProfileCount,
            images: current ? 3 : 0,
          }
      }
    },
    createOperation: createOnboardingOperation,
    async createLibrary(path: string) {
      const trimmed = path.trim()
      if (trimmed === '') {
        throw libraryError(
          400,
          'library.path_invalid',
          { path: trimmed },
          'mock: empty library path',
        )
      }
      const normalized = normalizePath(trimmed)
      if (manifestPaths.has(normalized)) {
        throw libraryError(
          409,
          'library.already_exists',
          { path: trimmed },
          'mock: library already exists at path',
        )
      }
      if (
        (settingsStore.libraries ?? []).some(
          (library) => normalizePath(library.path) === normalized,
        )
      ) {
        throw libraryError(
          409,
          'library.already_attached',
          { path: trimmed },
          'mock: path is already attached',
        )
      }
      manifestPaths.add(normalized)
      const ref: LibraryRef = {
        id: newLibraryId(),
        name: basename(trimmed),
        path: trimmed,
      }
      const next = cloneSettings(settingsStore)
      next.libraries = [...(next.libraries ?? []), { ...ref }]
      next.currentLibrary = ref.id
      settingsStore = normalizeCurrent(next)
      return { ...ref }
    },
  })

  let mockBuildSeq = 0
  let mockRepeatSeq = 0
  const createBuildOperation = (imageId: string): Operation => {
    mockBuildSeq += 1
    const startedAt = iso(new Date())
    const id = `op-build-${mockBuildSeq}`
    const step = (
      stepId: string,
      titleCode: string,
      status: OperationStep['status'],
      detail: OperationStep['detail'],
      offset: number,
      endOffset: number,
    ): OperationStep => ({
      id: stepId,
      title: { code: titleCode, params: {} },
      status,
      detail,
      startedAt: at(startedAt, offset),
      finishedAt: at(startedAt, endOffset),
    })
    const template = `docker.io/library/${imageId}:1.0.0`
    const lines = [
      makeLine(
        1,
        startedAt,
        `building image ${imageId} in sandbox sbxstudio-build-${imageId.toLowerCase()}-demo00`,
      ),
      makeLine(2, at(startedAt, 1000), 'KITS building…'),
      makeLine(3, at(startedAt, 4000), '✓ assembled kit image ready (cached)'),
      makeLine(
        4,
        at(startedAt, 5000),
        `Created sandbox sbxstudio-build-${imageId.toLowerCase()}-demo00`,
      ),
      makeLine(
        5,
        at(startedAt, 6000),
        `build report written for image ${imageId}`,
      ),
    ]
    const operation: Operation = {
      id,
      type: 'image.build',
      status: 'succeeded',
      title: { code: 'op.image.build', params: { name: imageId } },
      object: imageId,
      params: { name: imageId },
      queueClass: 'build',
      createdAt: startedAt,
      startedAt,
      finishedAt: at(startedAt, 6000),
      steps: [
        step('builder', 'step.builder', 'skipped', { demo: true }, 0, 0),
        step(
          'load',
          'step.render.load',
          'succeeded',
          { groups: 0, certificates: 0 },
          0,
          100,
        ),
        step(
          'resolve',
          'step.render.resolve',
          'succeeded',
          { metadata: 0 },
          100,
          200,
        ),
        step(
          'render',
          'step.render.render',
          'succeeded',
          { files: 5, assets: 0 },
          200,
          400,
        ),
        step(
          'assets',
          'step.render.assets',
          'succeeded',
          { assets: 0, missing: 0 },
          400,
          500,
        ),
        step(
          'write',
          'step.render.write',
          'succeeded',
          { written: 5, unchanged: 0 },
          500,
          700,
        ),
        step(
          'verify',
          'step.render.verify',
          'succeeded',
          { unchanged: false },
          700,
          800,
        ),
        step(
          'build',
          'step.build',
          'succeeded',
          { kitTag: 'kit-demo0000demo', seconds: 0.2 },
          800,
          3000,
        ),
        step(
          'checks',
          'step.checks',
          'succeeded',
          { passed: 8, failed: 0, skipped: 3 },
          3000,
          5000,
        ),
        step(
          'template',
          'step.template',
          'succeeded',
          { template },
          5000,
          6000,
        ),
      ],
      progress: null,
      cancellable: false,
      logSize: lines.reduce((sum, line) => sum + line.text.length + 1, 0),
      logLines: lines.length,
      error: null,
    }
    store.set(id, { op: operation, lines, streaming: false })
    return cloneOp(operation)
  }

  const pipelineMock = createMockPipelineApi({
    createBuildOperation,
    onBuilt: async (imageId) => {
      const w = await world()
      w.mockRecordBuild(imageId)
    },
  })
  const buildsMock = createMockBuildsApi()
  const distMock = createMockDistributionApi()
  const sandboxesMock = createMockSandboxesApi({
    noSbx,
    interactive: editable,
    recordOperation: (operation) => {
      store.set(operation.id, {
        op: cloneOp(operation),
        lines: [],
        streaming: false,
      })
    },
  })
  const launchCancels = new Map<string, () => void>()
  const profilesMock = createMockProfilesApi({
    interactive: editable,
    noSbx,
    passwordStore: () => settingsStore.serverPasswordStore ?? 'keyring',
    seedDemoProfile: !editable,
    libraryName: (id) =>
      (settingsStore.libraries ?? []).find((library) => library.id === id)
        ?.name ?? null,
    imageExists: async (image) => {
      const list = await (await world()).mockListImages()
      return list.some((item) => item.id === image)
    },
    onProfilesChanged: (count) => {
      mockProfileCount = count
    },
    // Запуск профиля создаёт песочницу: заглушка песочниц показывает её
    // в списке, как это делает настоящее ядро (T-3.11.7)
    onSandboxLive: (name, agent) => {
      sandboxesMock.registerLaunched(name, agent)
    },
    recordOperation: (operation, lines) => {
      store.set(operation.id, {
        op: cloneOp(operation),
        lines: lines.map((line) => ({ ...line })),
        streaming: false,
      })
    },
    updateOperation: (operation) => {
      const entry = store.get(operation.id)
      if (entry) entry.op = cloneOp(operation)
      ensureConnection().emit('op.updated', operation.id, {
        operation: cloneOp(operation),
      })
    },
    appendLog: (operationId, line) => {
      const entry = store.get(operationId)
      if (!entry) return
      if (!entry.lines.some((item) => item.line === line.line)) {
        entry.lines.push({ ...line })
      }
      entry.op.logLines = entry.lines.length
      entry.op.logSize += line.text.length + 1
      ensureConnection().emit('op.log', operationId, line)
    },
    registerCancel: (operationId, cancel) => {
      launchCancels.set(operationId, cancel)
    },
  })
  const certificatesMock = createMockCertificatesApi({
    interactive: editable,
    runOperation: runMockOperation,
  })
  const providersMock = createMockProvidersApi({
    noSbx,
    interactive: editable,
    runOperation: runMockOperation,
  })
  // Домен «Доктора» в заглушке: состояние демона сценария меняют действия
  // start/restart/stop, операция проигрывается общим движком по шагам
  const diagnosticsMock = createMockDiagnosticsApi({
    noSbx,
    daemonDown: () => mockDaemonDown,
    onDaemonAction: (action) => {
      mockDaemonDown = action === 'stop'
    },
    runOperation: runMockOperation,
  })

  // --- пакет 3.6: обслуживание ---
  // Домен «Обслуживание» в заглушке: операции выхода, обновления и сброса;
  // сброс помечает шаги мастера первого запуска как не пройденные
  const maintenanceMock = createMockMaintenanceApi({
    daemonDown: () => mockDaemonDown,
    onUpdate: () => {
      mockDaemonDown = false
    },
    onReset: () => {
      settingsStore = {
        ...settingsStore,
        onboarding: defaultMockOnboardingState(),
      }
    },
    runOperation: runMockOperation,
  })

  // --- пакет 3.6: место, скорость, журнал, архив ---
  // Домен места/скорости/журнала/архива в заглушке: демо-данные в памяти,
  // операции — общим движком; сценарий disk_changed роняет очистку
  const diskMock = createMockDiskApi({
    noSbx,
    daemonDown: () => mockDaemonDown,
    previewChanged: window.sbxMockEnvironment === 'disk_changed',
    runOperation: runMockOperation,
  })

  // Ссылки на образы для состояний и удаления: профили, песочницы, тары, шаблоны
  const emptyReferences = (): ImageReferences => ({
    profiles: [],
    sandboxes: [],
    tars: [],
    templates: [],
  })

  const imageReferencesMap = async (): Promise<
    Map<string, ImageReferences>
  > => {
    const map = new Map<string, ImageReferences>()
    const ensure = (imageId: string): ImageReferences => {
      let refs = map.get(imageId)
      if (!refs) {
        refs = emptyReferences()
        map.set(imageId, refs)
      }
      return refs
    }
    const [templates, tars, profiles] = await Promise.all([
      distMock.listTemplates().catch(() => []),
      distMock.listTars().catch(() => []),
      profilesMock
        .listProfiles()
        .then((list) => list.profiles ?? [])
        .catch(() => []),
    ])
    for (const template of templates) {
      for (const imageId of template.images) {
        const refs = ensure(imageId)
        if (!refs.templates.includes(template.reference)) {
          refs.templates.push(template.reference)
        }
        for (const sandbox of template.sandboxes) {
          if (!refs.sandboxes.includes(sandbox)) refs.sandboxes.push(sandbox)
        }
      }
    }
    for (const tar of tars) {
      if (typeof tar.image === 'string' && tar.image !== '') {
        ensure(tar.image).tars.push(tar.name)
      }
    }
    for (const view of profiles) {
      const imageId = view.profile.image
      if (typeof imageId === 'string' && imageId !== '') {
        ensure(imageId).profiles.push(view.profile.id)
      }
    }
    return map
  }

  const withReferences = (
    base: Awaited<ReturnType<WorldModule['mockReadImageStateBase']>>,
    map: Map<string, ImageReferences>,
  ): ImageState => ({
    ...base,
    references: map.get(base.id) ?? emptyReferences(),
  })

  const listOperationsSorted = (limit: number): Operation[] => {
    const all = [...store.values()].map((entry) => cloneOp(entry.op))
    all.sort((a, b) => {
      if (terminal(a) !== terminal(b)) return terminal(a) ? 1 : -1
      return (b.finishedAt ?? b.createdAt).localeCompare(
        a.finishedAt ?? a.createdAt,
      )
    })
    return all.slice(0, limit)
  }

  const secretsMock = createMockSecretsApi({
    noSbx,
    interactive: editable,
    runOperation: runMockOperation,
  })
  // Запись ключа снимает сценарий «нужен ключ» у запуска из каталога
  const secretsApi = {
    ...secretsMock,
    async setSecret(
      request: Parameters<typeof secretsMock.setSecret>[0],
      value?: string,
    ) {
      const operation = await secretsMock.setSecret(request, value)
      if (operation.error === null) storedSecretEnvs.add(request.env)
      return operation
    },
  }

  return {
    ...login,
    mode: 'mock',

    // Домен «Доктор»: фиксированные данные в памяти (mock/diagnostics.ts)
    ...diagnosticsMock,
    // --- пакет 3.6: обслуживание --- (выход, обновление, сброс)
    ...maintenanceMock,

    // --- пакет 3.6: место, скорость, журнал, архив ---
    // Домен места/скорости/журнала/архива: демо-данные в памяти
    ...diskMock,

    // Домен песочниц: записи fixtures/sbx (ls, inspect, port ls) в памяти;
    // редактируемый сценарий e2e записывает операции в общее хранилище
    ...sandboxesMock,
    // Домен «Мастер первого запуска»: состояние в настройках заглушки
    ...onboardingMock,
    // Домен конвейера сборки образа: сборка, отчёт, предпроверка
    ...pipelineMock,
    // Домен истории сборок китов: демо-записи в памяти
    ...buildsMock,
    // Домен шаблонов и таров: записи template-ls.json, действия в демо недоступны
    ...distMock,
    // Домен профилей запуска: профили и пароли в памяти; обычный режим — с демо-профилем
    ...profilesMock,
    // Домен провайдеров: провайдеры в памяти; в редактируемой заглушке правки и операции
    ...providersMock,
    // Домен ресурсов машины (T-3.14.13): 8 CPU / 16 ГиБ; занятость — только в редактируемой
    ...createMockSystemApi({ editable }),
    // Домен сертификатов: демо-сертификат, изменения в демо недоступны
    ...certificatesMock,
    // Домен переменных окружения: демо-переменные образов и песочницы
    ...createMockEnvironmentApi({ noSbx }),
    // Домен ключей: запись secret-ls.json, действия в демо недоступны
    ...secretsApi,
    // Домен навыков агентов: запись skills-ls.json, действия меняют список в памяти
    ...createMockSkillsApi({
      noSbx,
      interactive: editable,
      runOperation: runMockOperation,
    }),
    // Домен MCP-серверов: три демо-регистрации; в демо действия недоступны
    ...createMockMcpApi({
      noSbx,
      interactive: editable,
      runOperation: runMockOperation,
    }),
    // --- пакет 3.3: встроенный терминал ---
    // Домен псевдотерминала: эхо-оболочка в памяти страницы
    ...createMockPtyApi({ noSbx }),
    // Домен хранилищ образов: демо-хранилища, в демо правки недоступны
    ...storesMock,
    // Домен томов: запись volume-ls.json, удаление в демо недоступно
    ...createMockVolumesApi({ noSbx, interactive: editable }),
    // Домен оповещений обзора: демо-строки в памяти
    ...createMockAlertsApi(),

    // --- пакет 3.6: настройки sbx: таблица и операции в памяти; состояние
    // демона берётся у сценария (daemon_down), демо — у статуса ядра
    ...createMockSbxSettingsApi({
      noSbx,
      daemonDown: () => mockDaemonDown,
      demo: !noSbx && !editable && !daemonDownScenario,
      runOperation: runMockOperation,
    }),

    // Домен сети: записи policy-ls/policy-log и хосты демо-образов
    ...createMockNetworkRulesApi({
      hiddenHosts: () => settingsStore.hiddenHosts ?? [],
      noSbx,
    }),
    // Домен проверки сети: «что если», карточка правила, профили (пакет 3.2)
    ...createMockNetworkInspectApi({ noSbx }),
    // Домен глобальной политики: смена режима и применение в демо недоступны
    ...createMockNetworkPolicyApi({ noSbx }),

    // --- пакет 3.2: входящие разрешения (список, карточка, ответ) ---
    ...mockApprovals,

    getCatalog: catalogDomain.getCatalog,

    async exchangeTicket() {
      // Вход в режиме-заглушке считается выполненным
    },

    async checkSession() {
      return true
    },

    async systemStatus() {
      return { ...status, sbx: status.sbx ? { ...status.sbx } : null }
    },

    async getSettings() {
      return cloneSettings(settingsStore)
    },

    async patchSettings(patch: SettingsPatch) {
      // Как ядро: применяются только заданные поля; проверка типов — схема
      const next = cloneSettings(settingsStore)
      const entries = Object.entries(patch) as [string, unknown][]
      for (const [key, value] of entries) {
        if (value === undefined) continue
        if (key === 'libraries') {
          next.libraries = (value as LibraryRef[]).map((library) => ({
            ...library,
          }))
        } else if (key === 'logging') {
          next.logging = {
            ...next.logging,
            ...(value as Settings['logging']),
          }
        } else if (key === 'shell') {
          next.shell = {
            ...next.shell,
            ...(value as Settings['shell']),
          }
        } else if (key === 'onboarding') {
          next.onboarding = {
            ...(value as Settings['onboarding']),
          }
        } else {
          ;(next as Record<string, unknown>)[key] = value
        }
      }
      settingsStore = normalizeCurrent(next)
      return cloneSettings(settingsStore)
    },

    async listLibraries() {
      return (settingsStore.libraries ?? []).map(libraryOut)
    },

    async createOrAttachLibrary(request: LibraryCreateRequest) {
      const path = request.path.trim()
      if (path === '') {
        throw libraryError(
          400,
          'library.path_invalid',
          { path },
          'mock: empty path',
        )
      }
      const normalized = normalizePath(path)
      const attached = (settingsStore.libraries ?? []).find(
        (library) => normalizePath(library.path) === normalized,
      )
      if (attached) {
        throw libraryError(
          409,
          'library.already_attached',
          { path },
          'mock: path is already attached',
        )
      }
      const trimmedName = request.name?.trim()
      const name =
        trimmedName !== undefined && trimmedName !== ''
          ? trimmedName
          : basename(path)
      if (name === '') {
        throw libraryError(
          400,
          'library.name_invalid',
          { name },
          'mock: empty name',
        )
      }
      if (request.create) {
        // Как ядро: в папке уже есть манифест — создавать нельзя
        if (manifestPaths.has(normalized)) {
          throw libraryError(
            409,
            'library.already_exists',
            { path },
            'mock: library already exists at path',
          )
        }
        manifestPaths.add(normalized)
      } else if (!manifestPaths.has(normalized)) {
        throw libraryError(
          400,
          'library.manifest_missing',
          { path },
          'mock: no library.yaml at path',
        )
      }
      return attach({ id: newLibraryId(), name, path })
    },

    async renameLibrary(id: string, name: string) {
      const ref = requireLibraryRef(id)
      const trimmed = name.trim()
      if (trimmed === '') {
        throw libraryError(
          400,
          'library.name_invalid',
          { name },
          'mock: empty name',
        )
      }
      const next = cloneSettings(settingsStore)
      next.libraries = (next.libraries ?? []).map((library) =>
        library.id === id ? { ...library, name: trimmed } : library,
      )
      settingsStore = next
      return { ...libraryOut(ref), name: trimmed }
    },

    async removeLibrary(id: string) {
      requireLibraryRef(id)
      if ((settingsStore.libraries ?? []).length <= 1) {
        throw libraryError(
          409,
          'library.last_one',
          { id },
          'mock: cannot remove the last library',
        )
      }
      const next = cloneSettings(settingsStore)
      next.libraries = (next.libraries ?? []).filter(
        (library) => library.id !== id,
      )
      settingsStore = normalizeCurrent(next)
    },

    async currentLibrary() {
      const ref = (settingsStore.libraries ?? []).find(
        (library) => library.id === settingsStore.currentLibrary,
      )
      if (!ref) {
        throw libraryError(
          409,
          'library.no_current',
          {},
          'mock: no current library',
        )
      }
      return {
        id: ref.id,
        name: ref.name,
        path: ref.path,
        manifest: {},
        counters: { groups: 3, images: 3, providers: 0, stores: 0 },
        brokenCount: 0,
      }
    },

    async libraryFiles(): Promise<FileNode> {
      // Дерево-заглушка: провайдеры и группы для формы профиля; образы — из мира
      return {
        name: 'library',
        path: '',
        kind: 'dir',
        children: [
          {
            name: 'providers',
            path: 'providers',
            kind: 'dir',
            children: [
              {
                name: 'demo-cloud.yaml',
                path: 'providers/demo-cloud.yaml',
                kind: 'file',
                children: [],
              },
              {
                name: 'demo-local.yaml',
                path: 'providers/demo-local.yaml',
                kind: 'file',
                children: [],
              },
            ],
          },
          {
            name: 'images',
            path: 'images',
            kind: 'dir',
            children: [],
          },
          {
            name: 'groups',
            path: 'groups',
            kind: 'dir',
            children: [],
          },
        ],
      }
    },

    async libraryFileSource(path: string) {
      return (await world()).mockFileSource(path)
    },

    async saveFileSource(body: SourcePutRequest): Promise<SourceFile> {
      const saved = await (await world()).mockSaveFileSource(body)
      const imageMatch = /^images\/([\w-]+)\.yaml$/.exec(body.path)
      if (imageMatch?.[1] !== undefined) {
        storesMock.markImageStale(imageMatch[1])
      }
      return saved
    },

    async validateLibrary(): Promise<ValidateOut> {
      return (await world()).mockValidateLibrary()
    },

    async browseDirectories(path?: string): Promise<BrowseResult> {
      // Заглушка браузера: синтетическое дерево без обращения к диску
      if (!path) {
        return {
          path: null,
          parent: null,
          entries: [
            { name: 'C:', path: 'C:/', kind: 'drive', hasManifest: false },
            { name: 'D:', path: 'D:/', kind: 'drive', hasManifest: false },
          ],
        }
      }
      const parent = path.includes('/')
        ? path.slice(0, path.lastIndexOf('/')) || null
        : null
      return {
        path,
        parent,
        entries: [
          {
            name: '..',
            path: parent ?? path,
            kind: 'folder',
            hasManifest: false,
          },
        ],
      }
    },

    async listNetworkGroups() {
      return (await world()).mockListGroups()
    },

    async readNetworkGroup(id: string) {
      return (await world()).mockReadGroup(id)
    },

    async saveNetworkGroup(id, document, baseHash) {
      return (await world()).mockSaveGroup(
        id,
        document as Parameters<WorldModule['mockSaveGroup']>[1],
        baseHash,
      )
    },

    async deleteNetworkGroup(id: string) {
      ;(await world()).mockDeleteGroup(id)
    },

    async listImages() {
      return (await world()).mockListImages()
    },

    async readImage(id: string) {
      return (await world()).mockReadImage(id)
    },

    async saveImage(id, document, baseHash) {
      const saved = await (
        await world()
      ).mockSaveImage(
        id,
        document as Parameters<WorldModule['mockSaveImage']>[1],
        baseHash,
      )
      storesMock.markImageStale(id)
      return saved
    },

    async submitImageValidate(id: string) {
      return (await world()).mockSubmitValidate(id)
    },

    async submitImageRender(id: string) {
      return (await world()).mockSubmitRender(id)
    },

    async readImageRenderManifest(id, revision) {
      return (await world()).mockReadRenderManifest(id, revision)
    },

    async readImageRenderFile(id, path, revision) {
      return (await world()).mockReadRenderFile(id, path, revision)
    },

    async listImageStates(): Promise<ImageState[]> {
      const w = await world()
      const refs = await imageReferencesMap()
      return w
        .mockListImageStateBases((id) => pipelineMock.peekReport(id))
        .map((base) => withReferences(base, refs))
    },

    async readImageState(id: string): Promise<ImageState> {
      const w = await world()
      const refs = await imageReferencesMap()
      const base = w.mockReadImageStateBase(id, pipelineMock.peekReport(id))
      return withReferences(base, refs)
    },

    async duplicateImage(
      id: string,
      body: ImageDuplicateBody,
    ): Promise<DocumentEnvelope> {
      return (await world()).mockDuplicateImage(id, body.id, body.title)
    },

    async renameImage(
      id: string,
      body: ImageRenameBody,
    ): Promise<DocumentEnvelope> {
      return (await world()).mockRenameImage(id, body.id)
    },

    async deleteImage(id: string, options?: ImageDeleteOptions) {
      const refs = (await imageReferencesMap()).get(id) ?? emptyReferences()
      const referenced = refs.profiles.length > 0 || refs.sandboxes.length > 0
      if (referenced && options?.confirmReferences !== true) {
        throw new ApiError(409, {
          code: 'image.in_use',
          params: {
            name: id,
            profiles: refs.profiles.length,
            sandboxes: refs.sandboxes.length,
          },
          technical: `mock: image ${id} is referenced`,
          details: [
            ...refs.profiles.map((name) => ({
              code: 'image.in_use.profile',
              params: { name },
            })),
            ...refs.sandboxes.map((name) => ({
              code: 'image.in_use.sandbox',
              params: { name },
            })),
          ],
          hints: ['image.hint.in_use'],
          output: '',
        })
      }
      ;(await world()).mockDeleteImage(id)
    },

    async listOperations(limit = 50) {
      return listOperationsSorted(limit)
    },

    async listOperationsWithMeta(limit = 50): Promise<OperationList> {
      return { items: listOperationsSorted(limit), unreadable: 0 }
    },

    async getOperation(id) {
      const entry = store.get(id)
      if (!entry) throw new Error(`mock: unknown operation ${id}`)
      return cloneOp(entry.op)
    },

    async cancelOperation(id) {
      const entry = store.get(id)
      if (!entry) throw new Error(`mock: unknown operation ${id}`)
      if (entry.op.status !== 'running' && entry.op.status !== 'queued') {
        return cloneOp(entry.op)
      }
      const launchCancel = launchCancels.get(id)
      if (launchCancel) {
        launchCancel()
        return cloneOp(entry.op)
      }
      const activeConnection = ensureConnection()
      entry.op.status = 'cancelling'
      entry.op.cancellable = false
      activeConnection.emit('op.updated', entry.op.id, {
        operation: cloneOp(entry.op),
      })
      // Ядро даёт обработчику до 5 секунд; заглушка — 2 секунды
      setTimeout(() => {
        entry.op.status = 'interrupted'
        entry.op.finishedAt = iso(new Date())
        activeConnection.emit('op.updated', entry.op.id, {
          operation: cloneOp(entry.op),
        })
      }, CANCEL_GRACE_MS)
      return cloneOp(entry.op)
    },

    async repeatOperation(id, confirmName) {
      const entry = store.get(id)
      if (!entry) {
        throw new ApiError(404, {
          code: 'operation.not_found',
          params: { id },
          technical: `mock: unknown operation ${id}`,
          details: [],
          hints: [],
          output: '',
        })
      }
      const previous = entry.op
      if (previous.params == null) {
        throw new ApiError(409, {
          code: 'operation.not_repeatable',
          params: { type: previous.type },
          technical: 'mock: operation is not repeatable',
          details: [],
          hints: ['operation.hint.not_repeatable'],
          output: '',
        })
      }
      if (
        previous.type === 'sandbox.remove' &&
        (confirmName ?? null) !== (previous.object ?? null)
      ) {
        throw new ApiError(409, {
          code: 'operation.repeat_confirm_required',
          params: { name: previous.object ?? '' },
          technical: 'mock: confirmation name is required',
          details: [],
          hints: [],
          output: '',
        })
      }
      mockRepeatSeq += 1
      const now = new Date().toISOString()
      const repeated: Operation = {
        ...cloneOp(previous),
        id: `op-repeat-${mockRepeatSeq}`,
        status: 'succeeded',
        createdAt: now,
        startedAt: now,
        finishedAt: now,
        steps: (previous.steps ?? []).map((step) => ({
          ...step,
          title: { ...step.title },
          detail: { ...(step.detail ?? {}) },
          status: 'succeeded',
          startedAt: now,
          finishedAt: now,
        })),
        progress: null,
        cancellable: false,
        logSize: 0,
        logLines: 0,
        error: null,
      }
      store.set(repeated.id, {
        op: cloneOp(repeated),
        lines: [],
        streaming: false,
      })
      connection?.emit('op.updated', repeated.id, {
        operation: cloneOp(repeated),
      })
      return cloneOp(repeated)
    },

    async logPage(id, from, limit = 1000) {
      const entry = store.get(id)
      if (!entry) throw new Error(`mock: unknown operation ${id}`)
      // `from` — строка, с которой читать (включительно); `next` — с какой
      // строки читать дальше; 0 — журнал дочитан до конца
      const lines = entry.lines
        .filter((item) => item.line >= from)
        .slice(0, limit)
      const last = lines.at(-1)?.line ?? from
      const hasMore = entry.lines.length > last
      if (hasMore) return { lines, next: last + 1 }
      // Журнал дочитан: для завершённой операции — конец (0), для идущей —
      // позиция продолжения по событиям
      return { lines, next: terminal(entry.op) ? 0 : last + 1 }
    },

    async logText(id) {
      const entry = store.get(id)
      if (!entry) throw new Error(`mock: unknown operation ${id}`)
      return entry.lines
        .map((item) => `[${item.ts}] ${item.level}: ${item.text}`)
        .join('\n')
    },

    connectEvents() {
      return ensureConnection()
    },
  }
}
