// Режим-заглушка без ядра (VITE_API_MODE=mock): полная реализация SbxApi
// в памяти. Три операции — успешная, с ошибкой и бесконечная «долгая»
// с потоком строк (отменяемая, после отмены cancelling → interrupted);
// статус с demo: true; вход считается выполненным.
//
// Документы библиотеки (группы, образы, рендер) живут в мире-заглушке
// (world.ts). Мир тянет зависимость `yaml`, поэтому подключается ленивым
// import() — только в режиме-заглушке; в производственной сборке ветка
// вырезается и `yaml` в чанки не попадает.

import { ApiError } from '../client'
import type {
  EventConnectionState,
  EventsConnection,
  EventsHandlers,
  SbxApi,
} from '../client'
import type {
  BrowseResult,
  LibraryCreateRequest,
  LibraryOut,
  Operation,
  SbxEvent,
  Settings,
  SettingsPatch,
  SystemStatus,
  ValidateOut,
} from '../contracts'
import type { LibraryRef, LogLine } from '../contracts'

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
  return Promise.reject(
    new Error('mock: world is available only in mock mode'),
  )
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
    logging: { level: 'info', retentionDays: 14 },
    advancedMode: false,
    demo: false,
    onboarding: {},
  }
}

const cloneSettings = (settings: Settings): Settings => ({
  ...settings,
  libraries: (settings.libraries ?? []).map((library) => ({ ...library })),
  logging: { ...settings.logging },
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
    ['resolving image nginx-base:1.0 from template'],
    ['template digest: sha256:1f2a9c (recorded in fixtures)'],
    ['fetching base layers: 4 layers, 38 MB total'],
    ['layer 1/4: done'],
    ['layer 2/4: done'],
    ['layer 3/4: done'],
    ['layer 4/4: done'],
    ['apt-get update: 42 packages available'],
    ['apt-get install nginx: 1 package, 3 dependencies'],
    ['writing config: /etc/nginx/conf.d/default.conf'],
    ['smoke test: starting sandbox from snapshot'],
    ['smoke test: GET http://127.0.0.1:8080/healthz'],
    ['smoke test: status 200 in 0.11 s'],
    ['committing snapshot nginx-base:1.0'],
    ['operation finished: 4 steps logged, 0 warnings'],
  ]
  return entries.map(([text], index) =>
    makeLine(index + 1, iso(new Date(base + index * 4_000)), text),
  )
}

