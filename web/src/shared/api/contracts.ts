// Контракты ядра (разделы 10.6 и 10.9 технического дизайна). Пока OpenAPI-схема
// не генерируется ядром, типы описаны вручную; позже они будут сверены со схемой.

/** Сообщение из ядра: код и параметры для словаря интерфейса (10.9) */
export interface MessageCode {
  code: string
  params?: Record<string, string | number>
}

export type OperationStatus =
  'queued' | 'running' | 'cancelling' | 'succeeded' | 'failed' | 'interrupted'

export type StepStatus =
  'pending' | 'running' | 'succeeded' | 'failed' | 'skipped'

export interface OperationStep {
  id: string
  title: MessageCode
  status: StepStatus
  detail: string | null
  startedAt: string | null
  finishedAt: string | null
}

export interface OperationProgress {
  done: number
  total: number
  unit: string
  rate: number | null
}

export interface ErrorDetail {
  file?: string
  key?: string
  line?: number
  column?: number
  code: string
  params?: Record<string, string | number>
  hint?: string
}

export interface ErrorBody {
  code: string
  params?: Record<string, string | number>
  /** Технический текст на английском — для журналов, пользователю не показывается */
  technical: string
  details: ErrorDetail[]
  /** Коды подсказок — переводятся словарём интерфейса */
  hints: string[]
}

export interface Operation {
  id: string
  type: string
  status: OperationStatus
  title: MessageCode
  object: string | null
  queueClass: string | null
  /** UTC, ISO 8601 с миллисекундами */
  createdAt: string
  startedAt: string | null
  finishedAt: string | null
  steps: OperationStep[]
  progress: OperationProgress | null
  cancellable: boolean
  logSize: number
  logLines: number
  error: ErrorBody | null
}

export interface OperationList {
  items: Operation[]
}

export type LogStream = 'stdout' | 'stderr' | 'core'

export type LogLevel = 'debug' | 'info' | 'warning' | 'error'

export interface LogLine {
  line: number
  ts: string
  stream: LogStream
  level: LogLevel
  text: string
}

/** `next` — с какой строки читать дальше; 0 — журнал кончился */
export interface LogPage {
  lines: LogLine[]
  next: number
}

export interface SbxInfo {
  clientVersion: string
  serverVersion: string
  daemonState: string
}

export interface SystemStatus {
  version: string
  demo: boolean
  pid: number
  port: number
  startedAt: string
  sbx: SbxInfo | null
  warning: MessageCode | null
  devOrigin: boolean
}

export type EventKind =
  'op.updated' | 'op.log' | 'library.changed' | 'system.status' | 'notify'

export interface NotifyData {
  level: 'info' | 'warning' | 'error'
  code: string
  params?: Record<string, string | number>
}

/** Событие шины (10.6.5); `op` — идентификатор операции для событий операции */
export interface SbxEvent {
  seq: number
  ts: string
  kind: EventKind
  op?: string
  data: unknown
}

/** Сообщения управления протокола WebSocket */
export type WsServerMessage =
  { type: 'pong' } | { type: 'reset'; data: { from: number } } | SbxEvent

export interface WsClientMessage {
  type: 'subscribe' | 'unsubscribe' | 'ping'
  topics?: string[]
}
