// Тесты домена ключей: заглушка (запись secret-ls.json, действия недоступны),
// источники ключа, сервисные ключи и OAuth, окружение хоста и пакетный импорт
// (пакет 3.8) и HTTP-реализация (пути, тела, отдельное поле value).

import type { Client } from 'openapi-fetch'
import { describe, expect, it } from 'vitest'

import { ApiError } from '../errors'
import type { ErrorBody, Operation } from '../contracts'
import type { paths } from '../schema'
import { createHttpSecretsApi, createMockSecretsApi } from './secrets'

const OPERATION: Operation = {
  id: 'op_1',
  type: 'secret.set',
  status: 'queued',
  title: { code: 'op.secret.set', params: { env: 'API_KEY' } },
  object: 'API_KEY',
  queueClass: null,
  createdAt: '2026-12-16T10:00:00.000Z',
  startedAt: null,
  finishedAt: null,
  steps: [],
  progress: null,
  cancellable: true,
  logSize: 0,
  logLines: 0,
  error: null,
}

const VALUE = 'sk-secret-MARKER-web-1234567890'

describe('createMockSecretsApi', () => {
  it('отдаёт список из записи secret-ls.json и фильтрует по песочнице', async () => {
    const secrets = createMockSecretsApi()

    const view = await secrets.listSecrets()
    expect(view.service).toEqual([
      {
        scope: 'global',
        type: 'service',
        name: 'sbxstudio-probe-ch03',
        maskedValue: '(stored)',
      },
    ])
    expect(view.custom).toEqual([])
    expect(view.shadowedServices).toEqual([])
    expect(view.envOnlyCount).toBe(0)
    const filtered = await secrets.listSecrets('demo')
    expect(filtered.service).toEqual([])
    expect(filtered.custom).toEqual([])
  })

  it('меняющие действия в демо недоступны', async () => {
    const secrets = createMockSecretsApi()
    const calls: Array<() => Promise<unknown>> = [
      () =>
        secrets.setSecret(
          { hosts: ['api.example.com'], env: 'API_KEY' },
          VALUE,
        ),
      () => secrets.removeSecret({ env: 'API_KEY' }),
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

  it('в ограниченном режиме все маршруты отвечают 503 system.no_sbx', async () => {
    const secrets = createMockSecretsApi({ noSbx: true })
    const calls: Array<() => Promise<unknown>> = [
      () => secrets.listSecrets(),
      () => secrets.setSecret({ hosts: ['a.example.com'], env: 'A' }, VALUE),
      () => secrets.removeSecret({ env: 'A' }),
      () => secrets.listServices(),
      () => secrets.listEnvCandidates(),
      () => secrets.previewImport('api.example.com A=1'),
      () =>
        secrets.setServiceSecret({ service: 'openai', force: false }, VALUE),
      () => secrets.startServiceOauth({ service: 'openai' }),
      () =>
        secrets.importFromFile({
          content: 'api.example.com A=1',
          entries: [1],
          stopOnError: false,
        }),
      () =>
        secrets.importFromEnv({
          items: [{ service: 'github', env: 'GH' }],
          force: false,
        }),
      () => secrets.checkKey('demo', { env: 'A' }),
    ]
    for (const call of calls) {
      await expect(call()).rejects.toSatisfy(
        (error: unknown) =>
          error instanceof ApiError &&
          error.status === 503 &&
          error.body.code === 'system.no_sbx',
      )
    }
  })

  it('проверка ключа требует ровно одно поле цели', async () => {
    const secrets = createMockSecretsApi()
    await expect(secrets.checkKey('demo', {})).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof ApiError &&
        error.status === 400 &&
        error.body.code === 'secret.target_required',
    )
    await expect(
      secrets.checkKey('demo', { provider: 'corp', env: 'API_KEY' }),
    ).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof ApiError &&
        error.status === 400 &&
        error.body.code === 'secret.target_ambiguous',
    )
  })

  it('демо-вердикт по имени песочницы: шаги и данные вердикта', async () => {
    const secrets = createMockSecretsApi()
    const cases: Array<{
      sandbox: string
      verdict: string
      httpCode: number
    }> = [
      { sandbox: 'probe-badkey', verdict: 'invalid', httpCode: 401 },
      { sandbox: 'probe-closednet', verdict: 'network', httpCode: 403 },
      { sandbox: 'probe-nodns', verdict: 'unresolved', httpCode: 0 },
      { sandbox: 'probe-fine', verdict: 'ok', httpCode: 200 },
    ]
    for (const item of cases) {
      const operation = await secrets.checkKey(item.sandbox, {
        env: 'API_KEY',
      })
      expect(operation.type).toBe('secret.check')
      expect(operation.title).toEqual({
        code: 'op.secret.check',
        params: { target: 'API_KEY' },
      })
      expect(operation.steps?.map((step) => step.id)).toEqual([
        'check',
        'request',
        'verdict',
      ])
      const checkDetail = (operation.steps?.[0]?.detail ?? {}) as {
        target?: Record<string, string>
      }
      expect(checkDetail.target).toEqual({
        kind: 'custom',
        name: 'API_KEY',
        env: 'API_KEY',
      })
      expect(operation.steps?.[1]?.detail).toEqual({
        httpCode: item.httpCode,
      })
      expect(operation.steps?.[2]?.detail).toEqual({
        verdict: item.verdict,
        httpCode: item.httpCode,
      })
    }
    // Цель-провайдер попадает в шаг check с видом provider
    const providerCheck = await secrets.checkKey('probe-fine', {
      provider: 'corp',
    })
    expect((providerCheck.steps?.[0]?.detail ?? {})['target']).toEqual({
      kind: 'provider',
      name: 'corp',
    })
  })
})

describe('createMockSecretsApi — источники и сервисные ключи (пакет 3.8)', () => {
  it('записывает ключ из источника «переменная окружения» без значения', async () => {
    const secrets = createMockSecretsApi({ interactive: true })
    const operation = await secrets.setSecret(
      {
        hosts: ['api.anthropic.com'],
        env: 'ANTHROPIC_API_KEY',
        source: 'env',
        sourceName: 'ANTHROPIC_API_KEY_HOST',
      },
      undefined,
    )
    expect(operation.type).toBe('secret.set')
    expect(operation.status).toBe('succeeded')
    const view = await secrets.listSecrets()
    expect(view.custom).toHaveLength(1)
    expect(view.custom[0]?.env).toBe('ANTHROPIC_API_KEY')
  })

  it('неполный источник отвечает 400 secret.source_invalid', async () => {
    const secrets = createMockSecretsApi({ interactive: true })
    const cases: Array<() => Promise<unknown>> = [
      () =>
        secrets.setSecret(
          { hosts: ['a.example.com'], env: 'A', source: 'value' },
          undefined,
        ),
      () =>
        secrets.setSecret(
          { hosts: ['a.example.com'], env: 'A', source: 'env' },
          undefined,
        ),
      () =>
        secrets.setSecret(
          { hosts: ['a.example.com'], env: 'A', source: 'command' },
          undefined,
        ),
      () =>
        secrets.setSecret(
          { hosts: ['a.example.com'], env: 'A', source: 'ref' },
          undefined,
        ),
    ]
    for (const call of cases) {
      await expect(call()).rejects.toSatisfy(
        (error: unknown) =>
          error instanceof ApiError &&
          error.status === 400 &&
          error.body.code === 'secret.source_invalid',
      )
    }
  })

  it('отдаёт каталог сервисов и переменные окружения без значений', async () => {
    const secrets = createMockSecretsApi()
    const services = await secrets.listServices()
    const names = services.services.map((service) => service.name)
    expect(names).toContain('openai')
    expect(names).toContain('anthropic')
    const openai = services.services.find((s) => s.name === 'openai')
    expect(openai?.oauth).toBe(true)
    const devin = services.services.find((s) => s.name === 'devin')
    expect(devin?.checkable).toBe(false)
    expect(
      services.services.every((service) => typeof service.stored === 'boolean'),
    ).toBe(true)

    const candidates = await secrets.listEnvCandidates()
    expect(candidates.entries.length).toBeGreaterThan(0)
    for (const entry of candidates.entries) {
      expect(Object.values(entry)).not.toContain(
        expect.stringMatching(/sk-|secret-value/),
      )
      expect(entry.providers).toEqual([])
      expect(typeof entry.stored).toBe('boolean')
    }
    expect(candidates.entries.some((entry) => entry.service === 'github')).toBe(
      true,
    )
  })

  it('сервисный ключ: неизвестный сервис 400, повтор без force 409, с force записан', async () => {
    const secrets = createMockSecretsApi({ interactive: true })
    await expect(
      secrets.setServiceSecret({ service: 'nope', force: false }, VALUE),
    ).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof ApiError &&
        error.status === 400 &&
        error.body.code === 'secret.service_unknown',
    )

    const first = await secrets.setServiceSecret(
      { service: 'anthropic', force: false },
      VALUE,
    )
    expect(first.type).toBe('secret.set')
    expect(first.title.code).toBe('op.secret.set_service')

    await expect(
      secrets.setServiceSecret({ service: 'anthropic', force: false }, VALUE),
    ).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof ApiError &&
        error.status === 409 &&
        error.body.code === 'secret.service_exists',
    )

    const forced = await secrets.setServiceSecret(
      { service: 'anthropic', force: true },
      VALUE,
    )
    expect(forced.status).toBe('succeeded')
    const services = await secrets.listServices()
    expect(services.services.find((s) => s.name === 'anthropic')?.stored).toBe(
      true,
    )
    const candidates = await secrets.listEnvCandidates()
    expect(
      candidates.entries.find((entry) => entry.service === 'anthropic')?.stored,
    ).toBe(true)
  })

  it('OAuth: только openai, ссылка — в детали шага start', async () => {
    const secrets = createMockSecretsApi({ interactive: true })
    await expect(
      secrets.startServiceOauth({ service: 'github' }),
    ).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof ApiError &&
        error.status === 400 &&
        error.body.code === 'secret.oauth_unsupported',
    )
    const operation = await secrets.startServiceOauth({ service: 'openai' })
    expect(operation.type).toBe('secret.oauth')
    expect(operation.steps?.map((step) => step.id)).toEqual([
      'start',
      'wait',
      'verify',
    ])
    const url = operation.steps?.[0]?.detail?.url
    expect(typeof url).toBe('string')
    expect(url).toMatch(/^https:\/\//)
    const services = await secrets.listServices()
    expect(services.services.find((s) => s.name === 'openai')?.stored).toBe(
      true,
    )
  })
})

