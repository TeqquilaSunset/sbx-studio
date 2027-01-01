// Домен хранилищ образов (T-3.1.1, T-3.1.11, T-3.1.12, FR-REG-01…07/09/12):
// список подключений, документ `stores/<id>.yaml`, сохранение с хешем основы
// и необязательным ключом реестра, удаление подключения, проверка соединения
// операцией `store.check`, каталог выпусков, импорт (`store.fetch`),
// публикация (`store.publish`), предпросмотр паспорта и состояние публикаций.
// Один интерфейс — две реализации: HTTP поверх типизированного клиента ядра
// и режим-заглушка с демо-хранилищами в памяти.

import type { Client } from 'openapi-fetch'

import { ApiError } from '../errors'
import type {
  CatalogItem,
  CatalogLaunchBody,
  CompanyApplyPreview,
  CompanyChange,
  CompanyProfileSummary,
  DocumentEnvelope,
  Operation,
  PublicationView,
  ReleasePassport,
  StoreAuthMethod,
  StoreCatalog,
  StoreDocument,
  StoreFetchBody,
  StoreFileType,
  StoreKind,
  StorePublishBody,
  StorePublishPreview,
  StorePutRequest,
  StoreReleasePassport,
  StoreSummary,
  StoreUseBody,
  StoreUseResult,
} from '../contracts'
import {
  immediateMockOperation,
  type MockOperationRunner,
  type MockOperationSpec,
  type MockOperationStepSpec,
} from '../mock/mock-operation'
import type { paths } from '../schema'

export type {
  CatalogItem,
  CatalogLaunchBody,
  CompanyApplyPreview,
  CompanyChange,
  CompanyProfileSummary,
  DocumentEnvelope,
  Operation,
  PublicationView,
  ReleasePassport,
  StoreAuth,
  StoreAuthMethod,
  StoreCatalog,
  StoreDocument,
  StoreFetchBody,
  StoreFile,
  StoreFileType,
  StoreKind,
  StorePublishBody,
  StorePublishPreview,
  StorePutRequest,
  StoreReleasePassport,
  StoreSummary,
  StoreUseBody,
  StoreUseResult,
} from '../contracts'

/** Поверхность домена: её реализуют HTTP-клиент и режим-заглушка */
export interface StoresApi {
  /** Список подключений текущей библиотеки (GET /stores) */
  listStores(): Promise<StoreSummary[]>
  /** Документ хранилища с хешем; неизвестный — 404 store.not_found */
  getStore(id: string): Promise<DocumentEnvelope>
  /** Сохранить документ; secret — только значение ключа, не в файл */
  saveStore(
    id: string,
    document: object,
    baseHash?: string,
    secret?: string,
  ): Promise<DocumentEnvelope>
  /** Удалить подключение; файлы в самом хранилище не трогаются */
  deleteStore(id: string): Promise<void>
  /** Проверить соединение по шагам: 202 и операция `store.check` */
  checkStore(id: string): Promise<Operation>
  /** Каталог выпусков хранилища (GET /stores/{id}/catalog, FR-REG-05) */
  catalog(storeId: string): Promise<StoreCatalog>
  /** Паспорт выпуска до импорта (GET /stores/{id}/catalog/passport, T-3.13.89) */
  releasePassport(
    storeId: string,
    image: string,
    version: string,
  ): Promise<StoreReleasePassport>
  /** Импортировать выпуск операцией `store.fetch` (FR-REG-07) */
  fetchFromStore(storeId: string, body: StoreFetchBody): Promise<Operation>
  /** Создать образ по выпуску без загрузки тара (POST /stores/{id}/use, T-3.13.89) */
  useRelease(storeId: string, body: StoreUseBody): Promise<StoreUseResult>
  /** Запустить выпуск из каталога одной операцией (POST /catalog/launch, FR-REG-15) */
  launchCatalogRelease(body: CatalogLaunchBody): Promise<Operation>
  /** Опубликовать выпуск операцией `store.publish` (FR-REG-06) */
  publishToStore(storeId: string, body: StorePublishBody): Promise<Operation>
  /** Предпросмотр паспорта публикации (GET /stores/{id}/publish-preview) */
  publishPreview(
    storeId: string,
    image: string,
    version?: string,
  ): Promise<StorePublishPreview>
  /** Состояние публикаций; фильтры — образ и хранилище (GET /publications) */
  publications(image?: string, store?: string): Promise<PublicationView[]>
  /** Сведения о профиле компании в хранилище (GET .../company-profile, FR-REG-14) */
  getCompanyProfile(storeId: string): Promise<CompanyProfileSummary>
  /** Предпросмотр «что изменится» профиля компании (GET .../company-profile/preview) */
  getCompanyProfilePreview(storeId: string): Promise<CompanyApplyPreview>
  /** Применить профиль компании операцией `company.apply` (POST .../company-profile/apply) */
  applyCompanyProfile(storeId: string): Promise<Operation>
}

export interface StoresHttpDeps {
  client: Client<paths>
  unwrap: <T>(
    call: () => Promise<{
      data?: unknown
      error?: unknown
      response: Response
    }>,
  ) => Promise<T>
}

const REQUEST_INIT = { credentials: 'same-origin' } as const

type RawCall = (
  path: string,
  init?: {
    credentials?: RequestCredentials
    body?: unknown
    params?: {
      path?: Record<string, string>
      query?: Record<string, unknown>
    }
  },
) => Promise<{ data?: unknown; error?: unknown; response: Response }>

