// Тесты домена хранилищ образов: заглушка (демо-хранилища, проверка шагами,
// правки недоступны и доступны в редактируемом режиме) и HTTP-реализация
// (пути, тела, параметры, ключ только отдельным полем secret).

import type { Client } from 'openapi-fetch'
import { describe, expect, it } from 'vitest'

import { ApiError } from '../errors'
import type { ErrorBody, Operation, StoreDocument } from '../contracts'
import type { paths } from '../schema'
import { createHttpStoresApi, createMockStoresApi } from './stores'

const OPERATION: Operation = {
  id: 'op_1',
  type: 'store.check',
  status: 'queued',
  title: { code: 'op.store.check', params: {} },
  object: 'corp-nexus',
  queueClass: 'store:corp-nexus',
  createdAt: '2026-12-16T10:00:00.000Z',
  startedAt: null,
  finishedAt: null,
  steps: [],
  progress: null,
  cancellable: false,
  logSize: 0,
  logLines: 0,
  error: null,
}

const DOCUMENT: StoreDocument = {
  schema: 1,
  title: 'Корпоративный Nexus',
  kind: 'oci',
  endpoint: 'nexus.corp.local:8443',
  namespace: 'sbx',
  pathPrefix: '/repository/sbx-templates',
  auth: { method: 'credentials', username: 'sbx-deploy' },
  ca: 'corp-ca',
}

describe('createMockStoresApi', () => {
  it('отдаёт демо-хранилища: Nexus с учётными данными и анонимные резервные тары', async () => {
    const stores = createMockStoresApi()

    const list = await stores.listStores()
    expect(list.map((item) => item.id)).toEqual(['corp-nexus', 'backup-tars'])

    const nexus = list[0]
    expect(nexus).toMatchObject({
      title: 'Корпоративный Nexus',
      kind: 'oci',
      endpoint: 'nexus.corp.local:8443',
      namespace: 'sbx',
      auth: { method: 'credentials', username: 'sbx-deploy' },
      publicationCount: 3,
      credentialPresent: true,
    })

    const backup = list[1]
    expect(backup).toMatchObject({
      title: 'Резервные тары',
      kind: 'file',
      auth: { method: 'anonymous' },
      file: { type: 'nexus-raw', repository: 'sbx-images' },
      publicationCount: 6,
      credentialPresent: false,
    })

    const envelope = await stores.getStore('corp-nexus')
    expect(envelope.document).toMatchObject({
      schema: 1,
      title: 'Корпоративный Nexus',
      kind: 'oci',
      endpoint: 'nexus.corp.local:8443',
      namespace: 'sbx',
    })
    expect(envelope.hash).toBe(nexus?.baseHash)

    await expect(stores.getStore('missing')).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof ApiError &&
        error.status === 404 &&
        error.body.code === 'store.not_found',
    )
  })

  it('проверка соединения возвращает операцию со шагами dns, tls, auth, catalog', async () => {
    const stores = createMockStoresApi()

    const nexus = await stores.checkStore('corp-nexus')
    expect(nexus.status).toBe('succeeded')
    expect(nexus.steps?.map((step) => step.id)).toEqual([
      'dns',
      'tls',
      'auth',
      'catalog',
    ])
    expect(nexus.steps?.map((step) => step.detail?.code)).toEqual([
      'store.check.dns.ok',
      'store.check.tls.ok',
      'store.check.auth.ok',
      'store.check.catalog.ok',
    ])
    expect(nexus.steps?.[0]?.detail).toMatchObject({
      params: { host: 'nexus.corp.local' },
    })

    const backup = await stores.checkStore('backup-tars')
    expect(backup.steps?.[2]?.detail?.code).toBe('store.check.auth.anonymous')

    await expect(stores.checkStore('missing')).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof ApiError && error.body.code === 'store.not_found',
    )
  })

  it('в демо правки и удаление недоступны', async () => {
    const stores = createMockStoresApi()
    const calls: Array<() => Promise<unknown>> = [
      () => stores.saveStore('corp-nexus', DOCUMENT, 'h1'),
      () => stores.deleteStore('corp-nexus'),
    ]
    for (const call of calls) {
      await expect(call()).rejects.toSatisfy(
        (error: unknown) =>
          error instanceof ApiError &&
          error.status === 409 &&
          error.body.code === 'sbx.demo_no_record',
      )
    }
  })

  it('редактируемая заглушка сохраняет, создаёт, удаляет и проверяет основу', async () => {
    const stores = createMockStoresApi({ interactive: true })
    const existing = (await stores.listStores())[0]
    expect(existing).toBeDefined()

    // Несовпадение хеша основы — конфликт library.file_changed
    await expect(
      stores.saveStore('corp-nexus', DOCUMENT, 'stale-hash'),
    ).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof ApiError &&
        error.status === 409 &&
        error.body.code === 'library.file_changed',
    )

    // Анонимный вход и новый ключ одновременно — store.secret_invalid
    await expect(
      stores.saveStore(
        'backup-tars',
        { ...DOCUMENT, kind: 'file', auth: { method: 'anonymous' } },
        undefined,
        'key',
      ),
    ).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof ApiError && error.body.code === 'store.secret_invalid',
    )

    const fresh: StoreDocument = {
      schema: 1,
      title: 'Новое хранилище',
      kind: 'file',
      endpoint: 'https://files.corp.local',
      namespace: 'sbx',
      auth: { method: 'credentials', username: 'uploader' },
      file: { type: 's3', repository: 'sbx-bucket' },
    }
    const saved = await stores.saveStore(
      'fresh-store',
      fresh,
      undefined,
      's3cr3t',
    )
    expect(saved.hash).toContain('mock-')
    const list = await stores.listStores()
    expect(list).toHaveLength(3)
    expect(list.find((item) => item.id === 'fresh-store')).toMatchObject({
      title: 'Новое хранилище',
      credentialPresent: true,
      publicationCount: 0,
      file: { type: 's3', repository: 'sbx-bucket' },
    })

    await stores.saveStore(
      'backup-tars',
      {
        schema: 1,
        title: 'Резервные тары',
        kind: 'file',
        endpoint: 'http://files.corp.local',
        namespace: 'sbx',
        auth: { method: 'anonymous' },
        file: { type: 'webdav', repository: 'tars' },
      },
      (await stores.listStores()).find((item) => item.id === 'backup-tars')
        ?.baseHash,
    )
    const backup = (await stores.listStores()).find(
      (item) => item.id === 'backup-tars',
    )
    expect(backup?.file?.type).toBe('webdav')
    expect(backup?.credentialPresent).toBe(false)

    await stores.deleteStore('fresh-store')
    expect((await stores.listStores()).map((item) => item.id)).not.toContain(
      'fresh-store',
    )
    await expect(stores.deleteStore('fresh-store')).rejects.toSatisfy(
      (error: unknown) => error instanceof ApiError && error.status === 404,
    )
  })
})

