// Домен шаблонов и таров (T-2.3.6..10): список шаблонов, удаление, экспорт и
// импорт таров, список таров. Один интерфейс — две реализации: HTTP поверх
// типизированного клиента ядра и режим-заглушка по записям template-ls.json.

import type { Client } from 'openapi-fetch'

import { ApiError } from '../errors'
import type {
  KitPublishBody,
  KitZipView,
  Operation,
  ReleaseStatus,
  TarCopyBody,
  TarPublishBody,
  TarRemoveResult,
  TarView,
  TemplateView,
} from '../contracts'
import type { paths } from '../schema'

export type {
  KitPublishBody,
  KitZipView,
  Operation,
  ReleaseStatus,
  TarCopyBody,
  TarPassport,
  TarPublishBody,
  TarRemoveResult,
  TarView,
  TemplateImportBody,
  TemplateRemoveBody,
  TemplateView,
} from '../contracts'

/** Предел числа таров в одной публикации и одного удаления (ядро `MAX_PUBLISH_TARS`) */
export const MAX_PUBLISH_TARS = 20

/** Поверхность домена: её реализуют HTTP-клиент и режим-заглушка */
export interface DistributionApi {
  /** Список шаблонов хранилища sbx с образами и песочницами */
  listTemplates(): Promise<TemplateView[]>
  /** Удалить шаблон операцией `template.remove` */
  removeTemplate(reference: string): Promise<Operation>
  /** Экспортировать образ в тар операцией `image.export` */
  exportImage(imageId: string): Promise<Operation>
  /** Импортировать тар операцией `template.load`; replace — заменить образ библиотеки */
  importTemplate(path: string, replace?: boolean): Promise<Operation>
  /** Список таров текущей библиотеки; без sbx тоже работает */
  listTars(): Promise<TarView[]>
  /** Удалить тары раздачи с суммами и паспортами (T-3.12.14, FR-DST-09) */
  removeTars(names: string[]): Promise<TarRemoveResult[]>
  /** Копировать тар в папку операцией `dist.copy` (T-3.5.1) */
  copyTar(name: string, body: TarCopyBody): Promise<Operation>
  /** Опубликовать тары в GitHub Release операцией `dist.publish` (T-3.5.2) */
  publishTars(body: TarPublishBody): Promise<Operation>
  /** Наличие и вход GitHub CLI для публикации релиза (T-3.5.2) */
  releaseStatus(): Promise<ReleaseStatus>
  /** Упаковать кит текущего рендера в zip (T-3.5.3) */
  zipKit(imageId: string): Promise<KitZipView>
  /** Опубликовать кит v3 в OCI-хранилище операцией `dist.push` (T-3.1.10) */
  publishKit(imageId: string, body: KitPublishBody): Promise<Operation>
}

