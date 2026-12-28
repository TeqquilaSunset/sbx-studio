// Тесты домена предпросмотра рендера: маршруты manifest и file с ревизией
// current/previous, ошибки ядра и режим-заглушка (содержимое из contents
// манифеста, предыдущего рендера у заглушки нет).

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
import { ApiError } from './errors'
import { createMockApi } from './mock/mock-api'
import { resetMockLibrary } from './mock/world'

type FetchLike = MockInstance<typeof globalThis.fetch>

const jsonResponse = (data: unknown, status = 200): Response =>
  new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json' },
  })

function lastUrl(fetchMock: FetchLike): URL {
  const call = fetchMock.mock.calls.at(-1) as [RequestInfo | URL, RequestInit?]
  const [input] = call
  if (input instanceof Request) return new URL(input.url)
  return new URL(String(input))
}

function errorResponse(
  code: string,
  params: Record<string, string>,
  status = 404,
): Response {
  return jsonResponse(
    {
      error: {
        code,
        params,
        technical: code,
        details: [],
        hints: [],
        output: '',
      },
    },
    status,
  )
}

describe('HTTP-домен предпросмотра рендера', () => {
  let fetchMock: FetchLike

  beforeEach(() => {
    fetchMock = vi.fn(async () => jsonResponse({})) as unknown as FetchLike
    vi.stubGlobal('fetch', fetchMock)
    // openapi-fetch строит Request с относительным адресом — нужен базовый URL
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

  it('манифест и файл: маршруты и ревизия, по умолчанию current', async () => {
    const api = createHttpApi()

    await api.readImageRenderManifest('img')
    let url = lastUrl(fetchMock)
    expect(url.pathname).toBe('/api/v1/images/img/render/manifest')
    expect(url.searchParams.get('revision')).toBe('current')

    await api.readImageRenderManifest('img', 'previous')
    url = lastUrl(fetchMock)
    expect(url.pathname).toBe('/api/v1/images/img/render/manifest')
    expect(url.searchParams.get('revision')).toBe('previous')

    await api.readImageRenderFile('img', 'kit.yaml')
    url = lastUrl(fetchMock)
    expect(url.pathname).toBe('/api/v1/images/img/render/file')
    expect(url.searchParams.get('path')).toBe('kit.yaml')
    expect(url.searchParams.get('revision')).toBe('current')

    await api.readImageRenderFile('img', 'kit.yaml', 'previous')
    url = lastUrl(fetchMock)
    expect(url.pathname).toBe('/api/v1/images/img/render/file')
    expect(url.searchParams.get('path')).toBe('kit.yaml')
    expect(url.searchParams.get('revision')).toBe('previous')
  })

  it('ошибки ядра приходят ApiError с кодом и статусом', async () => {
    const api = createHttpApi()

    fetchMock.mockResolvedValueOnce(
      errorResponse('render.previous_missing', { name: 'img' }),
    )
    await expect(
      api.readImageRenderManifest('img', 'previous'),
    ).rejects.toSatisfy(
      (caught: unknown) =>
        caught instanceof ApiError &&
        caught.status === 404 &&
        caught.body.code === 'render.previous_missing' &&
        caught.body.params?.name === 'img',
    )

    fetchMock.mockResolvedValueOnce(
      errorResponse('render.file_not_found', { path: 'kit.yaml' }),
    )
    await expect(api.readImageRenderFile('img', 'kit.yaml')).rejects.toSatisfy(
      (caught: unknown) =>
        caught instanceof ApiError &&
        caught.status === 404 &&
        caught.body.code === 'render.file_not_found' &&
        caught.body.params?.path === 'kit.yaml',
    )
  })
})

describe('заглушка предпросмотра рендера', () => {
  beforeEach(() => {
    resetMockLibrary()
  })

  it('текущий манифест и файл из contents, previous — 404 previous_missing', async () => {
    const api = createMockApi()

    await expect(api.readImageRenderManifest('dotnet10')).rejects.toSatisfy(
      (caught: unknown) =>
        caught instanceof ApiError &&
        caught.status === 404 &&
        caught.body.code === 'render.not_rendered',
    )

    const submitted = await api.submitImageRender('dotnet10')
    expect(submitted.status).toBe('succeeded')

    const manifest = await api.readImageRenderManifest('dotnet10')
    expect(manifest.image.name).toBe('dotnet10')
    expect(manifest.outputs['kit.yaml']).toBeDefined()
    expect(await api.readImageRenderManifest('dotnet10', 'current')).toEqual(
      manifest,
    )

    expect(await api.readImageRenderFile('dotnet10', 'kit.yaml')).toEqual({
      path: 'kit.yaml',
      content: manifest.contents?.['kit.yaml'],
      truncated: false,
      binary: false,
    })

    await expect(
      api.readImageRenderManifest('dotnet10', 'previous'),
    ).rejects.toSatisfy(
      (caught: unknown) =>
        caught instanceof ApiError &&
        caught.status === 404 &&
        caught.body.code === 'render.previous_missing' &&
        caught.body.params?.name === 'dotnet10',
    )
    await expect(
      api.readImageRenderFile('dotnet10', 'kit.yaml', 'previous'),
    ).rejects.toSatisfy(
      (caught: unknown) =>
        caught instanceof ApiError &&
        caught.status === 404 &&
        caught.body.code === 'render.previous_missing',
    )
    await expect(
      api.readImageRenderFile('dotnet10', 'ghost.txt'),
    ).rejects.toSatisfy(
      (caught: unknown) =>
        caught instanceof ApiError &&
        caught.status === 404 &&
        caught.body.code === 'render.file_not_found' &&
        caught.body.params?.path === 'ghost.txt',
    )
    await expect(api.readImageRenderManifest('ghost')).rejects.toSatisfy(
      (caught: unknown) =>
        caught instanceof ApiError &&
        caught.status === 404 &&
        caught.body.code === 'render.image_not_found',
    )
    await expect(
      api.readImageRenderFile('ghost', 'kit.yaml'),
    ).rejects.toSatisfy(
      (caught: unknown) =>
        caught instanceof ApiError &&
        caught.status === 404 &&
        caught.body.code === 'render.image_not_found',
    )
  })
})
