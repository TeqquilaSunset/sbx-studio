// Тесты домена профилей запуска: заглушка (готовый демо-профиль, CRUD и
// пароли в памяти) и HTTP-реализация (пути, тела, параметры, ошибки).

import type { Client } from 'openapi-fetch'
import { describe, expect, it, vi } from 'vitest'

import { ApiError } from '../errors'
import type {
  ErrorBody,
  Operation,
  ProfileExport,
  ProfileImportBody,
  ProfileRequest,
  ProfileView,
} from '../contracts'
import type { paths } from '../schema'
import { createHttpProfilesApi, createMockProfilesApi } from './profiles'

const NOW = new Date('2026-12-16T10:00:00.000Z')

const BASE_REQUEST: ProfileRequest = {
  schema: 1,
  id: 'my-profile',
  title: 'My profile',
  library: 'demo',
  image: 'opencode',
  imageVersion: null,
  sandbox: {
    name: 'my-profile-sbx',
    mode: 'server',
    workspaces: { primary: 'C:/work/my', additional: [] },
    resources: { cpus: null, memory: null },
    env: {},
    ports: [],
    skills: null,
    clone: false,
    ephemeral: false,
  },
  provider: null,
  launch: {
    buildIfMissing: true,
    openClient: 'browser',
    desktopApp: null,
    workspaceLink: true,
  },
  server: { port: 4096 },
  autostart: false,
}

function request(overrides: Partial<ProfileRequest> = {}): ProfileRequest {
  return {
    ...BASE_REQUEST,
    ...overrides,
    sandbox: overrides.sandbox ?? BASE_REQUEST.sandbox,
    launch: overrides.launch ?? BASE_REQUEST.launch,
    server: overrides.server ?? BASE_REQUEST.server,
  }
}

function expectApiError(error: unknown, status: number, code: string): void {
  expect(error).toBeInstanceOf(ApiError)
  const apiError = error as ApiError
  expect(apiError.status).toBe(status)
  expect(apiError.body.code).toBe(code)
}

