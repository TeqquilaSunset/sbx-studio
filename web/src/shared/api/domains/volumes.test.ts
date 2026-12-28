// Тесты домена томов: заглушка (два тома dotnet10, удаление в демо
// недоступно, in_use при существующей песочнице) и HTTP-реализация.

import type { Client } from 'openapi-fetch'
import { describe, expect, it } from 'vitest'

import { ApiError } from '../errors'
import type { ErrorBody, Operation, VolumeView } from '../contracts'
import type { paths } from '../schema'
import { createHttpVolumesApi, createMockVolumesApi } from './volumes'

const FREE_VOLUME: VolumeView = {
  name: 'v-free',
  sandbox: 'gone',
  path: '/old/data',
  size: '1g',
  mode: '0755',
  mounted: false,
  inUse: false,
  sandboxExists: false,
}

describe('createMockVolumesApi', () => {
  it('отдаёт два тома dotnet10 из записи и фильтрует по песочнице', async () => {
    const api = createMockVolumesApi()

    const volumes = await api.listVolumes()
    expect(volumes.map((item) => item.name)).toEqual([
      'sbx-vol-dotnet10-nuget-4f2a9c1e',
      'sbx-vol-dotnet10-tools-8b7d3e02',
    ])
    expect(volumes[0]).toEqual({
      name: 'sbx-vol-dotnet10-nuget-4f2a9c1e',
      sandbox: 'dotnet10',
      path: '/home/agent/.nuget/packages',
      size: '2g',
      mode: '0755',
      mounted: true,
      inUse: true,
      sandboxExists: true,
    })
    expect(volumes[1]?.mounted).toBe(false)
    expect(volumes[1]?.inUse).toBe(false)

    expect((await api.listVolumes('dotnet10')).length).toBe(2)
    expect(await api.listVolumes('other')).toEqual([])
  })

  it('читает карточку и отвечает 404 на неизвестный том', async () => {
    const api = createMockVolumesApi()

    const volume = await api.readVolume('sbx-vol-dotnet10-tools-8b7d3e02')
    expect(volume.path).toBe('/home/agent/.local/share')

    await expect(api.readVolume('ghost')).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof ApiError &&
        error.status === 404 &&
        error.body.code === 'volume.not_found' &&
        error.body.params?.name === 'ghost',
    )
  })

  it('в демо удаление недоступно, в редактируемой заглушке — отказ in_use', async () => {
    const demo = createMockVolumesApi()
    await expect(
      demo.deleteVolume('sbx-vol-dotnet10-nuget-4f2a9c1e'),
    ).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof ApiError &&
        error.status === 409 &&
        error.body.code === 'sbx.demo_no_record',
    )

    const editable = createMockVolumesApi({ interactive: true })
    await expect(
      editable.deleteVolume('sbx-vol-dotnet10-nuget-4f2a9c1e'),
    ).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof ApiError &&
        error.status === 409 &&
        error.body.code === 'volume.in_use' &&
        error.body.params?.name === 'sbx-vol-dotnet10-nuget-4f2a9c1e' &&
        error.body.params?.sandbox === 'dotnet10' &&
        error.body.hints?.includes('volume.hint.remove_sandbox') === true,
    )
  })

  it('в редактируемой заглушке удаляет свободный том и не трогает чужой', async () => {
    const api = createMockVolumesApi({
      interactive: true,
      volumes: [FREE_VOLUME],
    })

    const operation = await api.deleteVolume('v-free')
    expect(operation.type).toBe('system.volume_remove')
    expect(operation.status).toBe('succeeded')
    expect(operation.title).toEqual({
      code: 'op.volume.remove',
      params: { name: 'v-free' },
    })
    expect(operation.object).toBe('v-free')
    expect(operation.steps?.map((step) => step.id)).toEqual([
      'check',
      'remove',
      'verify',
    ])
    expect(await api.listVolumes()).toEqual([])
    await expect(api.deleteVolume('ghost')).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof ApiError &&
        error.status === 404 &&
        error.body.code === 'volume.not_found',
    )
  })

  it('в ограниченном режиме все методы отвечают 503 system.no_sbx', async () => {
    const api = createMockVolumesApi({ noSbx: true })
    for (const call of [
      () => api.listVolumes(),
      () => api.readVolume('v'),
      () => api.deleteVolume('v'),
    ]) {
      await expect(call()).rejects.toSatisfy(
        (error: unknown) =>
          error instanceof ApiError &&
          error.status === 503 &&
          error.body.code === 'system.no_sbx',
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
  init?: { params?: unknown }
}

describe('createHttpVolumesApi', () => {
  it('вызывает маршруты списка, карточки и удаления', async () => {
    const calls: Call[] = []
    const removed: Operation = {
      id: 'op-vol-1',
      type: 'system.volume_remove',
      status: 'queued',
      title: { code: 'op.volume.remove', params: { name: 'v-free' } },
      object: 'v-free',
      queueClass: 'volume:v-free',
      createdAt: '2026-12-17T10:00:00.000Z',
      startedAt: null,
      finishedAt: null,
      steps: [],
      progress: null,
      cancellable: true,
      logSize: 0,
      logLines: 0,
      error: null,
    }
    const client = {
      GET: async (path: string, init?: Call['init']): Promise<CallResult> => {
        calls.push({ method: 'GET', path, init })
        if (path === '/api/v1/volumes') {
          return { data: [FREE_VOLUME], response: new Response() }
        }
        return { data: FREE_VOLUME, response: new Response() }
      },
      DELETE: async (
        path: string,
        init?: Call['init'],
      ): Promise<CallResult> => {
        calls.push({ method: 'DELETE', path, init })
        return {
          data: removed,
          response: new Response(null, { status: 202 }),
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
    const api = createHttpVolumesApi({ client, unwrap })

    expect(await api.listVolumes()).toEqual([FREE_VOLUME])
    expect(await api.listVolumes('dotnet10')).toEqual([FREE_VOLUME])
    expect(await api.readVolume('v-free')).toEqual(FREE_VOLUME)
    expect(await api.deleteVolume('v-free')).toEqual(removed)

    expect(calls).toEqual([
      {
        method: 'GET',
        path: '/api/v1/volumes',
        init: { params: { query: {} } },
      },
      {
        method: 'GET',
        path: '/api/v1/volumes',
        init: { params: { query: { sandbox: 'dotnet10' } } },
      },
      {
        method: 'GET',
        path: '/api/v1/volumes/{name}',
        init: { params: { path: { name: 'v-free' } } },
      },
      {
        method: 'DELETE',
        path: '/api/v1/volumes/{name}',
        init: { params: { path: { name: 'v-free' } } },
      },
    ])
  })

  it('передаёт ошибку ядра как ApiError', async () => {
    const error: ErrorBody = {
      code: 'volume.in_use',
      params: { name: 'v1', sandbox: 'dotnet10' },
      technical: 'in use',
      details: [],
      hints: ['volume.hint.remove_sandbox'],
      output: '',
    }
    const client = {
      DELETE: async (): Promise<CallResult> => ({
        error,
        response: new Response(null, { status: 409 }),
      }),
    } as unknown as Client<paths>
    const unwrap = async <T>(call: () => Promise<CallResult>): Promise<T> => {
      const result = await call()
      if (result.error !== undefined) {
        throw new ApiError(result.response.status, result.error as ErrorBody)
      }
      return result.data as T
    }
    const api = createHttpVolumesApi({ client, unwrap })

    await expect(api.deleteVolume('v1')).rejects.toSatisfy(
      (caught: unknown) =>
        caught instanceof ApiError &&
        caught.status === 409 &&
        caught.body.code === 'volume.in_use' &&
        caught.body.params?.sandbox === 'dotnet10',
    )
  })
})