describe('createMockSecretsApi — окружение хоста и пакетный импорт (FR-SEC-06/08)', () => {
  const FILE = [
    '# комментарий пропускается',
    '',
    'api.example.com A_KEY=one',
    '*.example.org,api.example.com B_KEY=two',
    'other.example.com A_KEY=three',
    'broken-line-without-equals',
    'api.example.com/x C_KEY=four',
    'api.example.com 1_KEY=five',
  ].join('\n')

  it('предпросмотр разбирает файл со статусами new/update/conflict/invalid без значений', async () => {
    const secrets = createMockSecretsApi({ interactive: true })
    // Первая запись — существующий ключ глобальной области с теми же хостами
    await secrets.setSecret(
      { hosts: ['api.example.com'], env: 'A_KEY', placeholder: 'ph' },
      VALUE,
    )
    const preview = await secrets.previewImport(FILE)
    expect(preview.total).toBe(6)
    expect(preview.accepted).toBe(2)

    const byLine = new Map(preview.entries.map((entry) => [entry.line, entry]))
    expect(byLine.get(3)?.status).toBe('update')
    expect(byLine.get(3)?.env).toBe('A_KEY')
    expect(byLine.get(4)?.status).toBe('new')
    expect(byLine.get(4)?.hosts).toEqual(['*.example.org', 'api.example.com'])
    // конфликт: та же переменная с другими хостами
    expect(byLine.get(5)?.status).toBe('conflict')
    // строка без «=» не разбирается, плохой хост и имя с цифры — invalid_spec
    expect(byLine.get(6)?.status).toBe('invalid')
    expect(byLine.get(6)?.problem).toBe('secret.import_invalid')
    expect(byLine.get(7)?.status).toBe('invalid')
    expect(byLine.get(7)?.problem).toBe('secret.invalid_spec')
    expect(byLine.get(8)?.status).toBe('invalid')
    expect(byLine.get(8)?.problem).toBe('secret.invalid_spec')
    // значений в ответе нет: ни исходных значений, ни маркера
    const dump = JSON.stringify(preview)
    expect(dump).not.toContain('one')
    expect(dump).not.toContain('four')
    expect(dump).not.toContain('VALUE')
  })

  it('предпросмотр: пустой файл 400 import_invalid, большой — import_too_large', async () => {
    const secrets = createMockSecretsApi({ interactive: true })
    await expect(
      secrets.previewImport('# только комментарий\n\n'),
    ).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof ApiError &&
        error.status === 400 &&
        error.body.code === 'secret.import_invalid',
    )
    await expect(
      secrets.previewImport('a.example.com K=x\n'.repeat(10000)),
    ).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof ApiError &&
        error.status === 400 &&
        error.body.code === 'secret.import_too_large',
    )
  })

  it('импорт из файла: ничего не выбрано — 400, выбранные записи в списке', async () => {
    const secrets = createMockSecretsApi({ interactive: true })
    const file = 'api.example.com A_KEY=one\nb.example.com B_KEY=two\n'
    await expect(
      secrets.importFromFile({
        content: file,
        entries: [],
        stopOnError: false,
      }),
    ).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof ApiError &&
        error.status === 400 &&
        error.body.code === 'secret.import_nothing',
    )

    const operation = await secrets.importFromFile({
      content: file,
      entries: [1, 2],
      stopOnError: false,
    })
    expect(operation.type).toBe('secret.import')
    expect(operation.title.params).toEqual({ count: '2' })
    const verify = operation.steps?.find((step) => step.id === 'verify')
    expect(verify?.detail).toEqual({
      written: 2,
      failed: 0,
      skipped: 0,
    })
    const view = await secrets.listSecrets()
    expect(view.custom.map((item) => item.env).sort()).toEqual([
      'A_KEY',
      'B_KEY',
    ])
  })

  it('импорт из окружения: выбранные сервисы получают пометку «записан»', async () => {
    const secrets = createMockSecretsApi({ interactive: true })
    await expect(
      secrets.importFromEnv({ items: [], force: false }),
    ).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof ApiError &&
        error.status === 400 &&
        error.body.code === 'secret.import_nothing',
    )
    await expect(
      secrets.importFromEnv({
        items: [{ service: 'nope', env: 'X' }],
        force: false,
      }),
    ).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof ApiError &&
        error.status === 400 &&
        error.body.code === 'secret.service_unknown',
    )

    const operation = await secrets.importFromEnv({
      items: [
        { service: 'github', env: 'GITHUB_TOKEN' },
        { service: 'cursor', env: 'CURSOR_API_KEY' },
      ],
      force: false,
    })
    expect(operation.title.code).toBe('op.secret.import_env')
    expect(operation.title.params).toEqual({ count: '2' })
    const candidates = await secrets.listEnvCandidates()
    const stored = Object.fromEntries(
      candidates.entries.map((entry) => [entry.service, entry.stored]),
    )
    expect(stored['github']).toBe(true)
    expect(stored['cursor']).toBe(true)
    expect(stored['anthropic']).toBe(false)

    // повтор без force — 409, с force — успех
    await expect(
      secrets.importFromEnv({
        items: [{ service: 'github', env: 'GITHUB_TOKEN' }],
        force: false,
      }),
    ).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof ApiError &&
        error.status === 409 &&
        error.body.code === 'secret.service_exists',
    )
    const forced = await secrets.importFromEnv({
      items: [{ service: 'github', env: 'GITHUB_TOKEN' }],
      force: true,
    })
    expect(forced.status).toBe('succeeded')
  })

  it('меняющие маршруты в демо отвечают sbx.demo_no_record', async () => {
    const secrets = createMockSecretsApi()
    const calls: Array<() => Promise<unknown>> = [
      () =>
        secrets.setServiceSecret({ service: 'openai', force: false }, VALUE),
      () => secrets.startServiceOauth({ service: 'openai' }),
      () =>
        secrets.importFromFile({
          content: 'api.example.com A=1',
          entries: [1],
          stopOnError: false,
        }),
      () =>
        secrets.importFromEnv({
          items: [{ service: 'github', env: 'GH' }],
          force: false,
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

describe('createHttpSecretsApi', () => {
  it('получает список и отправляет ключ отдельным полем value', async () => {
    const calls: Call[] = []
    const client = {
      GET: async (path: string, init?: Call['init']): Promise<CallResult> => {
        calls.push({ method: 'GET', path, init })
        return {
          data: {
            service: [],
            custom: [],
            shadowedServices: [],
            envOnlyCount: 0,
          },
          response: new Response(),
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
    const secrets = createHttpSecretsApi({ client, unwrap })

    await secrets.listSecrets()
    await secrets.listSecrets('demo')
    const request = {
      hosts: ['api.example.com', '*.example.org'],
      env: 'API_KEY',
      headers: ['X-Api-Key'],
      sandbox: 'demo',
      placeholder: 'ph-1',
    }
    expect(await secrets.setSecret(request, VALUE)).toEqual(OPERATION)
    expect(
      await secrets.removeSecret({ env: 'API_KEY', sandbox: 'demo' }),
    ).toEqual(OPERATION)
    // Проверка ключа (FR-SEC-05): тело — ровно одно поле цели
    expect(await secrets.checkKey('demo', { env: 'API_KEY' })).toEqual(
      OPERATION,
    )

    expect(calls).toEqual([
      {
        method: 'GET',
        path: '/api/v1/secrets',
        init: { params: { query: {} } },
      },
      {
        method: 'GET',
        path: '/api/v1/secrets',
        init: { params: { query: { sandbox: 'demo' } } },
      },
      {
        method: 'POST',
        path: '/api/v1/secrets',
        // Без источника в запросе ядро получает умолчание контракта — `value`.
        init: { body: { ...request, source: 'value', value: VALUE } },
      },
      {
        method: 'POST',
        path: '/api/v1/secrets/remove',
        init: { body: { env: 'API_KEY', sandbox: 'demo' } },
      },
      {
        method: 'POST',
        path: '/api/v1/sandboxes/{sandbox}/key-check',
        init: {
          params: { path: { sandbox: 'demo' } },
          body: { env: 'API_KEY' },
        },
      },
    ])
  })

  it('передаёт ошибку ядра как ApiError', async () => {
    const error: ErrorBody = {
      code: 'system.no_sbx',
      params: {},
      technical: 'no sbx',
      details: [],
      hints: [],
      output: '',
    }
    const client = {
      GET: async (): Promise<CallResult> => ({
        error,
        response: new Response(null, { status: 503 }),
      }),
    } as unknown as Client<paths>
    const unwrap = async <T>(call: () => Promise<CallResult>): Promise<T> => {
      const result = await call()
      if (result.error !== undefined) {
        throw new ApiError(result.response.status, result.error as ErrorBody)
      }
      return result.data as T
    }
    const secrets = createHttpSecretsApi({ client, unwrap })

    await expect(secrets.listSecrets()).rejects.toSatisfy(
      (caught: unknown) =>
        caught instanceof ApiError &&
        caught.status === 503 &&
        caught.body.code === 'system.no_sbx',
    )
  })

  it('маршруты пакета 3.8: источники, сервисный ключ, OAuth, окружение, импорт', async () => {
    const calls: Call[] = []
    const client = {
      GET: async (path: string, init?: Call['init']): Promise<CallResult> => {
        calls.push({ method: 'GET', path, init })
        return {
          data: { services: [], entries: [] },
          response: new Response(),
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
    const secrets = createHttpSecretsApi({ client, unwrap })

    // Источник «команда»: значение не передаётся вовсе
    await secrets.setSecret(
      {
        hosts: ['api.example.com'],
        env: 'API_KEY',
        source: 'command',
        sourceCommand: 'op read op://vault/key',
      },
      undefined,
    )
    // Источник «ссылка» с политикой обновления
    await secrets.setSecret(
      {
        hosts: ['api.example.com'],
        env: 'API_KEY',
        source: 'ref',
        sourceRef: 'op://vault/key',
        sourceRefresh: '55m',
      },
      undefined,
    )
    await secrets.setServiceSecret(
      {
        service: 'openai',
        sandbox: 'demo',
        source: 'env',
        sourceName: 'OPENAI_API_KEY',
        force: true,
      },
      undefined,
    )
    await secrets.startServiceOauth({ service: 'openai' })
    await secrets.listServices()
    await secrets.listEnvCandidates()
    await secrets.previewImport('api.example.com A=1')
    await secrets.importFromFile({
      content: 'api.example.com A=1',
      entries: [1],
      stopOnError: true,
    })
    await secrets.importFromEnv({
      items: [{ service: 'github', env: 'GITHUB_TOKEN' }],
      force: true,
    })

    expect(calls).toEqual([
      {
        method: 'POST',
        path: '/api/v1/secrets',
        init: {
          body: {
            hosts: ['api.example.com'],
            env: 'API_KEY',
            source: 'command',
            sourceCommand: 'op read op://vault/key',
          },
        },
      },
      {
        method: 'POST',
        path: '/api/v1/secrets',
        init: {
          body: {
            hosts: ['api.example.com'],
            env: 'API_KEY',
            source: 'ref',
            sourceRef: 'op://vault/key',
            sourceRefresh: '55m',
          },
        },
      },
      {
        method: 'POST',
        path: '/api/v1/secrets/service',
        init: {
          body: {
            service: 'openai',
            sandbox: 'demo',
            source: 'env',
            sourceName: 'OPENAI_API_KEY',
            force: true,
          },
        },
      },
      {
        method: 'POST',
        path: '/api/v1/secrets/service/oauth',
        init: { body: { service: 'openai' } },
      },
      { method: 'GET', path: '/api/v1/secrets/services', init: {} },
      { method: 'GET', path: '/api/v1/secrets/env-candidates', init: {} },
      {
        method: 'POST',
        path: '/api/v1/secrets/import/preview',
        init: { body: { content: 'api.example.com A=1' } },
      },
      {
        method: 'POST',
        path: '/api/v1/secrets/import',
        init: {
          body: {
            content: 'api.example.com A=1',
            entries: [1],
            stopOnError: true,
          },
        },
      },
      {
        method: 'POST',
        path: '/api/v1/secrets/import/env',
        init: {
          body: {
            items: [{ service: 'github', env: 'GITHUB_TOKEN' }],
            force: true,
          },
        },
      },
    ])
  })
})
