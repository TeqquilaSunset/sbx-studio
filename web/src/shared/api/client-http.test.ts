// Тесты HTTP-клиента против контракта ядра 10.4.2: каждый мутирующий запрос
// (POST/PUT/PATCH/DELETE) обязан нести заголовок `X-Sbx-Studio: 1` — без него
// ядро отвечает 403 auth.state_header_required. Дефект ловится здесь:
// режим-заглушка заголовков не видит (SbxApi не передаёт HTTP-слой).

import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type MockInstance,
} from 'vitest'

import { createHttpApi } from './client'

type FetchLike = MockInstance<typeof globalThis.fetch>

const jsonResponse = (data: unknown, status = 200): Response => {
  const body = JSON.stringify(data)
  return new Response(body, {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

const emptyResponse = (status = 204): Response => new Response(null, { status })

/** Последний вызов fetch: адрес, метод и заголовки запроса */
function lastCall(fetchMock: FetchLike): {
  url: string
  method: string
  header: string | null
} {
  const call = fetchMock.mock.calls.at(-1)
  const [input, init] = call as [RequestInfo | URL, RequestInit?]
  if (input instanceof Request) {
    return {
      url: input.url,
      method: input.method,
      header: input.headers.get('x-sbx-studio'),
    }
  }
  const headers = new Headers(init?.headers)
  return {
    url: String(input),
    method: init?.method ?? 'GET',
    header: headers.get('x-sbx-studio'),
  }
}

describe('HTTP-клиент: заголовок состояния на мутирующих запросах (10.4.2)', () => {
  let fetchMock: FetchLike

  beforeEach(() => {
    fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      // Содержание ответа тестам не важно: проверяются заголовки запроса
      const method = init?.method ?? 'GET'
      if (method === 'GET') return jsonResponse({ authenticated: true })
      if (method === 'DELETE') return emptyResponse(204)
      return jsonResponse({})
    }) as unknown as FetchLike
    vi.stubGlobal('fetch', fetchMock)
    // openapi-fetch строит Request с относительным адресом — вне браузера
    // нужен базовый URL
    vi.stubGlobal(
      'Request',
      class extends Request {
        constructor(input: RequestInfo | URL, init?: RequestInit) {
          super(new URL(String(input), 'http://127.0.0.1:1'), init)
        }
      },
    )
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  const api = () => createHttpApi()

  const cases: Array<[string, () => Promise<unknown>, string]> = [
    [
      'exchangeTicket: POST /auth/session',
      () => api().exchangeTicket('ticket'),
      '/auth/session',
    ],
    [
      'cancelOperation: POST /operations/{id}/cancel',
      () => api().cancelOperation('op-1'),
      '/operations/op-1/cancel',
    ],
    [
      'repeatOperation: POST /operations/{id}/repeat',
      () => api().repeatOperation('op-1', 'demo'),
      '/operations/op-1/repeat',
    ],
    [
      'createOrAttachLibrary: POST /libraries',
      () => api().createOrAttachLibrary({ path: 'C:/lib', create: true }),
      '/libraries',
    ],
    [
      'renameLibrary: PATCH /libraries/{id}',
      () => api().renameLibrary('lib-1', 'Имя'),
      '/libraries/lib-1',
    ],
    [
      'removeLibrary: DELETE /libraries/{id}',
      () => api().removeLibrary('lib-1'),
      '/libraries/lib-1',
    ],
    [
      'validateLibrary: POST /library/validate',
      () => api().validateLibrary(),
      '/library/validate',
    ],
    [
      'saveNetworkGroup: PUT /network/groups/{id}',
      () => api().saveNetworkGroup('g', { schema: 1 }),
      '/network/groups/g',
    ],
    [
      'deleteNetworkGroup: DELETE /network/groups/{id}',
      () => api().deleteNetworkGroup('g'),
      '/network/groups/g',
    ],
    [
      'saveImage: PUT /images/{id}',
      () => api().saveImage('img', { schema: 1 }),
      '/images/img',
    ],
    [
      'submitImageValidate: POST /images/{id}/validate',
      () => api().submitImageValidate('img'),
      '/images/img/validate',
    ],
    [
      'submitImageRender: POST /images/{id}/render',
      () => api().submitImageRender('img'),
      '/images/img/render',
    ],
    [
      'refreshHealth: POST /system/health/refresh',
      () => api().refreshHealth(),
      '/system/health/refresh',
    ],
    [
      'createSandboxRule: POST /sandboxes/{name}/rules',
      () =>
        api().createSandboxRule('dotnet10', {
          decision: 'allow',
          resources: ['example.com:443'],
        }),
      '/sandboxes/dotnet10/rules',
    ],
    [
      'removeSandboxRule: DELETE /sandboxes/{name}/rules/{id}',
      () => api().removeSandboxRule('dotnet10', 'rule-1'),
      '/sandboxes/dotnet10/rules/rule-1',
    ],
    [
      'saveFileSource: PUT /library/files/source',
      () =>
        api().saveFileSource({
          path: 'images/img.yaml',
          content: 'title: x',
          baseHash: 'h',
        }),
      '/library/files/source',
    ],
    [
      'duplicateImage: POST /images/{id}/duplicate',
      () => api().duplicateImage('img', { id: 'copy', title: 'Копия' }),
      '/images/img/duplicate',
    ],
    [
      'renameImage: POST /images/{id}/rename',
      () => api().renameImage('img', { id: 'renamed' }),
      '/images/img/rename',
    ],
    [
      'deleteImage: DELETE /images/{id}',
      () => api().deleteImage('img'),
      '/images/img',
    ],
    [
      'buildImage: POST /images/{id}/build',
      () => api().buildImage('img', { template: false }),
      '/images/img/build',
    ],
    [
      'checkImage: POST /images/{id}/check',
      () => api().checkImage('img'),
      '/images/img/check',
    ],
    [
      'submitCleanup: POST /sandboxes/cleanup',
      () => api().submitCleanup({ names: ['a'] }),
      '/sandboxes/cleanup',
    ],
  ]

  for (const [label, action, pathPart] of cases) {
    it(label, async () => {
      await action()
      const call = lastCall(fetchMock)
      expect(call.url).toContain(pathPart)
      expect(call.header).toBe('1')
    })
  }

  it('deleteImage: признак confirmReferences уходит параметром запроса', async () => {
    await api().deleteImage('img')
    expect(lastCall(fetchMock).url).not.toContain('confirmReferences')
    await api().deleteImage('img', { confirmReferences: true })
    expect(lastCall(fetchMock).url).toContain('confirmReferences=true')
  })

  it('patchSettings: PATCH /settings', async () => {
    await api().patchSettings({ theme: 'dark' })
    const call = lastCall(fetchMock)
    expect(call.url).toContain('/settings')
    expect(call.header).toBe('1')
  })

  it('новые GET-маршруты этапа 3: состояния образов и предпросмотр очистки', async () => {
    await api().listImageStates()
    expect(lastCall(fetchMock).url).toContain('/api/v1/images/states')
    await api().readImageState('img')
    expect(lastCall(fetchMock).url).toContain('/api/v1/images/img/state')
    await api().cleanupPreview()
    expect(lastCall(fetchMock).url).toContain('/api/v1/sandboxes/cleanup')
  })

  it('заголовок идёт вместе с cookie того же источника', async () => {
    await api().createOrAttachLibrary({ path: 'C:/lib', create: false })
    const call = lastCall(fetchMock)
    expect(call.header).toBe('1')
    expect(call.url).toContain('/libraries')
  })
})