/** HTTP-реализация домена поверх типизированного клиента ядра */
export function createHttpStoresApi({
  client,
  unwrap,
}: StoresHttpDeps): StoresApi {
  // Маршруты каталога, импорта и публикации появятся в сгенерированной схеме
  // позже (10.38): до этого клиент openapi-fetch вызывается с ослабленной
  // типизацией пути; после регенерации обёртка уходит.
  const get = client.GET as unknown as RawCall
  const post = client.POST as unknown as RawCall

  return {
    listStores() {
      return unwrap<StoreSummary[]>(() =>
        client.GET('/api/v1/stores', REQUEST_INIT),
      )
    },

    getStore(id) {
      return unwrap<DocumentEnvelope>(() =>
        client.GET('/api/v1/stores/{store_id}', {
          ...REQUEST_INIT,
          params: { path: { store_id: id } },
        }),
      )
    },

    saveStore(id, document, baseHash, secret) {
      const body: StorePutRequest = {
        document: document as StorePutRequest['document'],
        ...(baseHash === undefined ? {} : { baseHash }),
        ...(secret === undefined ? {} : { secret }),
      }
      return unwrap<DocumentEnvelope>(() =>
        client.PUT('/api/v1/stores/{store_id}', {
          ...REQUEST_INIT,
          params: { path: { store_id: id } },
          body,
        }),
      )
    },

    async deleteStore(id) {
      await unwrap<null>(() =>
        client.DELETE('/api/v1/stores/{store_id}', {
          ...REQUEST_INIT,
          params: { path: { store_id: id } },
        }),
      )
    },

    checkStore(id) {
      return unwrap<Operation>(() =>
        post('/api/v1/stores/{store_id}/check', {
          ...REQUEST_INIT,
          params: { path: { store_id: id } },
        }),
      )
    },

    catalog(storeId) {
      return unwrap<StoreCatalog>(() =>
        get('/api/v1/stores/{store_id}/catalog', {
          ...REQUEST_INIT,
          params: { path: { store_id: storeId } },
        }),
      )
    },

    releasePassport(storeId, image, version) {
      return unwrap<StoreReleasePassport>(() =>
        get('/api/v1/stores/{store_id}/catalog/passport', {
          ...REQUEST_INIT,
          params: {
            path: { store_id: storeId },
            query: { image, version },
          },
        }),
      )
    },

    fetchFromStore(storeId, body) {
      return unwrap<Operation>(() =>
        post('/api/v1/stores/{store_id}/fetch', {
          ...REQUEST_INIT,
          params: { path: { store_id: storeId } },
          body,
        }),
      )
    },

    useRelease(storeId, body) {
      return unwrap<StoreUseResult>(() =>
        post('/api/v1/stores/{store_id}/use', {
          ...REQUEST_INIT,
          params: { path: { store_id: storeId } },
          body,
        }),
      )
    },

    launchCatalogRelease(body) {
      return unwrap<Operation>(() =>
        post('/api/v1/catalog/launch', {
          ...REQUEST_INIT,
          body,
        }),
      )
    },

    publishToStore(storeId, body) {
      return unwrap<Operation>(() =>
        post('/api/v1/stores/{store_id}/publish', {
          ...REQUEST_INIT,
          params: { path: { store_id: storeId } },
          body,
        }),
      )
    },

    publishPreview(storeId, image, version) {
      return unwrap<StorePublishPreview>(() =>
        get('/api/v1/stores/{store_id}/publish-preview', {
          ...REQUEST_INIT,
          params: {
            path: { store_id: storeId },
            query: version === undefined ? { image } : { image, version },
          },
        }),
      )
    },

    publications(image, store) {
      return unwrap<PublicationView[]>(() =>
        get('/api/v1/publications', {
          ...REQUEST_INIT,
          params: {
            query: {
              ...(image !== undefined && image !== '' ? { image } : {}),
              ...(store !== undefined && store !== '' ? { store } : {}),
            },
          },
        }),
      )
    },

    getCompanyProfile(storeId) {
      return unwrap<CompanyProfileSummary>(() =>
        get('/api/v1/stores/{store_id}/company-profile', {
          ...REQUEST_INIT,
          params: { path: { store_id: storeId } },
        }),
      )
    },

    getCompanyProfilePreview(storeId) {
      return unwrap<CompanyApplyPreview>(() =>
        get('/api/v1/stores/{store_id}/company-profile/preview', {
          ...REQUEST_INIT,
          params: { path: { store_id: storeId } },
        }),
      )
    },

    applyCompanyProfile(storeId) {
      return unwrap<Operation>(() =>
        post('/api/v1/stores/{store_id}/company-profile/apply', {
          ...REQUEST_INIT,
          params: { path: { store_id: storeId } },
        }),
      )
    },
  }
}

// ---------------------------------------------------------------------------
// Режим-заглушка (VITE_API_MODE=mock): демо-хранилища в памяти. В демо
// список, документ и проверка доступны, а изменение и удаление недоступны
// (`sbx.demo_no_record`); редактируемая заглушка e2e меняет состояние в памяти.
// ---------------------------------------------------------------------------

interface MockStoreRecord {
  summary: StoreSummary
  document: StoreDocument
  modifiedAt: string
}

const STORE_NAME_RE = /^[a-zA-Z0-9-]{2,41}$/

const FILE_TYPES: readonly StoreFileType[] = [
  'nexus-raw',
  's3',
  'webdav',
  'http',
  'github-release',
]

const KINDS: readonly StoreKind[] = ['oci', 'file']

const AUTH_METHODS: readonly StoreAuthMethod[] = ['credentials', 'anonymous']

function hashOf(value: unknown): string {
  const text = JSON.stringify(value)
  let hash = 5381
  for (let i = 0; i < text.length; i += 1) {
    hash = (hash * 33) ^ text.charCodeAt(i)
  }
  return `mock-${(hash >>> 0).toString(16).padStart(8, '0')}`
}

const cloneDocument = (document: StoreDocument): StoreDocument =>
  JSON.parse(JSON.stringify(document)) as StoreDocument

const cloneSummary = (summary: StoreSummary): StoreSummary => ({
  ...summary,
  auth: { ...summary.auth },
  ...(summary.file ? { file: { ...summary.file } } : {}),
})

function seedStores(): MockStoreRecord[] {
  const at = '2026-12-16T10:00:00.000Z'
  const nexusDocument: StoreDocument = {
    schema: 1,
    title: 'Корпоративный Nexus',
    kind: 'oci',
    endpoint: 'nexus.corp.local:8443',
    namespace: 'sbx',
    auth: { method: 'credentials', username: 'sbx-deploy' },
  }
  const backupDocument: StoreDocument = {
    schema: 1,
    title: 'Резервные тары',
    kind: 'file',
    endpoint: 'https://nexus.corp.local',
    namespace: 'sbx',
    auth: { method: 'anonymous' },
    file: { type: 'nexus-raw', repository: 'sbx-images' },
  }
  return [
    {
      document: cloneDocument(nexusDocument),
      summary: {
        id: 'corp-nexus',
        title: nexusDocument.title,
        kind: nexusDocument.kind,
        endpoint: nexusDocument.endpoint,
        namespace: nexusDocument.namespace,
        auth: { ...nexusDocument.auth },
        baseHash: hashOf(nexusDocument),
        pathPrefix: null,
        ca: null,
        file: null,
        publicationCount: 3,
        credentialPresent: true,
      },
      modifiedAt: at,
    },
    {
      document: cloneDocument(backupDocument),
      summary: {
        id: 'backup-tars',
        title: backupDocument.title,
        kind: backupDocument.kind,
        endpoint: backupDocument.endpoint,
        namespace: backupDocument.namespace,
        auth: { ...backupDocument.auth },
        baseHash: hashOf(backupDocument),
        pathPrefix: null,
        ca: null,
        file: { ...backupDocument.file! },
        publicationCount: 6,
        credentialPresent: false,
      },
      modifiedAt: at,
    },
  ]
}

