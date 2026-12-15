// Точка входа клиента API. Режим-заглушка включается только на уровне
// клиента (VITE_API_MODE=mock при сборке); в компонентах режимных веток нет.
// Мир-заглушки (yaml) подключается ленивым import() внутри mock-api.

import { createHttpApi } from './client'
import { createMockApi } from './mock/mock-api'
import type { SbxApi } from './client'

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
  AgentEntry,
  BrowseEntry,
  BrowseResult,
  Catalog,
  CurrentLibraryOut,
  DocumentEnvelope,
  DocumentPutRequest,
  DocumentSummary,
  ErrorBody,
  ErrorDetail,
  EventKind,
  FileNode,
  Issue,
  LibraryCreateRequest,
  LibraryOut,
  LibraryRef,
  LoginEventData,
  LoginInputBody,
  LoginResizeBody,
  LoginSessionInfo,
  LoginStatus,
  LogLine,
  LogPage,
  LogStream,
  LogLevel,
  MessageCode,
  NotifyData,
  OnboardingState,
  OnboardingStepState,
  OnboardingStepStatus,
  OnboardingStepView,
  OnboardingView,
  Operation,
  OperationList,
  OperationProgress,
  OperationStatus,
  OperationStep,
  Params,
  ReleaseEntry,
  RenderManifest,
  RenderManifestAsset,
  RenderManifestInputs,
  SbxEvent,
  SbxInfo,
  Settings,
  SettingsPatch,
  SourceFile,
  StepStatus,
  SystemStatus,
  ToolEntry,
  ValidateOut,
  VersionKind,
  WsClientMessage,
  WsServerMessage,
} from './contracts'
export type { paths } from './schema'
export {
  applyOperation,
  ConnectionStore,
  LoginEventBus,
  OperationLogBus,
  queryKeys,
  wireEvents,
  type EventBridge,
  type LogListener,
  type LoginEventListener,
  type ResyncListener,
} from './events'
export type { LoginApi } from './domains/login'
export {
  mergeOperation,
  mergeOperationLists,
  shareOperation,
  shareOperations,
} from './operations'
export { restoreSessionFromHash, ticketFromHash } from './session'
