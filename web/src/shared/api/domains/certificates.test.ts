// Тесты домена сертификатов: заглушка (демо-сертификат, изменения недоступны)
// и HTTP-реализация (пути, тела, параметры).

import type { Client } from 'openapi-fetch'
import { describe, expect, it } from 'vitest'

import { ApiError } from '../errors'
import type { ErrorBody, Operation } from '../contracts'
import type { paths } from '../schema'
import {
  createHttpCertificatesApi,
  createMockCertificatesApi,
} from './certificates'

const OPERATION: Operation = {
  id: 'op_1',
  type: 'cert.install',
  status: 'queued',
  title: { code: 'op.cert.install', params: { name: 'ca', sandbox: 'demo' } },
  object: 'demo',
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

describe('createMockCertificatesApi', () => {
  it('отдаёт демо-сертификат и его содержимое', async () => {
    const api = createMockCertificatesApi()

    const certificates = await api.listCertificates()

    expect(certificates).toHaveLength(1)
    expect(certificates[0]?.name).toBe('demo-ca')
    expect(certificates[0]?.chain?.[0]?.kind).toBe('root')
    expect(certificates[0]?.usedBy?.images).toEqual(['demo-provider-cert'])
    const detail = await api.readCertificate('demo-ca')
    expect(detail.pem).toContain('BEGIN CERTIFICATE')
    await expect(api.readCertificate('ghost')).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof ApiError &&
        error.status === 404 &&
        error.body.code === 'certificate.not_found',
    )
  })

  it('список песочницы пуст, изменения недоступны в демо', async () => {
    const api = createMockCertificatesApi()

    expect(await api.sandboxCertificates('dotnet10')).toEqual({
      builtin: [],
      manual: [],
      installedCount: 0,
    })
    const calls: Array<() => Promise<unknown>> = [
      () => api.importCertificate('ca', 'pem'),
      () => api.deleteCertificate('ca'),
      () => api.installCertificate('demo', 'ca'),
      () => api.uninstallCertificate('demo', 'ca'),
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

  it('проверка TLS в демо даёт вердикт fix_sandbox с сертификатом', async () => {
    const api = createMockCertificatesApi()

    const operation = await api.tlsCheck('demo', 'demo-cloud')

    expect(operation.type).toBe('cert.tls_check')
    expect(operation.status).toBe('succeeded')
    const verdict = operation.steps?.find((step) => step.id === 'verdict')
    expect(verdict?.detail).toMatchObject({
      verdict: 'fix_sandbox',
      certificate: 'demo-ca',
    })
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

describe('createHttpCertificatesApi', () => {
  function makeClient() {
    const calls: Call[] = []
    const client = {
      GET: async (path: string, init?: Call['init']): Promise<CallResult> => {
        calls.push({ method: 'GET', path, init })
        const data =
          path === '/api/v1/certificates'
            ? []
            : path === '/api/v1/sandboxes/{name}/certificates'
              ? { builtin: [], manual: [], installedCount: 0 }
              : { name: 'ca', pem: 'pem' }
        return { data, response: new Response() }
      },
      POST: async (path: string, init?: Call['init']): Promise<CallResult> => {
        calls.push({ method: 'POST', path, init })
        return { data: OPERATION, response: new Response() }
      },
      DELETE: async (
        path: string,
        init?: Call['init'],
      ): Promise<CallResult> => {
        calls.push({ method: 'DELETE', path, init })
        return {
          data: path.endsWith('/certificates/{cert_name}') ? OPERATION : null,
          response: new Response(),
        }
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

  it('ходит в хранилище и сертификаты песочницы', async () => {
    const { client, calls, unwrap } = makeClient()
    const api = createHttpCertificatesApi({ client, unwrap })

    await api.listCertificates()
    await api.readCertificate('corp-ca')
    await api.importCertificate('corp-ca', 'PEM-CONTENT')
    await api.deleteCertificate('corp-ca')
    await api.sandboxCertificates('demo')
    await api.installCertificate('demo', 'corp-ca')
    await api.uninstallCertificate('demo', 'corp-ca')
    await api.tlsCheck('demo', 'corp')

    expect(calls.map((call) => `${call.method} ${call.path}`)).toEqual([
      'GET /api/v1/certificates',
      'GET /api/v1/certificates/{name}',
      'POST /api/v1/certificates',
      'DELETE /api/v1/certificates/{name}',
      'GET /api/v1/sandboxes/{name}/certificates',
      'POST /api/v1/sandboxes/{name}/certificates',
      'DELETE /api/v1/sandboxes/{name}/certificates/{cert_name}',
      'POST /api/v1/sandboxes/{name}/tls-check',
    ])
    expect(calls[1]?.init?.params).toEqual({ path: { name: 'corp-ca' } })
    expect(calls[2]?.init?.body).toEqual({
      name: 'corp-ca',
      content: 'PEM-CONTENT',
    })
    expect(calls[3]?.init?.params).toEqual({ path: { name: 'corp-ca' } })
    expect(calls[4]?.init?.params).toEqual({ path: { name: 'demo' } })
    expect(calls[5]?.init?.params).toEqual({ path: { name: 'demo' } })
    expect(calls[5]?.init?.body).toEqual({ name: 'corp-ca' })
    expect(calls[6]?.init?.params).toEqual({
      path: { name: 'demo', cert_name: 'corp-ca' },
    })
    expect(calls[7]?.init?.params).toEqual({ path: { name: 'demo' } })
    expect(calls[7]?.init?.body).toEqual({ provider: 'corp' })
  })
})
