// Точка входа клиента API. Режим-заглушка включается только на уровне
// клиента (VITE_API_MODE=mock при сборке); в компонентах режимных веток нет.

import { createHttpApi, type SbxApi } from './client'
import { createMockApi } from './mock/mock-api'

export const api: SbxApi =
  import.meta.env.VITE_API_MODE === 'mock' ? createMockApi() : createHttpApi()

export { ApiError, createEventsConnection, createHttpApi } from './client'
export type {
  EventConnectionState,
  EventsConnection,
  EventsHandlers,
  SbxApi,
} from './client'
export type {
  ErrorBody,
  EventKind,
  LogLine,
  LogPage,
  LogStream,
  LogLevel,
  MessageCode,
  NotifyData,
  Operation,
  OperationList,
  OperationProgress,
  OperationStatus,
  OperationStep,
  SbxEvent,
  SbxInfo,
  StepStatus,
  SystemStatus,
  WsClientMessage,
  WsServerMessage,
} from './contracts'
export type { ApiPaths } from './paths'
export {
  ConnectionStore,
  OperationLogBus,
  queryKeys,
  wireEvents,
  type EventBridge,
  type LogListener,
  type ResyncListener,
} from './events'
export { restoreSessionFromHash, ticketFromHash } from './session'