// ——— Демо-каталоги, паспорта и публикации заглушки ———————————————————————

/** Полный sha256-подобный digest для демо-данных (64 hex-символа) */
function mockDigest(prefix: string): string {
  return `sha256:${prefix.padEnd(64, '0')}`
}

const DIGEST_CORP_OC = mockDigest('77d09a1b2c3d')
const DIGEST_DOTNET_10 = mockDigest('9f2c4b1e7a6d')
const DIGEST_DOTNET_09 = mockDigest('41aa8f7c2d11')
const DIGEST_BACKUP_DOTNET = mockDigest('0b8efc4b0495')
const DIGEST_OPENCODE = mockDigest('d46e8e3bb2b0')
const DIGEST_LEGACY = mockDigest('1f2a9c0b7d44')

// ——— Профиль компании заглушки (FR-REG-14, SC-35, T-3.14.16) ————————————

/** Хранилище редактируемой заглушки, у которого есть профиль компании */
const MOCK_COMPANY_STORE = 'corp-nexus'
const MOCK_COMPANY_TITLE = 'Профиль компании «Демо»'
const MOCK_COMPANY_VERSION = '2027.01'
const MOCK_COMPANY_UPDATED_AT = '2027-01-01T10:00:00Z'
const MOCK_COMPANY_DIGEST = mockDigest('c0a1b2c3d4e5')

function sameStringList(left: readonly string[], right: readonly string[]) {
  return (
    left.length === right.length &&
    left.every((value, index) => value === right[index])
  )
}

/**
 * Изменения профиля заглушки: три изменяемых параметра и пять совпадающих.
 * После применения (`applied`) текущие значения равны целевым.
 */
function mockCompanyChanges(applied: boolean): CompanyChange[] {
  const proxy = 'http://proxy.corp.example:8080'
  const noProxy = [
    'nexus.corp.example',
    '*.corp.example',
    '.internal.example',
    '10.0.0.0/8',
  ]
  const bypass = [
    'nexus.corp.example',
    '*.corp.example',
    '.internal.example',
    '10.0.0.0/8',
    '192.168.0.0/16',
  ]
  const currentProxy = applied ? proxy : ''
  const currentNoProxy = applied ? noProxy : []
  const currentBypass = applied ? bypass : ['localhost']
  return [
    {
      id: 'sbx.proxy',
      current: currentProxy,
      target: proxy,
      changed: currentProxy !== proxy,
    },
    {
      id: 'sbx.noProxy',
      current: currentNoProxy,
      target: noProxy,
      changed: !sameStringList(currentNoProxy, noProxy),
    },
    {
      id: 'sbx.telemetry',
      current: false,
      target: false,
      changed: false,
    },
    {
      id: 'sbx.policyMode',
      current: 'deny-all',
      target: 'deny-all',
      changed: false,
    },
    {
      id: 'app.proxyBypass',
      current: currentBypass,
      target: bypass,
      changed: !sameStringList(currentBypass, bypass),
    },
    {
      id: 'app.defaultResources',
      current: { cpus: 2, memory: '4g' },
      target: { cpus: 2, memory: '4g' },
      changed: false,
    },
    {
      id: 'certificates',
      current: ['corp-root-ca'],
      target: ['corp-root-ca'],
      changed: false,
    },
    {
      id: 'providers',
      current: ['demo-cloud'],
      target: ['demo-cloud'],
      changed: false,
    },
  ]
}

function companyApplySpec(store: StoreSummary): MockOperationSpec {
  const digest = MOCK_COMPANY_DIGEST
  const steps: MockOperationStepSpec[] = [
    {
      id: 'profile',
      title: 'step.company.profile',
      detail: {
        title: MOCK_COMPANY_TITLE,
        version: MOCK_COMPANY_VERSION,
        digest,
      },
    },
    {
      id: 'sbx',
      title: 'step.company.sbx',
      detail: { requiresRestart: true },
    },
    {
      id: 'app',
      title: 'step.company.app',
      detail: {
        applied: ['app.proxyBypass'],
        already: ['app.defaultResources'],
      },
    },
    {
      id: 'certificates',
      title: 'step.company.certificates',
      detail: {
        created: [],
        existing: ['corp-root-ca'],
        different: [],
      },
    },
    {
      id: 'providers',
      title: 'step.company.providers',
      detail: { created: [], existing: ['demo-cloud'] },
    },
    {
      id: 'applied',
      title: 'step.company.applied',
      detail: {
        title: MOCK_COMPANY_TITLE,
        version: MOCK_COMPANY_VERSION,
        digest,
        requiresRestart: true,
      },
    },
  ]
  return {
    type: 'company.apply',
    title: { code: 'op.company.apply', params: { store: store.title } },
    object: store.id,
    queueClass: `store:${store.id}`,
    steps,
    cancellable: true,
  }
}

interface MockImageInfo {
  version: string
  title: string
  agentKind: string
  agentRelease: string | null
  serverPort: number
  networkAllow: string[]
  env: string[]
  provider: string | null
  certificates: string[]
  size: number
  digest: string
}

/** Демо-образы мира заглушки — то, что можно опубликовать и импортировать */
const MOCK_IMAGE_INFO: Record<string, MockImageInfo> = {
  opencode: {
    version: '0.1.0',
    title: 'OpenCode',
    agentKind: 'opencode',
    agentRelease: null,
    serverPort: 4096,
    networkAllow: ['opencode.ai', '*.opencode.ai', 'registry.npmjs.org'],
    env: [],
    provider: null,
    certificates: [],
    size: 1263287772,
    digest: DIGEST_OPENCODE,
  },
  dotnet10: {
    version: '1.0.0',
    title: '.NET 10 SDK + OpenCode',
    agentKind: 'opencode',
    agentRelease: '2.5.0',
    serverPort: 4096,
    networkAllow: [
      'api.nuget.org',
      'www.nuget.org',
      'opencode.ai',
      '*.opencode.ai',
      'registry.npmjs.org',
    ],
    env: ['DOTNET_CLI_TELEMETRY_OPTOUT'],
    provider: 'zai',
    certificates: [],
    size: 1539819044,
    digest: DIGEST_BACKUP_DOTNET,
  },
  legacy: {
    version: '0.9.9',
    title: 'Устаревший образ с проблемами проверки',
    agentKind: 'shell',
    agentRelease: null,
    serverPort: 4097,
    networkAllow: [],
    env: ['2BAD_NAME'],
    provider: null,
    certificates: [],
    size: 987654321,
    digest: DIGEST_LEGACY,
  },
}