interface CallResult {
  data?: unknown
  error?: unknown
  response: Response
}

interface Call {
  method: string
  path: string
  init?: {
    body?: unknown
    params?: unknown
    credentials?: RequestCredentials
  }
}

describe('createHttpStoresApi', () => {
  function makeClient() {
    const calls: Call[] = []
    const envelope = {
      document: { schema: 1, title: 'Корпоративный Nexus' },
      hash: 'h1',
      modifiedAt: '2026-12-16T10:00:00.000Z',
    }
    const client = {
      GET: async (path: string, init?: Call['init']): Promise<CallResult> => {
        calls.push({ method: 'GET', path, init })
        const data = path === '/api/v1/stores' ? [] : envelope
        return { data, response: new Response() }
      },
      PUT: async (path: string, init?: Call['init']): Promise<CallResult> => {
        calls.push({ method: 'PUT', path, init })
        return { data: envelope, response: new Response() }
      },
      DELETE: async (
        path: string,
        init?: Call['init'],
      ): Promise<CallResult> => {
        calls.push({ method: 'DELETE', path, init })
        return {
          data: undefined,
          response: new Response(null, { status: 204 }),
        }
      },
      POST: async (path: string, init?: Call['init']): Promise<CallResult> => {
        calls.push({ method: 'POST', path, init })
        return { data: OPERATION, response: new Response() }
      },
    } as unknown as Client<paths>
    const unwrap = async <T>(call: () => Promise<CallResult>): Promise<T> => {
      const result = await call()
      if (result.error !== undefined) {
        throw new ApiError(result.response.status, result.error as ErrorBody)
      }
      return result.data as T
    }
    return { client, calls, unwrap }
  }

  it('ходит в список, документ, сохранение, удаление и проверку', async () => {
    const { client, calls, unwrap } = makeClient()
    const stores = createHttpStoresApi({ client, unwrap })

    await stores.listStores()
    const envelope = await stores.getStore('corp-nexus')
    expect(envelope.hash).toBe('h1')
    await stores.saveStore('corp-nexus', DOCUMENT, 'h1', 's3cr3t-MARKER')
    await stores.saveStore('fresh', DOCUMENT)
    await stores.deleteStore('corp-nexus')
    const checked = await stores.checkStore('corp-nexus')
    expect(checked.id).toBe('op_1')

    expect(calls.map((call) => `${call.method} ${call.path}`)).toEqual([
      'GET /api/v1/stores',
      'GET /api/v1/stores/{store_id}',
      'PUT /api/v1/stores/{store_id}',
      'PUT /api/v1/stores/{store_id}',
      'DELETE /api/v1/stores/{store_id}',
      'POST /api/v1/stores/{store_id}/check',
    ])
    expect(calls[1]?.init?.params).toEqual({ path: { store_id: 'corp-nexus' } })
    expect(calls[2]?.init?.params).toEqual({ path: { store_id: 'corp-nexus' } })
    expect(calls[2]?.init?.body).toEqual({
      document: DOCUMENT,
      baseHash: 'h1',
      secret: 's3cr3t-MARKER',
    })
    // Новое хранилище без основы и ключа — только документ
    expect(calls[3]?.init?.body).toEqual({ document: DOCUMENT })
    expect(calls[4]?.init?.params).toEqual({ path: { store_id: 'corp-nexus' } })
    expect(calls[5]?.init?.params).toEqual({ path: { store_id: 'corp-nexus' } })
    // Cookie сессии идёт у всех вызовов
    for (const call of calls) {
      expect(call.init?.credentials).toBe('same-origin')
    }
  })

  it('ключ передаётся только при заданном secret и пустой secret не добавляется', async () => {
    const { client, calls, unwrap } = makeClient()
    const stores = createHttpStoresApi({ client, unwrap })

    await stores.saveStore('corp-nexus', DOCUMENT, 'h1')
    await stores.saveStore('corp-nexus', DOCUMENT, undefined, 'new-key')

    expect(calls[0]?.init?.body).toEqual({
      document: DOCUMENT,
      baseHash: 'h1',
    })
    expect(calls[1]?.init?.body).toEqual({
      document: DOCUMENT,
      secret: 'new-key',
    })
    expect(
      JSON.stringify(calls[0]?.init?.body as Record<string, unknown>),
    ).not.toContain('secret')
  })
})
