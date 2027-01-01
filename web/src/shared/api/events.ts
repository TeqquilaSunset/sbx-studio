// Поток событий: мост между WebSocket-соединением и состоянием интерфейса.
// op.updated — запись операции в кеш запросов; op.log — рассылка подписчикам
// журнала; library.changed — инвалидация ['library']; sandboxes.changed,
// templates.changed, secrets.changed — инвалидация соответствующих списков;
// sandbox.updated — шина песочниц; store.catalog_progress — шина хода
// чтения каталога хранилища. Здесь же — хранилище состояния
// соединения для баннера «ядро перезапускается» (6.7).

import type { QueryClient } from '@tanstack/react-query'

import type { EventConnectionState, EventsConnection, SbxApi } from './client'
import type {
  ApprovalUpdatedData,
  DaemonLogEventData,
  LoginEventData,
  Operation,
  SandboxSummary,
  SandboxUpdatedData,
  SbxEvent,
  StoreCatalogProgressData,
  LogLine,
} from './contracts'
import { isTerminalOperationStatus, mergeOperation } from './operations'

export const queryKeys = {
  auth: ['auth'] as const,
  status: ['system', 'status'] as const,
  settings: ['settings'] as const,
  operations: ['operations', 'list'] as const,
  operation: (id: string) => ['operations', 'detail', id] as const,
  login: ['login'] as const,
  sandboxes: ['sandboxes', 'list'] as const,
  sandbox: (name: string) => ['sandboxes', 'detail', name] as const,
  sandboxPorts: (name: string) => ['sandboxes', 'ports', name] as const,
  sandboxDir: (name: string, path: string) =>
    ['sandboxes', 'files', name, path] as const,
  sandboxAgentLog: (name: string, limit: number) =>
    ['sandboxes', 'agent-log', name, limit] as const,
  profiles: ['profiles', 'list'] as const,
  profileDetails: ['profiles', 'detail'] as const,
  profile: (id: string) => ['profiles', 'detail', id] as const,
  // --- пакет 3.2: входящие разрешения ---
  approvals: ['network', 'approvals'] as const,
}

export type LogListener = (line: LogLine) => void
export type ResyncListener = () => void
export type LoginEventListener = (event: LoginEventData) => void
export type DaemonLogEventListener = (event: DaemonLogEventData) => void

export type SandboxUpdatedListener = (sandboxes: SandboxSummary[]) => void
export type StoreCatalogProgressListener = (
  event: StoreCatalogProgressData,
) => void

/** Шина событий песочниц: полный список из события `sandbox.updated` */
export class SandboxEventBus {
  private listeners = new Set<SandboxUpdatedListener>()

  subscribe(listener: SandboxUpdatedListener): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  publish(sandboxes: SandboxSummary[]) {
    this.listeners.forEach((listener) => listener(sandboxes))
  }
}

/** Шина событий входа: вывод терминала и смена состояния сессии (тема `login`) */
export class LoginEventBus {
  private listeners = new Set<LoginEventListener>()

  subscribe(listener: LoginEventListener): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  publish(event: LoginEventData) {
    this.listeners.forEach((listener) => listener(event))
  }
}

/** Шина новых строк журнала демона (тема `daemon.log`, FR-DIA-03) */
export class DaemonLogEventBus {
  private listeners = new Set<DaemonLogEventListener>()

  subscribe(listener: DaemonLogEventListener): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  publish(event: DaemonLogEventData) {
    this.listeners.forEach((listener) => listener(event))
  }
}

/** Шина строк журнала и сигналов перечитывания — между событиями и просмотром */
export class OperationLogBus {
  private logListeners = new Map<string, Set<LogListener>>()
  private resyncListeners = new Set<ResyncListener>()

  subscribeLog(operationId: string, listener: LogListener): () => void {
    let set = this.logListeners.get(operationId)
    if (!set) {
      set = new Set()
      this.logListeners.set(operationId, set)
    }
    set.add(listener)
    return () => {
      set?.delete(listener)
      if (set && set.size === 0) this.logListeners.delete(operationId)
    }
  }

  subscribeResync(listener: ResyncListener): () => void {
    this.resyncListeners.add(listener)
    return () => this.resyncListeners.delete(listener)
  }

  publishLog(operationId: string, line: LogLine) {
    this.logListeners.get(operationId)?.forEach((listener) => listener(line))
  }