function seedCatalogs(): Map<string, CatalogItem[]> {
  return new Map<string, CatalogItem[]>([
    [
      'corp-nexus',
      [
        {
          image: 'dotnet10',
          version: '1.0.0',
          title: '.NET 10 SDK + OpenCode',
          size: 1610612736,
          createdAt: '2026-12-13T08:07:42.000Z',
          digest: DIGEST_DOTNET_10,
          reference: 'nexus.corp.local:8443/sbx/dotnet10:1.0.0',
          present: true,
          published: true,
        },
        {
          image: 'dotnet10',
          version: '0.9.0',
          title: '.NET 10 SDK',
          size: 1503238554,
          createdAt: '2026-12-02T11:20:00.000Z',
          digest: DIGEST_DOTNET_09,
          reference: 'nexus.corp.local:8443/sbx/dotnet10:0.9.0',
          present: false,
          published: false,
        },
        {
          image: 'corp-oc',
          version: '1.0.0',
          title: 'Корпоративный OpenCode',
          size: 1610612736,
          createdAt: '2026-12-10T09:15:30.000Z',
          digest: DIGEST_CORP_OC,
          reference: 'nexus.corp.local:8443/sbx/corp-oc:1.0.0',
          present: false,
          published: false,
        },
      ],
    ],
    [
      'backup-tars',
      [
        {
          image: 'dotnet10',
          version: '1.0.0',
          title: '.NET 10 SDK + OpenCode',
          size: 1539819044,
          createdAt: '2026-12-13T14:19:12.000Z',
          digest: DIGEST_BACKUP_DOTNET,
          reference:
            'https://nexus.corp.local/sbx-images/sbx/dotnet10/1.0.0.tar',
          present: true,
          published: true,
        },
        {
          image: 'opencode',
          version: '0.1.0',
          title: 'OpenCode',
          size: 1263287772,
          createdAt: '2026-12-11T09:58:04.000Z',
          digest: DIGEST_OPENCODE,
          reference:
            'https://nexus.corp.local/sbx-images/sbx/opencode/0.1.0.tar',
          present: true,
          published: true,
        },
        {
          image: 'legacy',
          version: '0.9.9',
          title: 'Устаревший образ с проблемами проверки',
          size: 987654321,
          createdAt: '2026-12-01T07:00:00.000Z',
          digest: DIGEST_LEGACY,
          reference: 'https://nexus.corp.local/sbx-images/sbx/legacy/0.9.9.tar',
          present: false,
          published: true,
        },
      ],
    ],
  ])
}

function seedPublications(): PublicationView[] {
  return [
    {
      store: 'corp-nexus',
      storeTitle: 'Корпоративный Nexus',
      image: 'dotnet10',
      version: '1.0.0',
      title: '.NET 10 SDK + OpenCode',
      reference: 'nexus.corp.local:8443/sbx/dotnet10:1.0.0',
      digest: DIGEST_DOTNET_10,
      size: 1610612736,
      publishedAt: '2026-12-13T08:07:42.000Z',
      stale: false,
    },
    {
      store: 'corp-nexus',
      storeTitle: 'Корпоративный Nexus',
      image: 'dotnet10',
      version: '0.9.0',
      title: '.NET 10 SDK',
      reference: 'nexus.corp.local:8443/sbx/dotnet10:0.9.0',
      digest: DIGEST_DOTNET_09,
      size: 1503238554,
      publishedAt: '2026-12-02T11:20:00.000Z',
      stale: false,
    },
    {
      store: 'corp-nexus',
      storeTitle: 'Корпоративный Nexus',
      image: 'corp-oc',
      version: '1.0.0',
      title: 'Корпоративный OpenCode',
      reference: 'nexus.corp.local:8443/sbx/corp-oc:1.0.0',
      digest: DIGEST_CORP_OC,
      size: 1610612736,
      publishedAt: '2026-12-10T09:15:30.000Z',
      stale: true,
    },
    {
      store: 'backup-tars',
      storeTitle: 'Резервные тары',
      image: 'dotnet10',
      version: '1.0.0',
      title: '.NET 10 SDK + OpenCode',
      reference: 'https://nexus.corp.local/sbx-images/sbx/dotnet10/1.0.0.tar',
      digest: DIGEST_BACKUP_DOTNET,
      size: 1539819044,
      publishedAt: '2026-12-13T14:19:12.000Z',
      stale: false,
    },
    {
      store: 'backup-tars',
      storeTitle: 'Резервные тары',
      image: 'opencode',
      version: '0.1.0',
      title: 'OpenCode',
      reference: 'https://nexus.corp.local/sbx-images/sbx/opencode/0.1.0.tar',
      digest: DIGEST_OPENCODE,
      size: 1263287772,
      publishedAt: '2026-12-11T09:58:04.000Z',
      stale: true,
    },
    {
      store: 'backup-tars',
      storeTitle: 'Резервные тары',
      image: 'legacy',
      version: '0.9.9',
      title: 'Устаревший образ с проблемами проверки',
      reference: 'https://nexus.corp.local/sbx-images/sbx/legacy/0.9.9.tar',
      digest: DIGEST_LEGACY,
      size: 987654321,
      publishedAt: '2026-12-01T07:00:00.000Z',
      stale: false,
    },
    {
      store: 'backup-tars',
      storeTitle: 'Резервные тары',
      image: 'corp-oc',
      version: '1.0.0',
      title: 'Корпоративный OpenCode',
      reference: 'https://nexus.corp.local/sbx-images/sbx/corp-oc/1.0.0.tar',
      digest: DIGEST_CORP_OC,
      size: 1610612736,
      publishedAt: '2026-12-10T09:15:30.000Z',
      stale: false,
    },
    {
      store: 'backup-tars',
      storeTitle: 'Резервные тары',
      image: 'tools',
      version: '2.0.0',
      title: 'Инструменты разработки',
      reference: 'https://nexus.corp.local/sbx-images/sbx/tools/2.0.0.tar',
      digest: mockDigest('5c31e7a9b102'),
      size: 734003200,
      publishedAt: '2026-12-08T12:00:00.000Z',
      stale: false,
    },
    {
      store: 'backup-tars',
      storeTitle: 'Резервные тары',
      image: 'docs',
      version: '1.0.0',
      title: 'Документация',
      reference: 'https://nexus.corp.local/sbx-images/sbx/docs/1.0.0.tar',
      digest: mockDigest('8a44c1d2f9e0'),
      size: 104857600,
      publishedAt: '2026-12-05T15:30:00.000Z',
      stale: false,
    },
  ]
}

