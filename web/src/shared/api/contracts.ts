// Контракты: модели API — из схемы OpenAPI ядра (schema.d.ts, gen:api),
// типы потока событий и журнала — здесь, потому что WebSocket и формат=text
// в схеме не описаны (10.6.5). Имена полей — контракт: не переименовывать.

import type { components } from './schema'

// ——— Модели ядра: алиасы над сгенерированными типами ————————————————

/** Сообщение из ядра: код и параметры для словаря интерфейса (10.9) */
export type MessageCode = components['schemas']['Localized']

/** Параметры сообщения: значения подставляются в перевод словарём */
export type Params = components['schemas']['Params']

export type OperationStatus = components['schemas']['OperationStatus']

export type StepStatus = components['schemas']['StepStatus']

export type OperationStep = components['schemas']['OperationStep']

/** Числа прогресса; `rate` — единиц в секунду */
export type OperationProgress = components['schemas']['Progress']

/** Одна подробность ошибки: где и что не так */
export type ErrorDetail = components['schemas']['Issue']

export type ErrorBody = components['schemas']['ErrorBody']

export type Operation = components['schemas']['Operation']

/** Список операций: в схеме ядро отдаёт `Record<string, Operation[]>` */
export interface OperationList {
  items: Operation[]
}

export type SbxInfo = components['schemas']['SbxInfo']

export type SystemStatus = components['schemas']['SystemStatus']

/** Настройки приложения (5.4); имена полей — camelCase */
export type Settings = components['schemas']['Settings']

/** Частичное обновление настроек: заданные поля применяются, прочие остаются */
export type SettingsPatch = components['schemas']['SettingsPatch']

/** Библиотека образов в списке настроек */
export type LibraryRef = components['schemas']['LibraryRef']

// ——— Журнал и события: в схеме OpenAPI их нет ————————————————————————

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

/** Список операций: в схеме ядро отдаёт `Record<string, Operation[]>` */
export type EventKind =
  'op.updated' | 'op.log' | 'library.changed' | 'system.status' | 'notify'

export interface NotifyData {
  level: 'info' | 'warning' | 'error'
  code: string
  params?: Record<string, string | number>
}

/**
 * Событие шины (10.6.5); `op` — идентификатор операции для событий операции.
 * В ядре — EventEnvelope; `data` приходит как объект-параметры, получатель
 * сужает тип по `kind`.
 */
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