  publishResync() {
    this.resyncListeners.forEach((listener) => listener())
  }
}

/** Шина хода чтения каталога хранилища (тема `store.catalog_progress`, T-3.13.19) */
export class StoreCatalogProgressBus {
  private listeners = new Set<StoreCatalogProgressListener>()

  subscribe(listener: StoreCatalogProgressListener): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  publish(event: StoreCatalogProgressData) {
    this.listeners.forEach((listener) => listener(event))
  }
}

/** Хранилище состояния соединения — внешнее хранилище для useSyncExternalStore */
export class ConnectionStore {
  private everConnected = false
  /** Снимок хранится одним объектом: getSnapshot возвращает ту же ссылку,
   * пока состояние не изменилось (требование useSyncExternalStore) */
  private snapshot: { state: EventConnectionState; everConnected: boolean } = {
    state: 'connecting',
    everConnected: false,
  }
  private listeners = new Set<() => void>()

  getState = (): { state: EventConnectionState; everConnected: boolean } =>
    this.snapshot

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  private set(state: EventConnectionState) {
    if (state === 'open') this.everConnected = true
    if (
      this.snapshot.state !== state ||
      this.snapshot.everConnected !== this.everConnected
    ) {
      this.snapshot = { state, everConnected: this.everConnected }
      this.listeners.forEach((listener) => listener())
    }
  }

  mark(state: EventConnectionState) {
    this.set(state)
  }
}

export interface EventBridge {
  connection: EventsConnection
  logBus: OperationLogBus
  loginBus: LoginEventBus
  daemonLogBus: DaemonLogEventBus
  sandboxBus: SandboxEventBus
  catalogProgressBus: StoreCatalogProgressBus
  connectionStore: ConnectionStore
  /** Последний полученный seq — для переподключения с `since` */
  getLastSeq(): number | null
  close(): void
}

/**
 * Запись операции в кеш — единственная точка для событий и ответов запросов.
 * Состояние откатывается только вперёд (см. mergeOperation).
 */
export function applyOperation(
  queryClient: QueryClient,
  operation: Operation,
): void {
  const merge = (previous: Operation | undefined) =>
    mergeOperation(previous, operation)
  queryClient.setQueryData<Operation>(queryKeys.operation(operation.id), merge)
  const list = queryClient.getQueryData<Operation[]>(queryKeys.operations)
  if (!list) return
  const index = list.findIndex((item) => item.id === operation.id)
  const next =
    index === -1
      ? [operation, ...list]
      : list.map((item) => (item.id === operation.id ? merge(item) : item))
  queryClient.setQueryData(queryKeys.operations, next)
}