const cloneCatalogItem = (item: CatalogItem): CatalogItem => ({ ...item })
const clonePublication = (item: PublicationView): PublicationView => ({
  ...item,
})

function storeError(
  status: number,
  code: string,
  params: Record<string, string>,
  technical: string,
  hints: string[] = [],
): ApiError {
  return new ApiError(status, {
    code,
    params,
    technical,
    details: [],
    hints,
    output: '',
  })
}

function demoNoRecordError(): ApiError {
  return storeError(
    409,
    'sbx.demo_no_record',
    {},
    'mock: changing stores is unavailable in demo',
  )
}

function storeNotFoundError(id: string): ApiError {
  return storeError(
    404,
    'store.not_found',
    { value: id },
    `mock: store ${id} is not in the library`,
  )
}

function fileChangedError(id: string, baseHash: string | null): ApiError {
  const file = `stores/${id}.yaml`
  return storeError(
    409,
    'library.file_changed',
    { file },
    `mock: base hash mismatch for ${file}: client ${baseHash ?? 'null'}`,
  )
}

function secretInvalidError(): ApiError {
  return storeError(
    400,
    'store.secret_invalid',
    {},
    'mock: registry secret must be non-empty and is not used for anonymous sign-in',
  )
}

function invalidNameError(id: string): ApiError {
  return storeError(
    400,
    'store.name_invalid',
    { name: id },
    `mock: invalid store name: ${id}`,
  )
}

