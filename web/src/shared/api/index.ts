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
  BuildAsset,
  BuildReport,
  CertInfo,
  CertificateDetail,
  CertificateImportRequest,
  CertificateUsage,
  CertificateView,
  CheckResult,
  SandboxCertificate,
  SandboxCertificateRequest,
  SandboxCertificates,
  TlsCheckRequest,
  TarPassport,
  TarView,
  TemplateImportBody,
  TemplateRemoveBody,
  TemplateView,
  BrowseResult,
  Catalog,
  CurrentLibraryOut,
  DocumentEnvelope,
  DocumentPutRequest,
  DaemonLogEventData,
  DocumentSummary,
  EnvEntry,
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
  PasswordInfo,
  PasswordSource,
  PasswordValue,
  Profile,
  ProfileRequest,
  ProfileView,
  ProviderModelView,
  ProviderSwitchRequest,
  ProviderView,
  SandboxProvider,
  Params,
  ReleaseEntry,
  RenderManifest,
  RenderManifestAsset,
  RenderManifestInputs,
  PortCheck,
  PortMapping,
  PreflightReport,
  SandboxCreateRequest,
  SandboxEnv,
  SandboxInfo,
  SandboxPortRequest,
  SandboxRemoveRequest,
  SandboxState,
  SandboxSummary,
  SandboxDirEntry,
  SandboxDirListing,
  TerminalOpened,
  TerminalSession,
  AgentLog,
  SandboxUpdatedData,
  SbxEvent,
  SbxInfo,
  SecretRemoveRequest,
  SecretSetInput,
  SecretSetRequest,
  SecretsView,
  ServiceSecretView,
  CustomSecretView,
  Settings,
  SettingsPatch,
  SourceFile,
  StepStatus,
  SystemStatus,
  ToolEntry,
  ValidateOut,
  VersionKind,
  VolumeView,
  WsClientMessage,
  WsServerMessage,
} from './contracts'
export type { paths } from './schema'
export {
  applyOperation,
  ConnectionStore,
  DaemonLogEventBus,
  LoginEventBus,
  OperationLogBus,
  SandboxEventBus,
  queryKeys,
  wireEvents,
  type EventBridge,
  type DaemonLogEventListener,
  type LogListener,
  type LoginEventListener,
  type ResyncListener,
  type SandboxUpdatedListener,
} from './events'
export type { LoginApi } from './domains/login'
export type {
  LogEntry,
  NetworkLogQuery,
  NetworkRulesApi,
  RuleCreateRequest,
  RuleSource,
  RuleView,
  GlobalPolicyView,
  HostEntry,
  HostSource,
  PolicyLogView,
} from './domains/network-rules'
export type { CertificatesApi } from './domains/certificates'
export type { DistributionApi } from './domains/distribution'
export type { EnvironmentApi } from './domains/environment'
export type { PipelineApi } from './domains/pipeline'
export type { ProfilesApi } from './domains/profiles'
export type { ProvidersApi } from './domains/providers'
export type { SandboxesApi } from './domains/sandboxes'
export type { SecretsApi } from './domains/secrets'
export type { VolumesApi } from './domains/volumes'
export {
  mergeOperation,
  mergeOperationLists,
  shareOperation,
  shareOperations,
} from './operations'
export { restoreSessionFromHash, ticketFromHash } from './session'