function buildFailedLog(startedAt: string): LogLine[] {
  const base = new Date(startedAt).getTime()
  const entries: Array<[string, LogLine['level']]> = [
    ['validating image alpine-tools:0.3', 'info'],
    ['parsing source: Dockerfile, 2 stages', 'info'],
    ['stage 1: base alpine:3.21', 'info'],
    ['stage 2: build tools', 'info'],
    ['RUN cargo build --release', 'info'],
    ['error: failed to select a version for `libc`', 'error'],
    ['  required by package `tools v0.3.0`', 'error'],
    ['  requirement `^0.2.171` not satisfiable', 'error'],
    ['candidate versions found which did not match: none', 'warning'],
    ['validation stopped: 1 error, 1 warning', 'error'],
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

function seedEntries(now: number): Map<string, MockEntry> {
  const store = new Map<string, MockEntry>()

  const okStarted = new Date(now - 120 * 60_000).toISOString()
  const ok: Operation = {
    id: 'img-nginx-build',
    type: 'image.build',
    status: 'succeeded',
    title: {
      code: 'op.title.image.build',
      params: { image: 'nginx-base:1.0' },
    },
    object: 'nginx-base:1.0',
    queueClass: 'build',
    createdAt: minutesAgo(125),
    startedAt: okStarted,
    finishedAt: at(okStarted, 58_000),
    steps: [
      {
        id: 'fetch',
        title: { code: 'op.step.fetch' },
        status: 'succeeded',
        detail: {},
        startedAt: okStarted,
        finishedAt: at(okStarted, 16_000),
      },
      {
        id: 'packages',
        title: { code: 'op.step.packages' },
        status: 'succeeded',
        detail: {},
        startedAt: at(okStarted, 16_000),
        finishedAt: at(okStarted, 41_000),
      },
      {
        id: 'config',
        title: { code: 'op.step.config' },
        status: 'succeeded',
        detail: {},
        startedAt: at(okStarted, 41_000),
        finishedAt: at(okStarted, 47_000),
      },
      {
        id: 'smoke',
        title: { code: 'op.step.smoke' },
        status: 'succeeded',
        detail: {},
        startedAt: at(okStarted, 47_000),
        finishedAt: at(okStarted, 58_000),
      },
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
    title: {
      code: 'op.title.image.validate',
      params: { image: 'alpine-tools:0.3' },
    },
    object: 'alpine-tools:0.3',
    queueClass: 'build',
    createdAt: minutesAgo(66),
    startedAt: failStarted,
    finishedAt: at(failStarted, 20_000),
    steps: [
      {
        id: 'parse',
        title: { code: 'op.step.parse' },
        status: 'succeeded',
        detail: {},
        startedAt: failStarted,
        finishedAt: at(failStarted, 6_000),
      },
      {
        id: 'inspect',
        title: { code: 'op.step.inspect' },
        status: 'failed',
        detail: {},
        startedAt: at(failStarted, 6_000),
        finishedAt: at(failStarted, 20_000),
      },
      {
        id: 'smoke',
        title: { code: 'op.step.smoke' },
        status: 'skipped',
        detail: {},
        startedAt: null,
        finishedAt: null,
      },
    ],
    progress: null,
    cancellable: false,
    logSize: 0,
    logLines: 0,
    error: {
      code: 'image.validate.cargoVersion',
      params: { image: 'alpine-tools:0.3', crate: 'libc' },
      technical:
        'cargo build failed: no matching libc version in locked registry index',
      details: [
        {
          file: 'Dockerfile',
          line: 12,
          column: 3,
          code: 'image.validate.badRequirement',
          params: { crate: 'libc', requirement: '^0.2.171' },
          hint: 'op.hint.relaxRequirement',
        },
      ],
      hints: ['op.hint.checkRegistry'],
    },
  }
  const failedLines = buildFailedLog(failStarted)
  failed.logLines = failedLines.length
  store.set(failed.id, { op: failed, lines: failedLines, streaming: false })

  const longStarted = new Date(now - 4 * 60_000).toISOString()
  const running: Operation = {
    id: 'lib-demo-assets-pull',
    type: 'library.pull',
    status: 'running',
    title: { code: 'op.title.library.pull', params: { source: 'demo-assets' } },
    object: 'demo-assets',
    queueClass: 'store:demo',
    createdAt: minutesAgo(4),
    startedAt: longStarted,
    finishedAt: null,
    steps: [
      {
        id: 'prepare',
        title: { code: 'op.step.prepare' },
        status: 'succeeded',
        detail: {},
        startedAt: longStarted,
        finishedAt: at(longStarted, 3_000),
      },
      {
        id: 'download',
        title: { code: 'op.step.download' },
        status: 'running',
        detail: {},
        startedAt: at(longStarted, 3_000),
        finishedAt: null,
      },
      {
        id: 'install',
        title: { code: 'op.step.install' },
        status: 'pending',
        detail: {},
        startedAt: null,
        finishedAt: null,
      },
      {
        id: 'verify',
        title: { code: 'op.step.verify' },
        status: 'pending',
        detail: {},
        startedAt: null,
        finishedAt: null,
      },
    ],
    progress: { done: 37, total: 216, unit: 'МБ', rate: 0.8 },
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

  setHandlers(handlers: EventsHandlers) {
    this.handlers = handlers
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

export function createMockApi(options: MockOptions = {}): SbxApi {
  const store = seedEntries(Date.now())
  for (const op of options.extraOperations ?? []) {
    const lines = options.extraLogs?.[op.id] ?? []
    store.set(op.id, { op: cloneOp(op), lines, streaming: false })
  }

  const status: SystemStatus = {
    version: '0.1.0',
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

  let connection: MockEventsConnection | null = null
  const ensureConnection = () => {
    if (!connection) {
      connection = new MockEventsConnection()
      options.onConnection?.(connection)
      startStreaming()
    }
    return connection
  }

  /** Поток «долгой» операции: строки журнала, прогресс, редкие предупреждения */
  const startStreaming = () => {
    const entry = store.get('lib-demo-assets-pull')
    if (!entry || !entry.streaming) return
    let tick = 0
    const timer = setInterval(() => {
      if (entry.op.status !== 'running' || !connection) {
        clearInterval(timer)
        return
      }
      tick += 1
      const progress = entry.op.progress
      const done = progress ? Math.min((progress.done ?? 0) + 1, 216) : 1
      if (progress) progress.done = done
      const slow = tick % 20 === 0
      const text = slow
        ? `slow chunk at ${done} MB: retry scheduled`
        : `pulling demo-assets: ${done} of 216 MB at 0.8 MB/s`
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
        connection.emit('op.updated', entry.op.id, cloneOp(entry.op))
      }
    }, STREAM_INTERVAL_MS)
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
    })

  return {
    mode: 'mock',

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
        throw libraryError(400, 'library.path_invalid', { path }, 'mock: empty path')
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
        throw libraryError(400, 'library.name_invalid', { name }, 'mock: empty name')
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
      }
    },

    async libraryFileSource(path: string) {
      return (await world()).mockFileSource(path)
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
          { name: '..', path: parent ?? path, kind: 'folder', hasManifest: false },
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
      return (await world()).mockSaveImage(
        id,
        document as Parameters<WorldModule['mockSaveImage']>[1],
        baseHash,
      )
    },

    async submitImageValidate(id: string) {
      return (await world()).mockSubmitValidate(id)
    },

    async submitImageRender(id: string) {
      return (await world()).mockSubmitRender(id)
    },

    async readImageRender(id: string) {
      return (await world()).mockReadRender(id)
    },

    async listOperations(limit = 50) {
      const all = [...store.values()].map((entry) => cloneOp(entry.op))
      all.sort((a, b) => {
        if (terminal(a) !== terminal(b)) return terminal(a) ? 1 : -1
        return (b.finishedAt ?? b.createdAt).localeCompare(
          a.finishedAt ?? a.createdAt,
        )
      })
      return all.slice(0, limit)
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
      const activeConnection = ensureConnection()
      entry.op.status = 'cancelling'
      entry.op.cancellable = false
      activeConnection.emit('op.updated', entry.op.id, cloneOp(entry.op))
      // Ядро даёт обработчику до 5 секунд; заглушка — 2 секунды
      setTimeout(() => {
        entry.op.status = 'interrupted'
        entry.op.finishedAt = iso(new Date())
        activeConnection.emit('op.updated', entry.op.id, cloneOp(entry.op))
      }, CANCEL_GRACE_MS)
      return cloneOp(entry.op)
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