function stringValue(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function normalizeDocument(
  document: Record<string, unknown>,
  id: string,
): StoreDocument {
  const rawKind = stringValue(document.kind)
  const kind: StoreKind = KINDS.includes(rawKind as StoreKind)
    ? (rawKind as StoreKind)
    : 'oci'
  const rawAuth = document.auth
  const authRecord =
    rawAuth !== null && typeof rawAuth === 'object'
      ? (rawAuth as Record<string, unknown>)
      : {}
  const rawMethod = stringValue(authRecord.method)
  const method: StoreAuthMethod = AUTH_METHODS.includes(
    rawMethod as StoreAuthMethod,
  )
    ? (rawMethod as StoreAuthMethod)
    : 'credentials'
  const username = stringValue(authRecord.username).trim()
  const result: StoreDocument = {
    schema: 1,
    title: stringValue(document.title).trim(),
    kind,
    endpoint: stringValue(document.endpoint).trim(),
    namespace: stringValue(document.namespace).trim(),
    auth:
      method === 'anonymous'
        ? { method }
        : username === ''
          ? { method }
          : { method, username },
  }
  const pathPrefix = stringValue(document.pathPrefix).trim()
  if (pathPrefix !== '') result.pathPrefix = pathPrefix
  const ca = stringValue(document.ca).trim()
  if (ca !== '') result.ca = ca
  if (kind === 'file') {
    const rawFile = document.file
    const fileRecord =
      rawFile !== null && typeof rawFile === 'object'
        ? (rawFile as Record<string, unknown>)
        : {}
    const rawType = stringValue(fileRecord.type)
    const type: StoreFileType = FILE_TYPES.includes(rawType as StoreFileType)
      ? (rawType as StoreFileType)
      : 'nexus-raw'
    result.file = {
      type,
      repository: stringValue(fileRecord.repository).trim() || `sbx-${id}`,
    }
  }
  return result
}

function endpointHost(store: StoreSummary): string {
  if (store.kind === 'file') {
    try {
      return new URL(store.endpoint).host
    } catch {
      return store.endpoint
    }
  }
  return store.endpoint.replace(/:\d+$/, '')
}

function checkStep(
  id: 'dns' | 'tls' | 'auth' | 'catalog',
  status: 'succeeded' | 'skipped',
  code: string,
  params: Record<string, string> = {},
  hint?: string,
): MockOperationStepSpec {
  return {
    id,
    title: `step.store.check.${id}`,
    status,
    detail: {
      code,
      ...(Object.keys(params).length > 0 ? { params } : {}),
      ...(hint !== undefined ? { hint } : {}),
    },
  }
}

function checkSpec(store: StoreSummary): MockOperationSpec {
  const host = endpointHost(store)
  const isHttp =
    store.kind === 'file' && store.endpoint.toLowerCase().startsWith('http://')
  const anonymous = store.auth.method === 'anonymous'
  const steps: MockOperationStepSpec[] = [
    checkStep('dns', 'succeeded', 'store.check.dns.ok', { host }),
    isHttp
      ? checkStep('tls', 'skipped', 'store.check.tls.not_required')
      : checkStep('tls', 'succeeded', 'store.check.tls.ok'),
    checkStep(
      'auth',
      'succeeded',
      anonymous ? 'store.check.auth.anonymous' : 'store.check.auth.ok',
    ),
    checkStep('catalog', 'succeeded', 'store.check.catalog.ok'),
  ]
  return {
    type: 'store.check',
    title: { code: 'op.store.check', params: { store: store.title } },
    object: store.id,
    queueClass: `store:${store.id}`,
    steps,
  }
}

function storeTagExistsError(image: string, version: string): ApiError {
  return storeError(
    409,
    'store.tag_exists',
    { image, version },
    `mock: release ${image}:${version} already exists in the store`,
  )
}

function storeReplaceUnconfirmedError(
  image: string,
  version: string,
): ApiError {
  return storeError(
    400,
    'store.replace_unconfirmed',
    { image, version },
    `mock: replacing ${image}:${version} needs confirmedTag`,
  )
}

function storeAlreadyPresentError(image: string, version: string): ApiError {
  return storeError(
    409,
    'store.already_present',
    { image, version },
    `mock: release ${image}:${version} is already present`,
  )
}

function storeReleaseNotFoundError(image: string, version: string): ApiError {
  return storeError(
    404,
    'store.release_not_found',
    { image, version },
    `mock: release ${image}:${version} is not in the catalog`,
  )
}

function storePassportUnavailableError(
  storeId: string,
  image: string,
  version: string,
  reason: string,
): ApiError {
  return storeError(
    404,
    'store.passport_unavailable',
    { store: storeId, image, version, reason },
    `mock: release passport of ${image}:${version} is unavailable: ${reason}`,
  )
}

function storeKindUnsupportedError(kind: string): ApiError {
  return storeError(
    400,
    'store.kind_unsupported',
    { kind },
    `mock: use without download is supported only for OCI stores, got kind=${kind}`,
  )
}

function storeImageAlreadyExistsError(name: string): ApiError {
  return storeError(
    409,
    'image.already_exists',
    { name },
    `mock: image ${name} already exists in the library`,
  )
}

function storeDemoError(action: string): ApiError {
  return storeError(
    409,
    'system.demo',
    { action },
    `mock: store action ${action} is unavailable in demo`,
  )
}

function storeImageNotFoundError(image: string): ApiError {
  return storeError(
    404,
    'render.image_not_found',
    { name: image },
    `mock: image ${image} is not in the library`,
  )
}

function storeReferenceFor(
  summary: StoreSummary,
  image: string,
  version: string,
): string {
  const namespace = summary.namespace.trim()
  if (summary.kind === 'oci') {
    const prefix = namespace === '' ? '' : `${namespace}/`
    return `${summary.endpoint}/${prefix}${image}:${version}`
  }
  const repository = summary.file?.repository ?? 'sbx-images'
  const base = summary.endpoint.replace(/\/+$/, '')
  const prefix = namespace === '' ? '' : `/${namespace}`
  return `${base}${prefix}/${repository}/${image}-${version}.tar`
}

function fetchSpec(
  store: StoreSummary,
  image: string,
  version: string,
  size: number | null,
): MockOperationSpec {
  const steps: MockOperationStepSpec[] = [
    'download',
    'verify',
    'load',
    'image',
  ].map((id) => ({ id, title: `step.store.fetch.${id}` }))
  return {
    type: 'store.fetch',
    title: {
      code: 'op.store.fetch',
      params: { store: store.title, image, version },
    },
    object: `${image}:${version}`,
    queueClass: `store:${store.id}`,
    steps,
    cancellable: true,
    ...(size !== null && size > 0
      ? { progress: { total: size, unit: 'bytes', rate: 8 * 1024 * 1024 } }
      : {}),
  }
}

function catalogLaunchSpec(
  store: StoreSummary,
  image: string,
  version: string,
): MockOperationSpec {
  const steps: MockOperationStepSpec[] = [
    'image',
    'profile',
    'key',
    'launch',
    'open',
  ].map((id) => ({ id, title: `step.catalog.launch.${id}` }))
  return {
    type: 'catalog.launch',
    title: {
      code: 'op.catalog.launch',
      params: { store: store.title, image, version },
    },
    object: `${image}:${version}`,
    queueClass: `store:${store.id}`,
    steps,
    cancellable: true,
  }
}

function publishSpec(
  store: StoreSummary,
  image: string,
  version: string,
  size: number,
): MockOperationSpec {
  const steps: MockOperationStepSpec[] = [
    'prepare',
    'passport',
    'upload',
    'verify',
    'record',
  ].map((id) => ({ id, title: `step.store.publish.${id}` }))
  return {
    type: 'store.publish',
    title: {
      code: 'op.store.publish',
      params: { store: store.title, image, version },
    },
    object: `${image}:${version}`,
    queueClass: `store:${store.id}`,
    steps,
    cancellable: true,
    progress: { total: size, unit: 'bytes', rate: 12 * 1024 * 1024 },
  }
}

export interface MockStoresApi extends StoresApi {
  /** Образ изменён (заглушка): его публикации помечаются устаревшими */
  markImageStale(imageId: string): void
  /** Число подключённых хранилищ (заглушка): живой факт шага мастера */
  storeCount(): number
}

export interface MockStoresOptions {
  /** Редактируемая заглушка e2e: правка, создание и удаление в памяти */
  interactive?: boolean
  /** Движок операций заглушки: шаги проверки с задержкой и записью в кэш */
  runOperation?: MockOperationRunner
  /** Свой набор хранилищ для тестов и сценариев */
  stores?: readonly StoreSummary[]
  /**
   * Сценарий «нужен ключ» (T-3.14.8, FR-PRF-16): выпуск требует ключ
   * провайдера — вернуть провайдера и переменную из паспорта, пока ключа нет;
   * null — ключ не нужен. Операция запуска падает provider.key_missing с
   * подсказкой add_key до создания песочницы.
   */
  launchKeyMissing?: (
    body: CatalogLaunchBody,
  ) => { provider: string; env: string } | null
}

/** Домен хранилищ без ядра: демо-хранилища, изменения в демо недоступны */
export function createMockStoresApi(
  options: MockStoresOptions = {},
): MockStoresApi {
  const interactive = options.interactive === true
  const runOperation = options.runOperation ?? immediateMockOperation
  const state: MockStoreRecord[] = options.stores
    ? options.stores.map((summary) => ({
        summary: cloneSummary(summary),
        document: normalizeDocument(
          {
            schema: 1,
            title: summary.title,
            kind: summary.kind,
            endpoint: summary.endpoint,
            namespace: summary.namespace,
            ...(summary.pathPrefix ? { pathPrefix: summary.pathPrefix } : {}),
            auth: summary.auth,
            ...(summary.ca ? { ca: summary.ca } : {}),
            ...(summary.file ? { file: summary.file } : {}),
          },
          summary.id,
        ),
        modifiedAt: '2026-12-16T10:00:00.000Z',
      }))
    : seedStores()
  const catalogs = options.stores
    ? new Map<string, CatalogItem[]>(
        state.map((record) => [record.summary.id, []]),
      )
    : seedCatalogs()
  const publicationState: PublicationView[] = options.stores
    ? []
    : seedPublications()
  // Профиль компании в заглушке (T-3.14.16): только у редактируемой заглушки
  // и только у корпоративного Nexus; после применения изменения сходятся.
  let companyApplied = false

  const find = (id: string): MockStoreRecord | undefined =>
    state.find((record) => record.summary.id === id)

  const hasCompanyProfile = (record: MockStoreRecord): boolean =>
    interactive && record.summary.id === MOCK_COMPANY_STORE

  const catalogOf = (id: string): CatalogItem[] => {
    let items = catalogs.get(id)
    if (!items) {
      items = []
      catalogs.set(id, items)
    }
    return items
  }

  const publicationFor = (item: PublicationView): PublicationView => ({
    ...clonePublication(item),
    storeTitle: find(item.store)?.summary.title ?? item.storeTitle,
  })

  const passportFor = (item: CatalogItem): ReleasePassport => {
    const info = MOCK_IMAGE_INFO[item.image]
    return {
      schema: 1,
      image: item.image,
      version: item.version,
      title: item.title ?? info?.title ?? item.image,
      agentKind: info?.agentKind ?? 'opencode',
      agentRelease: info?.agentRelease ?? null,
      serverPort: info?.serverPort ?? null,
      networkAllow: [...(info?.networkAllow ?? [])],
      env: [...(info?.env ?? [])],
      provider: info?.provider ?? null,
      certificates: [...(info?.certificates ?? [])],
      sbxVersion: 'v0.56.0',
      librarySchema: 1,
      createdAt: item.createdAt,
      size: item.size,
      sha256: item.digest,
    }
  }

  const previewFor = (
    record: MockStoreRecord,
    imageId: string,
    version?: string,
  ): StorePublishPreview => {
    const info = MOCK_IMAGE_INFO[imageId]
    if (!info) throw storeImageNotFoundError(imageId)
    const resolvedVersion = version ?? info.version
    const item = catalogs
      .get(record.summary.id)
      ?.find(
        (entry) => entry.image === imageId && entry.version === resolvedVersion,
      )
    const passport: ReleasePassport = {
      schema: 1,
      image: imageId,
      version: resolvedVersion,
      title: item?.title ?? info.title,
      agentKind: info.agentKind,
      agentRelease: info.agentRelease,
      serverPort: info.serverPort,
      networkAllow: [...info.networkAllow],
      env: [...info.env],
      provider: info.provider,
      certificates: [...info.certificates],
      sbxVersion: 'v0.56.0',
      librarySchema: 1,
      createdAt: item?.createdAt ?? '2026-12-16T09:30:00.000Z',
      size: item?.size ?? info.size,
      sha256: item?.digest ?? info.digest,
    }
    return {
      store: record.summary.id,
      storeTitle: record.summary.title,
      image: imageId,
      version: resolvedVersion,
      title: passport.title,
      anonymous: record.summary.auth.method === 'anonymous',
      passport,
    }
  }

  return {
    async listStores() {
      return state.map((record) => cloneSummary(record.summary))
    },

    async getStore(id) {
      const record = find(id)
      if (!record) throw storeNotFoundError(id)
      return {
        document: cloneDocument(record.document) as unknown as Record<
          string,
          unknown
        >,
        hash: record.summary.baseHash,
        modifiedAt: record.modifiedAt,
      }
    },

    async saveStore(id, document, baseHash, secret) {
      if (!interactive) throw demoNoRecordError()
      if (!STORE_NAME_RE.test(id)) throw invalidNameError(id)
      const normalized = normalizeDocument(
        document as Record<string, unknown>,
        id,
      )
      if (
        secret !== undefined &&
        (secret.trim() === '' || normalized.auth.method === 'anonymous')
      ) {
        throw secretInvalidError()
      }
      const existing = find(id)
      if (existing && baseHash !== existing.summary.baseHash) {
        throw fileChangedError(id, baseHash ?? null)
      }
      const hash = hashOf(normalized)
      const at = new Date().toISOString()
      const credentialPresent =
        normalized.auth.method === 'anonymous'
          ? false
          : secret !== undefined
            ? true
            : (existing?.summary.credentialPresent ?? false)
      const summary: StoreSummary = {
        id,
        title: normalized.title,
        kind: normalized.kind,
        endpoint: normalized.endpoint,
        namespace: normalized.namespace,
        auth: { ...normalized.auth },
        baseHash: hash,
        pathPrefix: normalized.pathPrefix ?? null,
        ca: normalized.ca ?? null,
        file: normalized.file ? { ...normalized.file } : null,
        publicationCount: existing?.summary.publicationCount ?? 0,
        credentialPresent,
      }
      if (existing) {
        existing.document = normalized
        existing.summary = summary
        existing.modifiedAt = at
      } else {
        state.push({ document: normalized, summary, modifiedAt: at })
        catalogs.set(id, [])
      }
      return {
        document: cloneDocument(normalized) as unknown as Record<
          string,
          unknown
        >,
        hash,
        modifiedAt: at,
      }
    },

    async deleteStore(id) {
      if (!interactive) throw demoNoRecordError()
      const index = state.findIndex((record) => record.summary.id === id)
      if (index === -1) throw storeNotFoundError(id)
      state.splice(index, 1)
      catalogs.delete(id)
      for (let i = publicationState.length - 1; i >= 0; i -= 1) {
        if (publicationState[i]?.store === id) publicationState.splice(i, 1)
      }
    },

    async checkStore(id) {
      const record = find(id)
      if (!record) throw storeNotFoundError(id)
      return runOperation(checkSpec(record.summary))
    },

    async catalog(storeId) {
      const record = find(storeId)
      if (!record) throw storeNotFoundError(storeId)
      return {
        store: storeId,
        checkedAt: new Date().toISOString(),
        items: catalogOf(storeId).map(cloneCatalogItem),
      }
    },

    async releasePassport(storeId, image, version) {
      const record = find(storeId)
      if (!record) throw storeNotFoundError(storeId)
      if (!interactive) throw storeDemoError('catalog')
      const item = catalogOf(storeId).find(
        (entry) => entry.image === image && entry.version === version,
      )
      if (!item)
        throw storePassportUnavailableError(storeId, image, version, 'missing')
      return {
        store: storeId,
        storeTitle: record.summary.title,
        reference: item.reference,
        digest: item.digest,
        passport: passportFor(item),
      }
    },

    async fetchFromStore(storeId, body) {
      const record = find(storeId)
      if (!record) throw storeNotFoundError(storeId)
      if (!interactive) throw demoNoRecordError()
      const item = catalogOf(storeId).find(
        (entry) => entry.image === body.image && entry.version === body.version,
      )
      if (!item) throw storeReleaseNotFoundError(body.image, body.version)
      if (item.present) throw storeAlreadyPresentError(body.image, body.version)
      item.present = true
      return runOperation(
        fetchSpec(record.summary, body.image, body.version, item.size),
      )
    },

    async useRelease(storeId, body) {
      const record = find(storeId)
      if (!record) throw storeNotFoundError(storeId)
      if (!interactive) throw storeDemoError('use')
      if (record.summary.kind !== 'oci') {
        throw storeKindUnsupportedError(record.summary.kind)
      }
      const item = catalogOf(storeId).find(
        (entry) => entry.image === body.image && entry.version === body.version,
      )
      if (!item) throw storeReleaseNotFoundError(body.image, body.version)
      if (item.present && body.replace !== true) {
        throw storeImageAlreadyExistsError(body.image)
      }
      const created = !item.present
      item.present = true
      return {
        store: storeId,
        image: body.image,
        version: body.version,
        reference: item.reference,
        digest: item.digest,
        created,
        updated: !created,
      }
    },

    async launchCatalogRelease(body) {
      const record = find(body.storeId)
      if (!record) throw storeNotFoundError(body.storeId)
      if (!interactive) throw storeDemoError('catalog.launch')
      const item = catalogOf(body.storeId).find(
        (entry) => entry.image === body.image && entry.version === body.version,
      )
      if (!item) throw storeReleaseNotFoundError(body.image, body.version)
      const missingKey = options.launchKeyMissing?.(body) ?? null
      if (missingKey !== null) {
        return runOperation({
          ...catalogLaunchSpec(record.summary, body.image, body.version),
          failure: {
            stepId: 'key',
            error: {
              code: 'provider.key_missing',
              params: { provider: missingKey.provider, env: missingKey.env },
              technical: `mock: provider ${missingKey.provider} requires key ${missingKey.env}`,
              details: [],
              hints: ['provider.hint.add_key'],
              output: '',
            },
          },
        })
      }
      return runOperation(
        catalogLaunchSpec(record.summary, body.image, body.version),
      )
    },

    async publishToStore(storeId, body) {
      const record = find(storeId)
      if (!record) throw storeNotFoundError(storeId)
      if (!interactive) throw demoNoRecordError()
      const info = MOCK_IMAGE_INFO[body.image]
      if (!info) throw storeImageNotFoundError(body.image)
      const version = body.version ?? info.version
      const items = catalogOf(storeId)
      const existing = items.find(
        (entry) => entry.image === body.image && entry.version === version,
      )
      const replace = body.replace === true
      if (existing) {
        if (!replace) throw storeTagExistsError(body.image, version)
        if ((body.confirmedTag ?? '') !== version) {
          throw storeReplaceUnconfirmedError(body.image, version)
        }
      }
      const now = new Date().toISOString()
      const reference = storeReferenceFor(record.summary, body.image, version)
      const digest = mockDigest(
        `${body.image}${version}`
          .split('')
          .reduce((acc, ch) => {
            const code = ch.charCodeAt(0)
            return ((acc * 31 + code) >>> 0) % 0xffffffff
          }, 7)
          .toString(16),
      )
      const size = info.size
      const nextItem: CatalogItem = {
        image: body.image,
        version,
        title: info.title,
        size,
        createdAt: now,
        digest,
        reference,
        present: true,
        published: true,
      }
      if (existing) {
        Object.assign(existing, nextItem)
      } else {
        items.push(nextItem)
      }
      const existingPublication = publicationState.find(
        (entry) =>
          entry.store === storeId &&
          entry.image === body.image &&
          entry.version === version,
      )
      const nextPublication: PublicationView = {
        store: storeId,
        storeTitle: record.summary.title,
        image: body.image,
        version,
        title: info.title,
        reference,
        digest,
        size,
        publishedAt: now,
        stale: false,
      }
      if (existingPublication) {
        Object.assign(existingPublication, nextPublication)
      } else {
        publicationState.push(nextPublication)
        record.summary.publicationCount += 1
      }
      for (const entry of publicationState) {
        if (entry.store === storeId && entry.image === body.image) {
          entry.stale = entry.version === version ? false : entry.stale
        }
      }
      return runOperation(
        publishSpec(record.summary, body.image, version, size),
      )
    },

    async publishPreview(storeId, image, version) {
      const record = find(storeId)
      if (!record) throw storeNotFoundError(storeId)
      return previewFor(record, image, version)
    },

    async publications(image, store) {
      return publicationState
        .filter(
          (item) =>
            (image === undefined || image === '' || item.image === image) &&
            (store === undefined || store === '' || item.store === store),
        )
        .map(publicationFor)
    },

    async getCompanyProfile(storeId) {
      const record = find(storeId)
      // Обычная заглушка профиля не показывает: found = false у всех
      if (!record) {
        if (!interactive) {
          return {
            found: false,
            title: null,
            version: null,
            updatedAt: null,
            digest: null,
          }
        }
        throw storeNotFoundError(storeId)
      }
      if (!hasCompanyProfile(record)) {
        return {
          found: false,
          title: null,
          version: null,
          updatedAt: null,
          digest: null,
        }
      }
      return {
        found: true,
        title: MOCK_COMPANY_TITLE,
        version: MOCK_COMPANY_VERSION,
        updatedAt: MOCK_COMPANY_UPDATED_AT,
        digest: MOCK_COMPANY_DIGEST,
      }
    },

    async getCompanyProfilePreview(storeId) {
      const record = find(storeId)
      if (!record) {
        if (!interactive) {
          return {
            found: false,
            storeId,
            title: null,
            version: null,
            updatedAt: null,
            digest: null,
            changes: [],
            applied: false,
          }
        }
        throw storeNotFoundError(storeId)
      }
      if (!hasCompanyProfile(record)) {
        return {
          found: false,
          storeId,
          title: null,
          version: null,
          updatedAt: null,
          digest: null,
          changes: [],
          applied: false,
        }
      }
      return {
        found: true,
        storeId,
        title: MOCK_COMPANY_TITLE,
        version: MOCK_COMPANY_VERSION,
        updatedAt: MOCK_COMPANY_UPDATED_AT,
        digest: MOCK_COMPANY_DIGEST,
        changes: mockCompanyChanges(companyApplied),
        applied: companyApplied,
      }
    },

    async applyCompanyProfile(storeId) {
      const record = find(storeId)
      if (!record) {
        if (!interactive) throw storeDemoError('company.apply')
        throw storeNotFoundError(storeId)
      }
      if (!interactive) throw storeDemoError('company.apply')
      if (!hasCompanyProfile(record)) {
        throw storeError(
          404,
          'company.profile_not_found',
          { store: storeId },
          `mock: company profile is not found in store ${storeId}`,
        )
      }
      companyApplied = true
      return runOperation(companyApplySpec(record.summary))
    },

    markImageStale(imageId) {
      for (const item of publicationState) {
        if (item.image === imageId) item.stale = true
      }
    },

    storeCount() {
      return state.length
    },
  }
}