export interface DistHttpDeps {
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
export function createHttpDistributionApi({
  client,
  unwrap,
}: DistHttpDeps): DistributionApi {
  // Маршруты раздачи этапа 3 ещё не внесены в сгенерированную схему (10.39,
  // 10.40): клиент openapi-fetch вызывается с ослабленной типизацией пути.
  const get = client.GET as unknown as RawCall
  const post = client.POST as unknown as RawCall

  return {
    listTemplates() {
      return unwrap<TemplateView[]>(() =>
        client.GET('/api/v1/templates', REQUEST_INIT),
      )
    },

    removeTemplate(reference) {
      return unwrap<Operation>(() =>
        client.POST('/api/v1/templates/remove', {
          ...REQUEST_INIT,
          body: { reference },
        }),
      )
    },

    exportImage(imageId) {
      return unwrap<Operation>(() =>
        client.POST('/api/v1/images/{image_id}/export', {
          ...REQUEST_INIT,
          params: { path: { image_id: imageId } },
        }),
      )
    },

    importTemplate(path, replace = false) {
      return unwrap<Operation>(() =>
        client.POST('/api/v1/templates/import', {
          ...REQUEST_INIT,
          body: { path, replace: replace === true },
        }),
      )
    },

    listTars() {
      return unwrap<TarView[]>(() => client.GET('/api/v1/tars', REQUEST_INIT))
    },

    removeTars(names) {
      return unwrap<TarRemoveResult[]>(() =>
        client.POST('/api/v1/tars/remove', {
          ...REQUEST_INIT,
          body: { names },
        }),
      )
    },

    copyTar(name, body) {
      return unwrap<Operation>(() =>
        post('/api/v1/tars/{name}/copy', {
          ...REQUEST_INIT,
          params: { path: { name } },
          body,
        }),
      )
    },

    publishTars(body) {
      return unwrap<Operation>(() =>
        post('/api/v1/tars/publish', {
          ...REQUEST_INIT,
          body,
        }),
      )
    },

    releaseStatus() {
      return unwrap<ReleaseStatus>(() =>
        get('/api/v1/release/status', REQUEST_INIT),
      )
    },

    zipKit(imageId) {
      return unwrap<KitZipView>(() =>
        post('/api/v1/images/{image_id}/kit/zip', {
          ...REQUEST_INIT,
          params: { path: { image_id: imageId } },
        }),
      )
    },

    publishKit(imageId, body) {
      return unwrap<Operation>(() =>
        post('/api/v1/images/{image_id}/kit/publish', {
          ...REQUEST_INIT,
          params: { path: { image_id: imageId } },
          body,
        }),
      )
    },
  }
}

// ---------------------------------------------------------------------------
// Режим-заглушка (VITE_API_MODE=mock): записи fixtures/sbx/template-ls.json
// без служебных образов сборщика; тары пусты, действия недоступны в демо.
// ---------------------------------------------------------------------------

interface MockTemplateRecord {
  repository: string
  tag: string
  digest: string
  flavor: string | null
  size: number
  createdAt: string
}

/** Записи template-ls.json без `…/sbx-kit-src` и `…/sandbox-kit-assembled` */
const MOCK_TEMPLATE_RECORDS: readonly MockTemplateRecord[] = [
  {
    repository: '127.0.0.1:8083/bigclean',
    tag: '2',
    digest:
      'sha256:f3f88e56b4b823544826cc2471008155d463f1fcc36c54c8d933aaf98f1a1542',
    flavor: null,
    size: 2516970207,
    createdAt: '2026-12-14T15:08:16Z',
  },
  {
    repository: '127.0.0.1:8083/dotnet10',
    tag: '1.0.0',
    digest:
      'sha256:8b2fc542416369026e1d438ad35bc7ba47f099ce05778942e5654a10250e0a08',
    flavor: 'opencode',
    size: 1463351868,
    createdAt: '2026-12-13T08:07:42Z',
  },
  {
    repository: '127.0.0.1:8083/dotnet10-kit',
    tag: '1.0.0',
    digest:
      'sha256:70eb4d6151290db8409e666539cb34d5ff7e791107d8175bacef06b2e7a77a2e',
    flavor: 'opencode',
    size: 1397678562,
    createdAt: '2026-12-14T15:16:29Z',
  },
  {
    repository: '127.0.0.1:8083/synth',
    tag: '1',
    digest:
      'sha256:bab490b87259976e884ccf1de29e528cf6c0bd47bc07ec687d2fc3f2621cefa8',
    flavor: null,
    size: 4965,
    createdAt: '2026-12-14T15:04:32Z',
  },
  {
    repository: 'docker.io/library/corp-opencode-serve',
    tag: 'v1',
    digest:
      'sha256:d46e8e3bb2b0fcd63092ac6988d22364b935939b358bbb2cbabd9fbf53074aa6',
    flavor: 'opencode',
    size: 1263287772,
    createdAt: '2026-12-11T09:58:04Z',
  },
  {
    repository: 'docker.io/library/dotnet10',
    tag: '1.0.0',
    digest:
      'sha256:0b8efc4b0495e63e64cf536f0d1f1b20370646ffd2a99fd604f9d21d5ee66bb8',
    flavor: 'opencode',
    size: 1539819044,
    createdAt: '2026-12-13T14:19:12Z',
  },
]

/** Образы мира-заглушки (world.ts): имя и версия */
const MOCK_IMAGES: readonly { name: string; version: string }[] = [
  { name: 'opencode', version: '0.1.0' },
  { name: 'dotnet10', version: '1.0.0' },
  { name: 'legacy', version: '0.9.9' },
]

/** Песочницы мира-заглушки (ls.json/inspect.json): имя, образ и digest */
const MOCK_SANDBOXES: readonly {
  name: string
  image: string
  imageDigest: string
}[] = [
  {
    name: 'dotnet10',
    image: 'sandbox-kit-assembled:f077195d569e4632',
    imageDigest:
      'sha256:0b8efc4b0495e63e64cf536f0d1f1b20370646ffd2a99fd604f9d21d5ee66bb8',
  },
]

function qualifyRepository(repository: string): string {
  const first = repository.split('/')[0] ?? ''
  if (first.includes('.') || first.includes(':') || first === 'localhost') {
    return repository
  }
  return `docker.io/library/${repository}`
}

function templateReference(repository: string, tag: string): string {
  const qualified = qualifyRepository(repository)
  return tag === '' ? qualified : `${qualified}:${tag}`
}

function mockTemplates(): TemplateView[] {
  return MOCK_TEMPLATE_RECORDS.map((record) => {
    const repositoryName = record.repository.split('/').at(-1) ?? ''
    const images = MOCK_IMAGES.filter(
      (image) => image.version === record.tag && image.name === repositoryName,
    ).map((image) => image.name)
    const sandboxes = MOCK_SANDBOXES.filter(
      (sandbox) =>
        sandbox.imageDigest === record.digest ||
        (record.tag !== '' && sandbox.image.endsWith(`:${record.tag}`)),
    ).map((sandbox) => sandbox.name)
    return {
      reference: templateReference(record.repository, record.tag),
      repository: record.repository,
      tag: record.tag,
      digest: record.digest,
      size: record.size,
      flavor: record.flavor,
      createdAt: record.createdAt,
      images,
      sandboxes,
    }
  })
}

function mockDemoError(): ApiError {
  return new ApiError(409, {
    code: 'sbx.demo_no_record',
    params: {},
    technical: 'mock: changing templates is unavailable in demo',
    details: [],
    hints: [],
    output: '',
  })
}

/** Домен шаблонов и таров без ядра: записи template-ls.json в памяти */
export function createMockDistributionApi(): DistributionApi {
  return {
    async listTemplates() {
      return mockTemplates()
    },

    async removeTemplate() {
      throw mockDemoError()
    },

    async exportImage() {
      throw mockDemoError()
    },

    async importTemplate() {
      throw mockDemoError()
    },

    async listTars() {
      return []
    },

    async removeTars() {
      throw mockDemoError()
    },

    async copyTar() {
      throw mockDemoError()
    },

    async publishTars() {
      throw mockDemoError()
    },

    async releaseStatus() {
      return { available: true, loggedIn: true, account: 'demo' }
    },

    async zipKit() {
      throw mockDemoError()
    },

    async publishKit() {
      throw mockDemoError()
    },
  }
}