/** Подключает поток событий к кешу запросов и шинам; возвращает мост */
export function wireEvents(api: SbxApi, queryClient: QueryClient): EventBridge {
  const logBus = new OperationLogBus()
  const loginBus = new LoginEventBus()
  const daemonLogBus = new DaemonLogEventBus()
  const sandboxBus = new SandboxEventBus()
  const catalogProgressBus = new StoreCatalogProgressBus()
  const connectionStore = new ConnectionStore()
  const connection = api.connectEvents()

  connection.setHandlers({
    onEvent(event: SbxEvent) {
      switch (event.kind) {
        case 'op.updated': {
          // Ядро публикует операцию в конверте: data = {operation: Operation}
          const payload = event.data as { operation?: Operation }
          if (payload && typeof payload === 'object' && payload.operation) {
            applyOperation(queryClient, payload.operation)
            // Операции с демоном (T-3.6.1) меняют здоровье и статус: после
            // завершения «Доктор» и баннер окружения перечитываются, даже
            // если действие запускали не с этого экрана
            const operation = payload.operation
            const status = operation.status
            if (
              operation.type.startsWith('system.daemon.') &&
              isTerminalOperationStatus(status)
            ) {
              void queryClient.invalidateQueries({
                queryKey: ['diagnostics'],
              })
              void queryClient.invalidateQueries({
                queryKey: queryKeys.status,
              })
            }
            // --- пакет 3.6: настройки sbx ---
            // Изменение и сброс настройки меняют таблицу настроек и строки
            // «Доктора» (telemetry, proxy): после завершения операции они
            // перечитываются, даже если её запустили не с этого экрана
            if (
              (operation.type === 'settings.apply' ||
                operation.type === 'settings.unset') &&
              isTerminalOperationStatus(status)
            ) {
              void queryClient.invalidateQueries({
                queryKey: ['sbx-settings'],
              })
              void queryClient.invalidateQueries({
                queryKey: ['diagnostics'],
              })
            }
            // --- пакет 3.6: место, скорость, журнал, архив ---
            // Очистка меняет занятое место, образы и список песочниц;
            // смена уровня журнала — уровни и «Доктора»
            if (
              (operation.type === 'system.disk_cleanup' ||
                operation.type === 'system.log_level') &&
              isTerminalOperationStatus(status)
            ) {
              void queryClient.invalidateQueries({
                queryKey: ['diagnostics'],
              })
              if (operation.type === 'system.disk_cleanup') {
                void queryClient.invalidateQueries({
                  queryKey: queryKeys.sandboxes,
                })
                void queryClient.invalidateQueries({
                  queryKey: ['diagnostics', 'disk'],
                })
              } else {
                void queryClient.invalidateQueries({
                  queryKey: ['diagnostics', 'log-level'],
                })
              }
            }
            // --- пакет 3.6: обслуживание ---
            // Выход, обновление и сброс меняют то, что живёт в sbx: после
            // завершения открытые экраны перечитывают свои запросы, даже
            // если действие запускали не с этого экрана
            if (
              (operation.type === 'system.logout' ||
                operation.type === 'system.update' ||
                operation.type === 'system.reset') &&
              isTerminalOperationStatus(status)
            ) {
              void queryClient.invalidateQueries({
                queryKey: ['diagnostics'],
              })
              void queryClient.invalidateQueries({
                queryKey: queryKeys.status,
              })
              if (
                operation.type === 'system.logout' ||
                operation.type === 'system.reset'
              ) {
                // Вход отозван и песочницы остановлены
                void queryClient.invalidateQueries({
                  queryKey: queryKeys.sandboxes,
                })
                void queryClient.invalidateQueries({
                  queryKey: queryKeys.login,
                })
              }
              if (operation.type === 'system.reset') {
                // Сброс убирает шаблоны, ключи и отметки шагов мастера
                void queryClient.invalidateQueries({
                  queryKey: ['distribution', 'templates'],
                })
                void queryClient.invalidateQueries({
                  queryKey: ['environment', 'secrets'],
                })
                void queryClient.invalidateQueries({
                  queryKey: ['onboarding'],
                })
              }
            }
            // --- пакет 3.8: ключи и провайдеры ---
            // Запись, импорт и OAuth ключа меняют список ключей и пометку
            // «ключ задан» у провайдеров: после завершения оба раздела
            // перечитываются, даже если действие запустили не с этого экрана
            if (
              (operation.type === 'secret.set' ||
                operation.type === 'secret.import' ||
                operation.type === 'secret.oauth') &&
              isTerminalOperationStatus(status)
            ) {
              void queryClient.invalidateQueries({
                queryKey: ['environment', 'secrets'],
              })
              void queryClient.invalidateQueries({
                queryKey: ['environment', 'providers'],
              })
              // Список и карточки провайдеров живут под префиксом
              // ['library', 'providers']: без перечитывания не обновится
              // «ключ записан» после записи ключа
              void queryClient.invalidateQueries({
                queryKey: ['library', 'providers'],
              })
            }
            // --- пакет 3.7: MCP-серверы ---
            // Регистрация, удаление, авторизация и подключение меняют список,
            // карточки и состояния авторизации: после завершения они
            // перечитываются, даже если операцию запустили не с экрана MCP;
            // load/unload ещё меняют карточку песочницы
            if (
              (operation.type === 'mcp.add' ||
                operation.type === 'mcp.remove' ||
                operation.type === 'mcp.auth' ||
                operation.type === 'mcp.auth_remove' ||
                operation.type === 'mcp.load' ||
                operation.type === 'mcp.unload') &&
              isTerminalOperationStatus(status)
            ) {
              void queryClient.invalidateQueries({ queryKey: ['mcp'] })
              if (
                operation.type === 'mcp.load' ||
                operation.type === 'mcp.unload'
              ) {
                const sandbox = operation.title?.params?.sandbox
                void queryClient.invalidateQueries({
                  queryKey: queryKeys.sandboxes,
                })
                if (typeof sandbox === 'string' && sandbox !== '') {
                  void queryClient.invalidateQueries({
                    queryKey: queryKeys.sandbox(sandbox),
                  })
                }
              }
            }
            // --- пакет 3.2: входящие разрешения ---
            // Ответ на запрос (`policy.approval`) меняет список ожидающих:
            // после завершения он перечитывается, даже если ответ запускали
            // не с этого экрана
            if (
              operation.type === 'policy.approval' &&
              isTerminalOperationStatus(status)
            ) {
              void queryClient.invalidateQueries({
                queryKey: queryKeys.approvals,
              })
            }
            // --- пакет 3.2: сеть ---
            // Смена режима (policy.init) и применение правил (policy.refresh)
            // меняют режим политики, правила и журнал; policy.init идёт через
            // сброс с перезапуском демона — состояние окружения перечитывается,
            // как после system.reset
            if (
              (operation.type === 'policy.init' ||
                operation.type === 'policy.refresh') &&
              isTerminalOperationStatus(status)
            ) {
              void queryClient.invalidateQueries({ queryKey: ['network'] })
              if (operation.type === 'policy.init') {
                void queryClient.invalidateQueries({
                  queryKey: queryKeys.status,
                })
                void queryClient.invalidateQueries({
                  queryKey: ['diagnostics'],
                })
                // Демон перезапускается вместе с работающими песочницами
                void queryClient.invalidateQueries({
                  queryKey: queryKeys.sandboxes,
                })
              }
            }
            // --- пакет 3.13: хранилища ---
            // Публикация и импорт выпуска меняют записи публикаций, каталог
            // и счётчик выпусков у хранилища: после завершения они
            // перечитываются, даже если диалог уже закрыт
            if (
              (operation.type === 'store.publish' ||
                operation.type === 'store.fetch') &&
              isTerminalOperationStatus(status)
            ) {
              void queryClient.invalidateQueries({
                queryKey: ['publications'],
              })
              void queryClient.invalidateQueries({ queryKey: ['stores'] })
              void queryClient.invalidateQueries({ queryKey: ['library'] })
            }
            // --- пакет 3.14: профиль компании (T-3.14.16) ---
            // Применение профиля меняет настройки sbx и приложения,
            // предпросмотр, сертификаты и провайдеров: после завершения
            // зависимые экраны и «Доктор» перечитываются, даже если операцию
            // запустили с другого экрана
            if (
              operation.type === 'company.apply' &&
              isTerminalOperationStatus(status)
            ) {
              void queryClient.invalidateQueries({ queryKey: ['company'] })
              void queryClient.invalidateQueries({ queryKey: ['diagnostics'] })
              void queryClient.invalidateQueries({
                queryKey: queryKeys.settings,
              })
              void queryClient.invalidateQueries({ queryKey: ['stores'] })
              void queryClient.invalidateQueries({ queryKey: ['library'] })
              void queryClient.invalidateQueries({ queryKey: ['sbx-settings'] })
              void queryClient.invalidateQueries({
                queryKey: ['certificates'],
              })
              void queryClient.invalidateQueries({ queryKey: ['providers'] })
            }
          }
          break
        }
        case 'op.log': {
          if (typeof event.op === 'string') {
            // Ядро шлёт пакет строк в `data.lines` без `ts` (время есть в
            // конверте события): без подстановки журнал не форматирует отметку
            const payload = event.data as { lines?: unknown } | null
            if (
              payload &&
              typeof payload === 'object' &&
              Array.isArray(payload.lines)
            ) {
              const fallbackTs =
                typeof event.ts === 'string' && event.ts !== ''
                  ? event.ts
                  : new Date().toISOString()
              for (const item of payload.lines) {
                if (item && typeof item === 'object') {
                  const line = item as Partial<LogLine>
                  logBus.publishLog(event.op, {
                    ...(line as LogLine),
                    ts:
                      typeof line.ts === 'string' && line.ts !== ''
                        ? line.ts
                        : fallbackTs,
                  })
                }
              }
            }
          }
          break
        }
        case 'library.changed': {
          void queryClient.invalidateQueries({ queryKey: ['library'] })
          break
        }
        case 'sandboxes.changed': {
          // Массовое изменение песочниц (очистка места, выход, сброс):
          // перечитываются список, карточки и порты
          void queryClient.invalidateQueries({ queryKey: ['sandboxes'] })
          break
        }
        case 'templates.changed': {
          // Шаблоны и раздача (шаблоны, тары, статус выпуска)
          void queryClient.invalidateQueries({ queryKey: ['distribution'] })
          break
        }
        case 'secrets.changed': {
          // Ключи и пометка «ключ задан» у провайдеров
          void queryClient.invalidateQueries({
            queryKey: ['environment', 'secrets'],
          })
          void queryClient.invalidateQueries({
            queryKey: ['environment', 'providers'],
          })
          void queryClient.invalidateQueries({
            queryKey: ['library', 'providers'],
          })
          break
        }
        case 'sandbox.updated': {
          // Ядро публикует полный список песочниц: data = {sandboxes: SandboxSummary[]}
          const payload = event.data as Partial<SandboxUpdatedData> | null
          if (
            payload &&
            typeof payload === 'object' &&
            Array.isArray(payload.sandboxes)
          ) {
            sandboxBus.publish(payload.sandboxes)
          }
          break
        }
        case 'login': {
          const payload = event.data as Partial<LoginEventData> | null
          if (payload && typeof payload === 'object' && payload.session) {
            loginBus.publish(payload as LoginEventData)
          }
          break
        }
        case 'daemon.log': {
          // Ядро публикует новые строки: data = {lines: [{n, text}]}
          const payload = event.data as Partial<DaemonLogEventData> | null
          if (
            payload &&
            typeof payload === 'object' &&
            Array.isArray(payload.lines)
          ) {
            daemonLogBus.publish({ lines: payload.lines })
          }
          break
        }
        case 'approval.updated': {
          // --- пакет 3.2: входящие разрешения ---
          // Ядро публикует весь список на каждой выборке (опрос раз в 5 с):
          // data = {approvals: ApprovalView[]}; список кладётся в кеш напрямую
          const payload = event.data as Partial<ApprovalUpdatedData> | null
          if (
            payload &&
            typeof payload === 'object' &&
            Array.isArray(payload.approvals)
          ) {
            queryClient.setQueryData(queryKeys.approvals, payload.approvals)
          }
          break
        }
        case 'store.catalog_progress': {
          // Ход чтения каталога хранилища (T-3.13.19):
          // data = {store, repositories, total}; total — null, если неизвестно
          const payload = event.data as Partial<StoreCatalogProgressData> | null
          if (
            payload &&
            typeof payload === 'object' &&
            typeof payload.store === 'string' &&
            typeof payload.repositories === 'number' &&
            (payload.total === null || typeof payload.total === 'number')
          ) {
            catalogProgressBus.publish({
              store: payload.store,
              repositories: payload.repositories,
              total: payload.total ?? null,
            })
          }
          break
        }
        case 'pty.changed': {
          // --- пакет 3.3: встроенный терминал ---
          // Ядро публикует открытие, завершение и закрытие сеанса:
          // data = {sessionId, sandbox, session, state}; список сеансов
          // песочницы перечитывается, даже если его смотрели не с этой вкладки
          const payload = event.data as Partial<{ sandbox: string }> | null
          if (
            payload &&
            typeof payload === 'object' &&
            typeof payload.sandbox === 'string' &&
            payload.sandbox !== ''
          ) {
            void queryClient.invalidateQueries({
              queryKey: ['pty', payload.sandbox],
            })
          } else {
            void queryClient.invalidateQueries({ queryKey: ['pty'] })
          }
          break
        }
      }
    },
    onReset() {
      // Буфер сервера не покрывает разрыв: перечитываем состояние и журналы
      void queryClient.invalidateQueries({ queryKey: ['operations'] })
      void queryClient.invalidateQueries({ queryKey: queryKeys.status })
      void queryClient.invalidateQueries({ queryKey: queryKeys.login })
      void queryClient.invalidateQueries({ queryKey: ['sandboxes'] })
      // Библиотека и образы могли измениться вне приложения за разрыв
      void queryClient.invalidateQueries({ queryKey: ['library'] })
      // --- пакет 3.2: список запросов тоже перечитывается ---
      void queryClient.invalidateQueries({ queryKey: queryKeys.approvals })
      logBus.publishResync()
    },
    onStateChange(state) {
      connectionStore.mark(state)
    },
  })

  connection.connect()

  return {
    connection,
    logBus,
    loginBus,
    daemonLogBus,
    sandboxBus,
    catalogProgressBus,
    connectionStore,
    getLastSeq: () => connection.getLastSeq(),
    close: () => connection.close(),
  }
}