describe('createMockProfilesApi', () => {
  it('отдаёт один готовый демо-профиль', async () => {
    const profiles = createMockProfilesApi({ now: () => NOW })

    const list = await profiles.listProfiles()

    expect(list.profiles).toHaveLength(1)
    expect(list.unreadableFiles).toEqual([])
    const view = list.profiles?.[0] as ProfileView
    expect(view.profile.id).toBe('demo-opencode')
    expect(view.profile.title).toBe('OpenCode')
    expect(view.profile.image).toBe('opencode')
    expect(view.profile.createdAt).toBe(NOW.toISOString())
    expect(view.sandbox).toBeNull()
    expect(view.address).toBeNull()
    expect(await profiles.readProfile('demo-opencode')).toEqual(view)
  })

  it('создаёт, читает, правит и удаляет профиль в памяти', async () => {
    const profiles = createMockProfilesApi({ now: () => NOW })

    const created = await profiles.createProfile(request())
    expect(created.profile.id).toBe('my-profile')
    expect(created.profile.sandbox?.name).toBe('my-profile-sbx')
    expect((await profiles.listProfiles()).profiles).toHaveLength(2)
    expect((await profiles.readProfile('my-profile')).profile.title).toBe(
      'My profile',
    )

    const updated = await profiles.updateProfile(
      'my-profile',
      request({ title: 'Updated' }),
    )
    expect(updated.profile.title).toBe('Updated')
    expect(updated.profile.createdAt).toBe(created.profile.createdAt)

    await profiles.deleteProfile('my-profile')
    expect((await profiles.listProfiles()).profiles).toHaveLength(1)
    await expect(profiles.readProfile('my-profile')).rejects.toSatisfy(
      (error: unknown) => {
        expectApiError(error, 404, 'profile.not_found')
        return true
      },
    )
  })

  it('отклоняет пустой и неверный id, дубликат и несовпадение при правке', async () => {
    const profiles = createMockProfilesApi({ now: () => NOW })

    await expect(profiles.createProfile(request({ id: '' }))).rejects.toSatisfy(
      (error: unknown) => {
        expectApiError(error, 400, 'profile.id_invalid')
        expect((error as ApiError).body.params?.reason).toBe('required')
        return true
      },
    )
    await expect(
      profiles.createProfile(request({ id: 'Bad_ID' })),
    ).rejects.toSatisfy((error: unknown) => {
      expectApiError(error, 400, 'profile.id_invalid')
      return true
    })
    await expect(
      profiles.createProfile(request({ id: 'demo-opencode' })),
    ).rejects.toSatisfy((error: unknown) => {
      expectApiError(error, 409, 'profile.already_exists')
      return true
    })
    await profiles.createProfile(request())
    await expect(
      profiles.updateProfile('my-profile', request({ id: 'other' })),
    ).rejects.toSatisfy((error: unknown) => {
      expectApiError(error, 400, 'profile.id_invalid')
      return true
    })
  })

  it('генерирует, показывает и заменяет пароль сервера в выбранном месте', async () => {
    let store: 'keyring' | 'memory' | 'file' = 'keyring'
    const profiles = createMockProfilesApi({
      now: () => NOW,
      passwordStore: () => store,
    })

    const first = await profiles.ensurePassword('demo-opencode')
    expect(first).toEqual({ source: 'keyring', generated: true, warning: null })
    expect(await profiles.ensurePassword('demo-opencode')).toEqual({
      source: 'keyring',
      generated: false,
      warning: null,
    })
    const generated = await profiles.showPassword('demo-opencode')
    expect(generated.source).toBe('keyring')
    expect(generated.value).toMatch(/^[A-Za-z0-9]{32}$/)

    expect(
      await profiles.replacePassword('demo-opencode', 'secret-value'),
    ).toEqual({ source: 'keyring', generated: false, warning: null })
    expect((await profiles.showPassword('demo-opencode')).value).toBe(
      'secret-value',
    )
    expect(await profiles.replacePassword('demo-opencode')).toEqual({
      source: 'keyring',
      generated: true,
      warning: null,
    })

    // Место пароля — настройка приложения, общая для всех профилей
    store = 'memory'
    await profiles.createProfile(request({ id: 'memory-profile' }))
    await expect(profiles.showPassword('memory-profile')).rejects.toSatisfy(
      (error: unknown) => {
        expectApiError(error, 404, 'profile.password_missing')
        return true
      },
    )
    expect(await profiles.ensurePassword('memory-profile')).toEqual({
      source: 'memory',
      generated: true,
      warning: null,
    })

    store = 'file'
    await profiles.createProfile(request({ id: 'file-profile' }))
    expect(await profiles.ensurePassword('file-profile')).toEqual({
      source: 'file',
      generated: true,
      warning: null,
    })
    expect((await profiles.showPassword('file-profile')).source).toBe('file')

    // Смена места хранения переносит пароль существующего профиля — как в ядре
    const before = await profiles.showPassword('demo-opencode')
    store = 'memory'
    expect(await profiles.ensurePassword('demo-opencode')).toEqual({
      source: 'memory',
      generated: false,
      warning: null,
    })
    store = 'file'
    const moved = await profiles.showPassword('demo-opencode')
    expect([moved.source, moved.value]).toEqual(['file', before.value])
    store = 'keyring'
    expect((await profiles.showPassword('demo-opencode')).value).toBe(
      before.value,
    )
    store = 'file'

    await profiles.deleteProfile('file-profile')
    await expect(profiles.showPassword('file-profile')).rejects.toSatisfy(
      (error: unknown) => {
        expectApiError(error, 404, 'profile.not_found')
        return true
      },
    )
  })

  it('запускает профиль готовой демо-операцией profile.launch', async () => {
    const profiles = createMockProfilesApi({ now: () => NOW })

    const operation = await profiles.launchProfile('demo-opencode')

    expect(operation.type).toBe('profile.launch')
    expect(operation.status).toBe('succeeded')
    expect(operation.object).toBe('demo-opencode')
    expect(operation.queueClass).toBe('sandbox:demo-opencode')
    expect(operation.title).toEqual({
      code: 'op.profile.launch',
      params: { id: 'demo-opencode', title: 'OpenCode' },
    })
    expect(operation.steps?.map((step) => step.id)).toEqual([
      'check',
      'template',
      'sandbox',
      'link',
      'rules',
      'password',
      'server',
      'wait',
      'guard',
      'open',
      'done',
    ])
    expect(
      operation.steps?.every((step) =>
        step.title.code.startsWith('step.launch.'),
      ),
    ).toBe(true)
    await expect(profiles.launchProfile('missing')).rejects.toSatisfy(
      (error: unknown) => {
        expectApiError(error, 404, 'profile.not_found')
        return true
      },
    )
  })

  it('в редактируемом режиме запуск идёт по шагам, копит прогресс и отменяется', async () => {
    vi.useFakeTimers()
    try {
      const updates: Operation[] = []
      const cancels = new Map<string, () => void>()
      const profiles = createMockProfilesApi({
        now: () => NOW,
        interactive: true,
        seedDemoProfile: false,
        updateOperation: (operation) => {
          updates.push(operation)
        },
        registerCancel: (operationId, cancel) => {
          cancels.set(operationId, cancel)
        },
      })
      await profiles.createProfile(
        request({
          id: 'run-me',
          sandbox: {
            ...BASE_REQUEST.sandbox,
            name: 'run-me',
            mode: 'server',
            workspaces: { primary: 'C:/work/run', additional: [] },
            resources: { cpus: null, memory: null },
            env: {},
            ports: [],
            skills: null,
            clone: false,
            ephemeral: false,
          },
        }),
      )

      const started = await profiles.launchProfile('run-me')
      expect(started.status).toBe('running')
      expect(started.cancellable).toBe(true)
      expect(started.steps?.map((step) => step.id)).toEqual([
        'check',
        'template',
        'sandbox',
        'link',
        'rules',
        'password',
        'server',
        'wait',
        'guard',
        'open',
        'done',
      ])

      await vi.advanceTimersByTimeAsync(2500)
      expect(
        updates.some(
          (operation) =>
            operation.status === 'running' &&
            operation.progress?.unit === 'tick',
        ),
      ).toBe(true)
      const finished = updates.at(-1)
      expect(finished?.status).toBe('succeeded')
      expect(
        finished?.steps?.find((step) => step.id === 'done')?.detail,
      ).toEqual({
        address: 'http://127.0.0.1:4096',
        sandbox: 'run-me',
        protected: true,
      })
      const view = await profiles.readProfile('run-me')
      expect(view.sandbox).toEqual({
        name: 'run-me',
        state: 'running',
        agent: 'opencode',
      })
      expect(view.address).toBe('http://127.0.0.1:4096')
      expect((await profiles.showPassword('run-me')).value).toMatch(
        /^[A-Za-z0-9]{32}$/,
      )

      const second = await profiles.launchProfile('run-me')
      const cancel = cancels.get(second.id)
      expect(cancel).toBeDefined()
      cancel?.()
      expect(updates.at(-1)?.status).toBe('cancelling')
      await vi.advanceTimersByTimeAsync(300)
      expect(updates.at(-1)?.status).toBe('interrupted')
    } finally {
      vi.useRealTimers()
    }
  })

  it('без sbx запуск отвечает 503 system.no_sbx', async () => {
    const profiles = createMockProfilesApi({ now: () => NOW, noSbx: true })
    await expect(profiles.launchProfile('demo-opencode')).rejects.toSatisfy(
      (error: unknown) => {
        expectApiError(error, 503, 'system.no_sbx')
        return true
      },
    )
  })

  it('экспортирует профиль в sbxenv.yaml с ограничениями и без пароля', async () => {
    const profiles = createMockProfilesApi({ now: () => NOW })
    const exported = await profiles.profileSbxenv('demo-opencode')

    expect(exported.yaml).toContain("schemaVersion: '1'")
    expect(exported.yaml).toContain('name: demo-opencode')
    expect(exported.yaml).toContain('agent: opencode')
    expect(exported.yaml).toContain('workspace: C:/work/demo')
    expect(exported.yaml).toContain(
      'template: docker.io/library/opencode:0.1.0',
    )
    expect(exported.yaml).toContain('pullPolicy: never')
    expect(exported.yaml).toContain('NO_PROXY:')
    expect(exported.yaml).toContain('sandbox: 4096')
    expect(exported.yaml.toLowerCase()).not.toContain('password')
    expect(exported.yaml.toLowerCase()).not.toContain('network')
    const codes = (exported.limitations ?? []).map((item) => item.code)
    expect(codes).toContain('profile.sbxenv.limit.password')
    expect(codes).toContain('profile.sbxenv.limit.build')
    expect(codes).toContain('profile.sbxenv.limit.ports')
    expect(codes).not.toContain('profile.sbxenv.limit.provider')

    await expect(profiles.profileSbxenv('missing')).rejects.toSatisfy(
      (error: unknown) => {
        expectApiError(error, 404, 'profile.not_found')
        return true
      },
    )
  })

  it('дублирует профиль с новым id, без песочницы и пароля', async () => {
    // Пароль источника — в файле профиля (место хранения — настройка приложения)
    const profiles = createMockProfilesApi({
      now: () => NOW,
      passwordStore: () => 'file',
    })
    await profiles.createProfile(
      request({
        id: 'source',
        title: 'Исходный',
        sandbox: {
          ...BASE_REQUEST.sandbox,
          name: 'old-sandbox',
          mode: 'terminal',
          workspaces: { primary: 'C:/work/source', additional: [] },
          resources: { cpus: 2, memory: '2g' },
          env: { A: '1' },
          ports: [],
          skills: null,
          clone: false,
          ephemeral: false,
        },
        server: { port: 4096 },
      }),
    )
    await profiles.replacePassword('source', 'secret-password')

    const copy = await profiles.duplicateProfile('source', {
      id: 'copy',
      title: 'Копия',
    })

    expect(copy.profile.id).toBe('copy')
    expect(copy.profile.title).toBe('Копия')
    expect(copy.profile.sandbox?.name).toBe('opencode')
    expect(copy.profile.sandbox?.mode).toBe('terminal')
    expect(copy.profile.sandbox?.env).toEqual({ A: '1' })
    expect(copy.sandbox).toBeNull()
    await expect(profiles.showPassword('copy')).rejects.toSatisfy(
      (error: unknown) => {
        expectApiError(error, 404, 'profile.password_missing')
        return true
      },
    )

    const kept = await profiles.duplicateProfile('source', { id: 'copy2' })
    expect(kept.profile.title).toBe('Исходный')

    await expect(
      profiles.duplicateProfile('source', { id: 'copy' }),
    ).rejects.toSatisfy((error: unknown) => {
      expectApiError(error, 409, 'profile.already_exists')
      return true
    })
    await expect(
      profiles.duplicateProfile('source', { id: '' }),
    ).rejects.toSatisfy((error: unknown) => {
      expectApiError(error, 400, 'profile.id_invalid')
      expect((error as ApiError).body.params?.reason).toBe('required')
      return true
    })
    await expect(
      profiles.duplicateProfile('missing', { id: 'copy3' }),
    ).rejects.toSatisfy((error: unknown) => {
      expectApiError(error, 404, 'profile.not_found')
      return true
    })
  })

  it('экспортирует профиль файлом без пароля и импортирует с предупреждениями', async () => {
    const profiles = createMockProfilesApi({
      now: () => NOW,
      libraryName: (id) => (id === 'lib-1a2b3c4d' ? 'Демо-библиотека' : null),
      imageExists: (image) => image === 'opencode',
    })
    await profiles.replacePassword('demo-opencode', 'secret-password')

    const document = await profiles.exportProfile('demo-opencode')

    expect(document.schema).toBe(1)
    expect(document.exportedAt).toBe(NOW.toISOString())
    expect(document.library).toEqual({
      id: 'lib-1a2b3c4d',
      name: 'Демо-библиотека',
    })
    expect(document.profile.id).toBe('demo-opencode')
    expect(JSON.stringify(document)).not.toContain('secret-password')
    expect(JSON.stringify(document)).not.toContain('password')

    const imported = await profiles.importProfile({
      document,
      id: 'imported',
    })
    expect(imported.warnings).toEqual([])
    expect(imported.view.profile.id).toBe('imported')
    expect(imported.view.profile.title).toBe('OpenCode')
    expect(imported.view.profile.library).toBe('lib-1a2b3c4d')
    await expect(profiles.showPassword('imported')).rejects.toSatisfy(
      (error: unknown) => {
        expectApiError(error, 404, 'profile.password_missing')
        return true
      },
    )

    await expect(
      profiles.importProfile({ document, id: 'imported' }),
    ).rejects.toSatisfy((error: unknown) => {
      expectApiError(error, 409, 'profile.already_exists')
      return true
    })

    const foreignDocument: ProfileExport = {
      ...document,
      library: { id: 'lib-deadbeef', name: 'Чужая библиотека' },
      profile: {
        ...document.profile,
        id: 'foreign',
        image: 'no-such-image',
      },
    }
    const warned = await profiles.importProfile({
      document: foreignDocument,
    })
    expect((warned.warnings ?? []).map((item) => item.code)).toEqual([
      'profile.import.library_missing',
      'profile.import.image_missing',
    ])
    expect(warned.warnings?.[0]?.params).toEqual({
      name: 'Чужая библиотека',
    })
    expect(warned.warnings?.[1]?.params).toEqual({ name: 'no-such-image' })
    expect(warned.view.profile.id).toBe('foreign')
    expect(warned.view.profile.library).toBeNull()

    const badSchema = { ...document, schema: 2 }
    await expect(
      profiles.importProfile({ document: badSchema }),
    ).rejects.toSatisfy((error: unknown) => {
      expectApiError(error, 400, 'profile.export_invalid')
      const body = (error as ApiError).body
      expect(body.details?.[0]?.code).toBe('profile.export.schema')
      expect(body.details?.[0]?.key).toBe('schema')
      return true
    })
  })

  it('при импорте игнорирует пароль из файла', async () => {
    // Даже когда файл профиля — место хранения пароля
    const profiles = createMockProfilesApi({
      now: () => NOW,
      passwordStore: () => 'file',
    })
    const document = await profiles.exportProfile('demo-opencode')
    const withPassword = {
      ...document,
      profile: {
        ...document.profile,
        id: 'with-password',
        server: {
          port: 4096,
          password: 'secret-from-file',
        },
      },
    }
    const body = { document: withPassword } as ProfileImportBody

    const result = await profiles.importProfile(body)

    expect(result.view.profile.id).toBe('with-password')
    await expect(profiles.showPassword('with-password')).rejects.toSatisfy(
      (error: unknown) => {
        expectApiError(error, 404, 'profile.password_missing')
        return true
      },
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
  init?: { body?: unknown; params?: unknown }
}

describe('createHttpProfilesApi', () => {
  function makeClient(error?: ErrorBody) {
    const calls: Call[] = []
    const ok = (data: unknown): CallResult => ({
      data,
      response: new Response(),
    })
    const fail = (): CallResult => ({
      error,
      response: new Response(null, { status: 404 }),
    })
    const respond = (path: string): CallResult => {
      if (error !== undefined && path.endsWith('/password')) return fail()
      if (path === '/api/v1/profiles') {
        return ok({
          profiles: [],
          unreadableFiles: [
            { file: 'broken.yaml', code: 'profile.file_invalid' },
          ],
        })
      }
      return ok({})
    }
    const client = {
      GET: async (path: string, init?: Call['init']): Promise<CallResult> => {
        calls.push({ method: 'GET', path, init })
        return respond(path)
      },
      POST: async (path: string, init?: Call['init']): Promise<CallResult> => {
        calls.push({ method: 'POST', path, init })
        return respond(path)
      },
      PUT: async (path: string, init?: Call['init']): Promise<CallResult> => {
        calls.push({ method: 'PUT', path, init })
        return respond(path)
      },
      DELETE: async (
        path: string,
        init?: Call['init'],
      ): Promise<CallResult> => {
        calls.push({ method: 'DELETE', path, init })
        return respond(path)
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

  it('ходит в списки, карточку, CRUD и пароль с путём profile_id', async () => {
    const { client, calls, unwrap } = makeClient()
    const profiles = createHttpProfilesApi({ client, unwrap })
    const body = request()

    const list = await profiles.listProfiles()
    expect(list).toEqual({
      profiles: [],
      unreadableFiles: [{ file: 'broken.yaml', code: 'profile.file_invalid' }],
    })
    await profiles.readProfile('demo')
    await profiles.createProfile(body)
    await profiles.updateProfile('demo', body)
    await profiles.deleteProfile('demo')
    await profiles.ensurePassword('demo')
    await profiles.showPassword('demo')
    await profiles.replacePassword('demo', 'secret')
    await profiles.replacePassword('demo')
    await profiles.launchProfile('demo')
    await profiles.profileSbxenv('demo')
    await profiles.duplicateProfile('demo', { id: 'copy', title: 'Копия' })
    await profiles.exportProfile('demo')
    const importBody: ProfileImportBody = {
      document: {
        schema: 1,
        exportedAt: NOW.toISOString(),
        appVersion: '0.1.0',
        library: null,
        profile: body,
      },
      id: 'imported',
    }
    await profiles.importProfile(importBody)

    expect(calls.map((call) => `${call.method} ${call.path}`)).toEqual([
      'GET /api/v1/profiles',
      'GET /api/v1/profiles/{profile_id}',
      'POST /api/v1/profiles',
      'PUT /api/v1/profiles/{profile_id}',
      'DELETE /api/v1/profiles/{profile_id}',
      'POST /api/v1/profiles/{profile_id}/password/ensure',
      'GET /api/v1/profiles/{profile_id}/password',
      'POST /api/v1/profiles/{profile_id}/password',
      'POST /api/v1/profiles/{profile_id}/password',
      'POST /api/v1/profiles/{profile_id}/launch',
      'POST /api/v1/profiles/{profile_id}/sbxenv',
      'POST /api/v1/profiles/{profile_id}/duplicate',
      'GET /api/v1/profiles/{profile_id}/export',
      'POST /api/v1/profiles/import',
    ])
    expect(
      calls
        .filter((call) => call.path.includes('{profile_id}'))
        .every((call) =>
          JSON.stringify(call.init?.params).includes('"profile_id":"demo"'),
        ),
    ).toBe(true)
    expect(calls[2]?.init?.body).toEqual(body)
    expect(calls[3]?.init?.body).toEqual(body)
    expect(calls[7]?.init?.body).toEqual({ value: 'secret' })
    expect(calls[8]?.init?.body).toEqual({})
    expect(calls[11]?.init?.body).toEqual({ id: 'copy', title: 'Копия' })
    expect(calls[13]?.init?.body).toEqual(importBody)
  })

  it('передаёт ошибку ядра как ApiError', async () => {
    const error: ErrorBody = {
      code: 'profile.password_missing',
      params: { id: 'demo' },
      technical: 'missing',
      details: [],
      hints: [],
      output: '',
    }
    const { client, unwrap } = makeClient(error)
    const profiles = createHttpProfilesApi({ client, unwrap })

    await expect(profiles.showPassword('demo')).rejects.toSatisfy(
      (caught: unknown) => {
        expectApiError(caught, 404, 'profile.password_missing')
        return true
      },
    )
  })

  it('ходит к ярлыкам профиля: создание, удаление и список', async () => {
    const { client, calls, unwrap } = makeClient()
    const profiles = createHttpProfilesApi({ client, unwrap })

    await profiles.createProfileShortcut('demo', 'desktop')
    await profiles.deleteProfileShortcut('demo', 'start_menu')
    await profiles.listProfileShortcuts('demo')

    expect(calls.map((call) => `${call.method} ${call.path}`)).toEqual([
      'POST /api/v1/profiles/{profile_id}/shortcut',
      'DELETE /api/v1/profiles/{profile_id}/shortcut',
      'GET /api/v1/profiles/{profile_id}/shortcuts',
    ])
    expect(calls[0]?.init?.params).toEqual({ path: { profile_id: 'demo' } })
    expect(calls[0]?.init?.body).toEqual({ location: 'desktop' })
    expect(calls[1]?.init?.params).toEqual({
      path: { profile_id: 'demo' },
      query: { location: 'start_menu' },
    })
    expect(calls[2]?.init?.params).toEqual({ path: { profile_id: 'demo' } })
  })
})

describe('ярлыки профилей', () => {
  it('заглушка создаёт, перечисляет и удаляет ярлыки в памяти', async () => {
    const profiles = createMockProfilesApi({ now: () => NOW })

    expect(await profiles.listProfileShortcuts('demo-opencode')).toEqual([])

    const desktop = await profiles.createProfileShortcut(
      'demo-opencode',
      'desktop',
    )
    expect(desktop.location).toBe('desktop')
    expect(desktop.path).toContain('Desktop/sbx-studio OpenCode.lnk')
    const startMenu = await profiles.createProfileShortcut(
      'demo-opencode',
      'start_menu',
    )
    expect(startMenu.location).toBe('start_menu')
    expect(startMenu.path).toContain('Start Menu/Programs/sbx-studio')
    expect(await profiles.listProfileShortcuts('demo-opencode')).toEqual([
      desktop,
      startMenu,
    ])

    await profiles.deleteProfileShortcut('demo-opencode', 'desktop')
    expect(await profiles.listProfileShortcuts('demo-opencode')).toEqual([
      startMenu,
    ])
    // Повторное удаление отсутствующего ярлыка — не ошибка.
    await expect(
      profiles.deleteProfileShortcut('demo-opencode', 'desktop'),
    ).resolves.toBeUndefined()

    await expect(profiles.listProfileShortcuts('missing')).rejects.toSatisfy(
      (error: unknown) => {
        expectApiError(error, 404, 'profile.not_found')
        return true
      },
    )
    await expect(
      profiles.createProfileShortcut('missing', 'desktop'),
    ).rejects.toSatisfy((error: unknown) => {
      expectApiError(error, 404, 'profile.not_found')
      return true
    })
    await expect(
      profiles.deleteProfileShortcut('missing', 'desktop'),
    ).rejects.toSatisfy((error: unknown) => {
      expectApiError(error, 404, 'profile.not_found')
      return true
    })
  })
})
