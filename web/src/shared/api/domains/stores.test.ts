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
      () =>
        stores.fetchFromStore('corp-nexus', {
          image: 'dotnet10',
          version: '0.9.0',
        }),
      () =>
        stores.publishToStore('corp-nexus', {
          image: 'dotnet10',
          version: '1.0.0',
        }),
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

  it('каталог демо-хранилищ: выпуски с наличием и публикацией', async () => {
    const stores = createMockStoresApi()

    const nexus = await stores.catalog('corp-nexus')
    expect(nexus.store).toBe('corp-nexus')
    expect(nexus.items.map((item) => `${item.image}:${item.version}`)).toEqual([
      'dotnet10:1.0.0',
      'dotnet10:0.9.0',
      'corp-oc:1.0.0',
    ])
    expect(nexus.items[0]).toMatchObject({
      image: 'dotnet10',
      version: '1.0.0',
      title: '.NET 10 SDK + OpenCode',
      present: true,
      published: true,
      reference: 'nexus.corp.local:8443/sbx/dotnet10:1.0.0',
    })
    expect(nexus.items[0]?.digest).toMatch(/^sha256:[0-9a-f]{64}$/)
    expect(nexus.items[1]).toMatchObject({ present: false, published: false })
    expect(nexus.items[2]).toMatchObject({ image: 'corp-oc', present: false })

    const backup = await stores.catalog('backup-tars')
    expect(
      backup.items.find((item) => item.image === 'opencode')?.present,
    ).toBe(true)
    expect(backup.items.find((item) => item.image === 'legacy')?.present).toBe(
      false,
    )

    await expect(stores.catalog('missing')).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof ApiError &&
        error.status === 404 &&
        error.body.code === 'store.not_found',
    )
  })

  it('предпросмотр паспорта: состав, анонимность и неизвестный образ', async () => {
    const stores = createMockStoresApi()

    const preview = await stores.publishPreview('corp-nexus', 'dotnet10')
    expect(preview).toMatchObject({
      store: 'corp-nexus',
      storeTitle: 'Корпоративный Nexus',
      image: 'dotnet10',
      version: '1.0.0',
      title: '.NET 10 SDK + OpenCode',
      anonymous: false,
    })
    expect(preview.passport).toMatchObject({
      schema: 1,
      image: 'dotnet10',
      version: '1.0.0',
      agentKind: 'opencode',
      agentRelease: '2.5.0',
      serverPort: 4096,
      env: ['DOTNET_CLI_TELEMETRY_OPTOUT'],
      provider: 'zai',
      certificates: [],
    })
    expect(preview.passport.networkAllow).toContain('api.nuget.org')

    const anonymous = await stores.publishPreview('backup-tars', 'opencode')
    expect(anonymous.anonymous).toBe(true)
    expect(anonymous.passport.provider).toBeNull()

    await expect(
      stores.publishPreview('corp-nexus', 'missing'),
    ).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof ApiError &&
        error.status === 404 &&
        error.body.code === 'render.image_not_found',
    )
  })

  it('состояние публикаций: фильтры по образу и хранилищу, отметка устаревшей', async () => {
    const stores = createMockStoresApi()

    const all = await stores.publications()
    expect(all.length).toBe(9)
    const dotnet = await stores.publications('dotnet10')
    expect(dotnet.length).toBeGreaterThan(0)
    expect(dotnet.every((item) => item.image === 'dotnet10')).toBe(true)
    const corp = await stores.publications(undefined, 'corp-nexus')
    expect(corp).toHaveLength(3)
    expect(
      corp.every((item) => item.storeTitle === 'Корпоративный Nexus'),
    ).toBe(true)
    const opencode = await stores.publications('opencode', 'backup-tars')
    expect(opencode).toHaveLength(1)
    expect(opencode[0]).toMatchObject({
      storeTitle: 'Резервные тары',
      stale: true,
      version: '0.1.0',
    })
  })

  it('редактируемая заглушка: импорт и публикация меняют каталог и публикации', async () => {
    const stores = createMockStoresApi({ interactive: true })

    const fetched = await stores.fetchFromStore('corp-nexus', {
      image: 'dotnet10',
      version: '0.9.0',
    })
    expect(fetched.type).toBe('store.fetch')
    expect(fetched.steps?.map((step) => step.id)).toEqual([
      'download',
      'verify',
      'load',
      'image',
    ])
    expect(
      (await stores.catalog('corp-nexus')).items.find(
        (item) => item.version === '0.9.0',
      )?.present,
    ).toBe(true)

    await expect(
      stores.fetchFromStore('corp-nexus', {
        image: 'dotnet10',
        version: '0.9.0',
      }),
    ).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof ApiError &&
        error.status === 409 &&
        error.body.code === 'store.already_present',
    )
    await expect(
      stores.fetchFromStore('corp-nexus', {
        image: 'dotnet10',
        version: '9.9.9',
      }),
    ).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof ApiError &&
        error.status === 404 &&
        error.body.code === 'store.release_not_found',
    )

    await expect(
      stores.publishToStore('corp-nexus', {
        image: 'dotnet10',
        version: '1.0.0',
      }),
    ).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof ApiError &&
        error.status === 409 &&
        error.body.code === 'store.tag_exists' &&
        error.body.params?.version === '1.0.0',
    )
    await expect(
      stores.publishToStore('corp-nexus', {
        image: 'dotnet10',
        version: '1.0.0',
        replace: true,
      }),
    ).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof ApiError &&
        error.status === 400 &&
        error.body.code === 'store.replace_unconfirmed',
    )

    const published = await stores.publishToStore('corp-nexus', {
      image: 'dotnet10',
      version: '1.1.0',
    })
    expect(published.type).toBe('store.publish')
    expect(published.steps?.map((step) => step.id)).toEqual([
      'prepare',
      'passport',
      'upload',
      'verify',
      'record',
    ])
    expect(published.progress?.unit).toBe('bytes')
    const catalogAfter = await stores.catalog('corp-nexus')
    expect(
      catalogAfter.items.find((item) => item.version === '1.1.0'),
    ).toMatchObject({
      image: 'dotnet10',
      title: '.NET 10 SDK + OpenCode',
      present: true,
      published: true,
    })
    expect(
      (await stores.publications('dotnet10', 'corp-nexus')).find(
        (item) => item.version === '1.1.0',
      ),
    ).toMatchObject({ stale: false, storeTitle: 'Корпоративный Nexus' })

    const replaced = await stores.publishToStore('corp-nexus', {
      image: 'dotnet10',
      version: '1.0.0',
      replace: true,
      confirmedTag: '1.0.0',
    })
    expect(replaced.type).toBe('store.publish')

    stores.markImageStale('dotnet10')
    expect(
      (await stores.publications('dotnet10')).every((item) => item.stale),
    ).toBe(true)

    await stores.deleteStore('backup-tars')
    expect(await stores.publications(undefined, 'backup-tars')).toHaveLength(0)
    await expect(stores.catalog('backup-tars')).rejects.toSatisfy(
      (error: unknown) => error instanceof ApiError && error.status === 404,
    )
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

  it('паспорт выпуска до импорта и «использовать без загрузки»', async () => {
    const stores = createMockStoresApi({ interactive: true })

    const passport = await stores.releasePassport(
      'corp-nexus',
      'dotnet10',
      '0.9.0',
    )
    expect(passport).toMatchObject({
      store: 'corp-nexus',
      storeTitle: 'Корпоративный Nexus',
      reference: 'nexus.corp.local:8443/sbx/dotnet10:0.9.0',
    })
    expect(passport.passport).toMatchObject({
      image: 'dotnet10',
      version: '0.9.0',
      agentKind: 'opencode',
      serverPort: 4096,
    })
    await expect(
      stores.releasePassport('corp-nexus', 'dotnet10', '9.9.9'),
    ).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof ApiError &&
        error.status === 404 &&
        error.body.code === 'store.passport_unavailable',
    )

    const used = await stores.useRelease('corp-nexus', {
      image: 'dotnet10',
      version: '0.9.0',
    })
    expect(used).toMatchObject({
      store: 'corp-nexus',
      image: 'dotnet10',
      version: '0.9.0',
      created: true,
      updated: false,
    })
    await expect(
      stores.useRelease('corp-nexus', { image: 'dotnet10', version: '0.9.0' }),
    ).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof ApiError &&
        error.status === 409 &&
        error.body.code === 'image.already_exists' &&
        error.body.params?.name === 'dotnet10',
    )
    const replaced = await stores.useRelease('corp-nexus', {
      image: 'dotnet10',
      version: '0.9.0',
      replace: true,
    })
    expect(replaced).toMatchObject({ created: false, updated: true })
    await expect(
      stores.useRelease('backup-tars', { image: 'dotnet10', version: '0.9.0' }),
    ).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof ApiError &&
        error.status === 400 &&
        error.body.code === 'store.kind_unsupported',
    )

    const demo = createMockStoresApi()
    await expect(
      demo.releasePassport('corp-nexus', 'dotnet10', '0.9.0'),
    ).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof ApiError &&
        error.status === 409 &&
        error.body.code === 'system.demo',
    )
    await expect(
      demo.useRelease('corp-nexus', { image: 'dotnet10', version: '0.9.0' }),
    ).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof ApiError &&
        error.status === 409 &&
        error.body.code === 'system.demo',
    )
  })

  it('запуск из каталога: одна операция catalog.launch, в демо — system.demo', async () => {
    const stores = createMockStoresApi({ interactive: true })
    const launched = await stores.launchCatalogRelease({
      storeId: 'corp-nexus',
      image: 'dotnet10',
      version: '0.9.0',
    })
    expect(launched.type).toBe('catalog.launch')
    expect(launched.object).toBe('dotnet10:0.9.0')
    expect(launched.steps?.map((step) => step.id)).toEqual([
      'image',
      'profile',
      'key',
      'launch',
      'open',
    ])

    await expect(
      stores.launchCatalogRelease({
        storeId: 'corp-nexus',
        image: 'dotnet10',
        version: '9.9.9',
      }),
    ).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof ApiError &&
        error.status === 404 &&
        error.body.code === 'store.release_not_found',
    )

    const demo = createMockStoresApi()
    await expect(
      demo.launchCatalogRelease({
        storeId: 'corp-nexus',
        image: 'dotnet10',
        version: '0.9.0',
      }),
    ).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof ApiError &&
        error.status === 409 &&
        error.body.code === 'system.demo',
    )
  })

  it('запуск из каталога: сценарий «нужен ключ» падает provider.key_missing', async () => {
    const stores = createMockStoresApi({
      interactive: true,
      launchKeyMissing: (body) =>
        body.image === 'dotnet10' && body.version === '0.9.0'
          ? { provider: 'demo-cloud', env: 'DEMO_CLOUD_API_KEY' }
          : null,
    })

    const failed = await stores.launchCatalogRelease({
      storeId: 'corp-nexus',
      image: 'dotnet10',
      version: '0.9.0',
    })
    expect(failed.status).toBe('failed')
    expect(failed.error?.code).toBe('provider.key_missing')
    expect(failed.error?.params).toEqual({
      provider: 'demo-cloud',
      env: 'DEMO_CLOUD_API_KEY',
    })
    expect(failed.error?.hints).toEqual(['provider.hint.add_key'])
    expect(failed.steps?.find((step) => step.id === 'key')?.status).toBe(
      'failed',
    )
    expect(failed.steps?.find((step) => step.id === 'launch')?.status).toBe(
      'succeeded',
    )

    const launched = await stores.launchCatalogRelease({
      storeId: 'corp-nexus',
      image: 'dotnet10',
      version: '1.0.0',
    })
    expect(launched.status).toBe('succeeded')
  })

  it('профиль компании: в обычной заглушке профиля нет, применение недоступно', async () => {
    const stores = createMockStoresApi()

    const summary = await stores.getCompanyProfile('corp-nexus')
    expect(summary).toMatchObject({ found: false, title: null, digest: null })

    const preview = await stores.getCompanyProfilePreview('corp-nexus')
    expect(preview).toMatchObject({
      found: false,
      storeId: 'corp-nexus',
      changes: [],
      applied: false,
    })

    await expect(stores.applyCompanyProfile('corp-nexus')).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof ApiError &&
        error.status === 409 &&
        error.body.code === 'system.demo',
    )
  })

  it('редактируемая заглушка: профиль у корпоративного Nexus, предпросмотр и применение', async () => {
    const stores = createMockStoresApi({ interactive: true })

    const summary = await stores.getCompanyProfile('corp-nexus')
    expect(summary).toMatchObject({
      found: true,
      title: 'Профиль компании «Демо»',
      version: '2027.01',
      updatedAt: '2027-01-01T10:00:00Z',
    })
    expect(summary.digest).toMatch(/^sha256:[0-9a-f]{64}$/)
    expect((await stores.getCompanyProfile('backup-tars')).found).toBe(false)

    const preview = await stores.getCompanyProfilePreview('corp-nexus')
    expect(preview).toMatchObject({
      found: true,
      storeId: 'corp-nexus',
      title: 'Профиль компании «Демо»',
      version: '2027.01',
      applied: false,
    })
    const changed = (preview.changes ?? []).filter((item) => item.changed)
    expect(changed.map((item) => item.id)).toEqual([
      'sbx.proxy',
      'sbx.noProxy',
      'app.proxyBypass',
    ])
    expect(
      preview.changes?.find((item) => item.id === 'sbx.telemetry'),
    ).toMatchObject({ current: false, target: false, changed: false })

    const operation = await stores.applyCompanyProfile('corp-nexus')
    expect(operation.type).toBe('company.apply')
    expect(operation.object).toBe('corp-nexus')
    expect(operation.status).toBe('succeeded')
    expect(operation.title).toEqual({
      code: 'op.company.apply',
      params: { store: 'Корпоративный Nexus' },
    })
    expect(operation.steps?.map((step) => step.id)).toEqual([
      'profile',
      'sbx',
      'app',
      'certificates',
      'providers',
      'applied',
    ])
    expect(operation.steps?.find((step) => step.id === 'sbx')?.detail).toEqual({
      requiresRestart: true,
    })
    expect(
      operation.steps?.find((step) => step.id === 'applied')?.detail,
    ).toMatchObject({ requiresRestart: true, version: '2027.01' })
    expect(operation.steps?.find((step) => step.id === 'app')?.detail).toEqual({
      applied: ['app.proxyBypass'],
      already: ['app.defaultResources'],
    })

    const applied = await stores.getCompanyProfilePreview('corp-nexus')
    expect(applied.applied).toBe(true)
    expect((applied.changes ?? []).every((item) => !item.changed)).toBe(true)

    await expect(stores.applyCompanyProfile('backup-tars')).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof ApiError &&
        error.status === 404 &&
        error.body.code === 'company.profile_not_found',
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
        const data =
          path === '/api/v1/stores'
            ? []
            : path === '/api/v1/stores/{store_id}/catalog'
              ? {
                  store: 'corp-nexus',
                  checkedAt: '2026-12-16T10:00:00.000Z',
                  items: [],
                }
              : path === '/api/v1/stores/{store_id}/publish-preview'
                ? {
                    store: 'corp-nexus',
                    storeTitle: 'Корпоративный Nexus',
                    image: 'dotnet10',
                    version: '1.0.0',
                    title: '.NET 10 SDK + OpenCode',
                    anonymous: false,
                    passport: {
                      schema: 1,
                      image: 'dotnet10',
                      version: '1.0.0',
                      title: '.NET 10 SDK + OpenCode',
                      agentKind: 'opencode',
                      agentRelease: '2.5.0',
                      serverPort: 4096,
                      networkAllow: [],
                      env: [],
                      provider: null,
                      certificates: [],
                      sbxVersion: 'v0.56.0',
                      librarySchema: 1,
                      createdAt: null,
                      size: null,
                      sha256: null,
                    },
                  }
                : path === '/api/v1/publications'
                  ? []
                  : path === '/api/v1/stores/{store_id}/company-profile'
                    ? {
                        found: true,
                        title: 'Профиль компании «Демо»',
                        version: '2027.01',
                        updatedAt: '2027-01-01T10:00:00Z',
                        digest: 'sha256:demo',
                      }
                    : path ===
                        '/api/v1/stores/{store_id}/company-profile/preview'
                      ? {
                          found: true,
                          storeId: 'corp-nexus',
                          title: 'Профиль компании «Демо»',
                          version: '2027.01',
                          updatedAt: '2027-01-01T10:00:00Z',
                          digest: 'sha256:demo',
                          changes: [],
                          applied: false,
                        }
                      : envelope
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

  it('каталог, импорт, публикация, предпросмотр и публикации — новые маршруты', async () => {
    const { client, calls, unwrap } = makeClient()
    const stores = createHttpStoresApi({ client, unwrap })

    const catalog = await stores.catalog('corp-nexus')
    expect(catalog.store).toBe('corp-nexus')
    await stores.fetchFromStore('corp-nexus', {
      image: 'dotnet10',
      version: '0.9.0',
    })
    await stores.publishToStore('corp-nexus', {
      image: 'dotnet10',
      version: '1.0.0',
    })
    await stores.publishToStore('corp-nexus', {
      image: 'dotnet10',
      version: '1.0.0',
      replace: true,
      confirmedTag: '1.0.0',
    })
    const preview = await stores.publishPreview('corp-nexus', 'dotnet10')
    expect(preview.version).toBe('1.0.0')
    await stores.publishPreview('corp-nexus', 'dotnet10', '1.0.0')
    await stores.publications()
    await stores.publications('dotnet10', 'corp-nexus')

    expect(calls.map((call) => `${call.method} ${call.path}`)).toEqual([
      'GET /api/v1/stores/{store_id}/catalog',
      'POST /api/v1/stores/{store_id}/fetch',
      'POST /api/v1/stores/{store_id}/publish',
      'POST /api/v1/stores/{store_id}/publish',
      'GET /api/v1/stores/{store_id}/publish-preview',
      'GET /api/v1/stores/{store_id}/publish-preview',
      'GET /api/v1/publications',
      'GET /api/v1/publications',
    ])
    expect(calls[0]?.init?.params).toEqual({ path: { store_id: 'corp-nexus' } })
    expect(calls[1]?.init?.params).toEqual({ path: { store_id: 'corp-nexus' } })
    expect(calls[1]?.init?.body).toEqual({
      image: 'dotnet10',
      version: '0.9.0',
    })
    expect(calls[2]?.init?.body).toEqual({
      image: 'dotnet10',
      version: '1.0.0',
    })
    expect(calls[3]?.init?.body).toEqual({
      image: 'dotnet10',
      version: '1.0.0',
      replace: true,
      confirmedTag: '1.0.0',
    })
    expect(calls[4]?.init?.params).toEqual({
      path: { store_id: 'corp-nexus' },
      query: { image: 'dotnet10' },
    })
    expect(calls[5]?.init?.params).toEqual({
      path: { store_id: 'corp-nexus' },
      query: { image: 'dotnet10', version: '1.0.0' },
    })
    expect(calls[6]?.init?.params).toEqual({ query: {} })
    expect(calls[7]?.init?.params).toEqual({
      query: { image: 'dotnet10', store: 'corp-nexus' },
    })
    for (const call of calls) {
      expect(call.init?.credentials).toBe('same-origin')
    }
  })

  it('паспорт выпуска и «использовать без загрузки» — новые маршруты', async () => {
    const { client, calls, unwrap } = makeClient()
    const stores = createHttpStoresApi({ client, unwrap })

    await stores.releasePassport('corp-nexus', 'dotnet10', '0.9.0')
    await stores.useRelease('corp-nexus', {
      image: 'dotnet10',
      version: '0.9.0',
      replace: true,
    })

    expect(calls.map((call) => `${call.method} ${call.path}`)).toEqual([
      'GET /api/v1/stores/{store_id}/catalog/passport',
      'POST /api/v1/stores/{store_id}/use',
    ])
    expect(calls[0]?.init?.params).toEqual({
      path: { store_id: 'corp-nexus' },
      query: { image: 'dotnet10', version: '0.9.0' },
    })
    expect(calls[1]?.init?.params).toEqual({
      path: { store_id: 'corp-nexus' },
    })
    expect(calls[1]?.init?.body).toEqual({
      image: 'dotnet10',
      version: '0.9.0',
      replace: true,
    })
    for (const call of calls) {
      expect(call.init?.credentials).toBe('same-origin')
    }
  })

  it('запуск из каталога — POST /catalog/launch с телом выпуска', async () => {
    const { client, calls, unwrap } = makeClient()
    const stores = createHttpStoresApi({ client, unwrap })

    const launched = await stores.launchCatalogRelease({
      storeId: 'corp-nexus',
      image: 'dotnet10',
      version: '0.9.0',
    })

    expect(launched.id).toBe('op_1')
    expect(calls.map((call) => `${call.method} ${call.path}`)).toEqual([
      'POST /api/v1/catalog/launch',
    ])
    expect(calls[0]?.init?.body).toEqual({
      storeId: 'corp-nexus',
      image: 'dotnet10',
      version: '0.9.0',
    })
    expect(calls[0]?.init?.credentials).toBe('same-origin')
  })

  it('профиль компании — GET summary, GET preview и POST apply', async () => {
    const { client, calls, unwrap } = makeClient()
    const stores = createHttpStoresApi({ client, unwrap })

    const summary = await stores.getCompanyProfile('corp-nexus')
    expect(summary.found).toBe(true)
    const preview = await stores.getCompanyProfilePreview('corp-nexus')
    expect(preview.found).toBe(true)
    const operation = await stores.applyCompanyProfile('corp-nexus')
    expect(operation.id).toBe('op_1')

    expect(calls.map((call) => `${call.method} ${call.path}`)).toEqual([
      'GET /api/v1/stores/{store_id}/company-profile',
      'GET /api/v1/stores/{store_id}/company-profile/preview',
      'POST /api/v1/stores/{store_id}/company-profile/apply',
    ])
    for (const call of calls) {
      expect(call.init?.params).toEqual({ path: { store_id: 'corp-nexus' } })
      expect(call.init?.credentials).toBe('same-origin')
    }
  })
})
