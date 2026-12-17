// Тесты домена навыков: заглушка (запись skills-ls.json, действия меняют
// список в памяти) и HTTP-реализация (пути, тела, параметры удаления).

import type { Client } from 'openapi-fetch'
import { describe, expect, it } from 'vitest'

import { ApiError } from '../errors'
import type { ErrorBody, Operation } from '../contracts'
import type { paths } from '../schema'
import { createHttpSkillsApi, createMockSkillsApi } from './skills'

const OPERATION: Operation = {
  id: 'op_1',
  type: 'skills.add',
  status: 'queued',
  title: { code: 'op.skills.add', params: { repository: 'anthropics/skills' } },
  object: 'anthropics/skills',
  queueClass: null,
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

describe('createMockSkillsApi', () => {
  it('отдаёт список из записи skills-ls.json и предпросмотр импорта', async () => {
    const api = createMockSkillsApi()

    const view = await api.listSkills()
    expect(view.store).toContain('agent-skills')
    expect(view.skills).toEqual([{ name: 'pdf' }])
    expect(view.experimental).toBe(true)

    const preview = await api.previewSkillsImport()
    expect(preview.total).toBe(2)
    expect(preview.items.map((item) => item.name)).toEqual([
      'example-skill-a',
      'example-skill-b',
    ])
    expect(preview.items[0]?.source).toBe('agents')
    expect(preview.directories.some((item) => item.found)).toBe(true)
  })

  it('добавляет из репозитория, импортирует, обновляет и удаляет в памяти', async () => {
    const api = createMockSkillsApi()

    const added = await api.addSkills({
      repository: 'anthropics/skills',
      skills: ['docx'],
      force: false,
    })
    expect(added.status).toBe('succeeded')
    expect(added.steps?.map((step) => step.id)).toEqual(['add', 'verify'])
    expect((await api.listSkills()).skills.map((item) => item.name)).toEqual([
      'pdf',
      'docx',
    ])

    const updated = await api.updateSkills({ skills: ['docx'] })
    expect(updated.status).toBe('succeeded')
    expect(updated.title.code).toBe('op.skills.update')
    expect(updated.title.params).toEqual({ names: 'docx' })

    const imported = await api.importSkills({ force: false })
    expect(imported.status).toBe('succeeded')
    expect((await api.listSkills()).skills.map((item) => item.name)).toEqual([
      'pdf',
      'docx',
      'example-skill-a',
      'example-skill-b',
    ])

    const removed = await api.removeSkill('docx')
    expect(removed.status).toBe('succeeded')
    expect((await api.listSkills()).skills.map((item) => item.name)).toEqual([
      'pdf',
      'example-skill-a',
      'example-skill-b',
    ])
  })

  it('обновление всех навыков — код op.skills.update_all без параметров', async () => {
    const api = createMockSkillsApi()
    await api.addSkills({
      repository: 'anthropics/skills',
      skills: ['pdf'],
      force: true,
    })
    const all = await api.updateSkills({ skills: [] })
    expect(all.status).toBe('succeeded')
    expect(all.title).toEqual({ code: 'op.skills.update_all', params: {} })
  })

  it('возвращает коды ошибок ядра в операциях и ответах', async () => {
    const api = createMockSkillsApi()

    await expect(
      api.addSkills({ repository: 'not a repo', skills: [] }),
    ).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof ApiError &&
        error.status === 409 &&
        error.body.code === 'skills.repository_invalid',
    )

    const missing = await api.addSkills({
      repository: 'anthropics/skills',
      skills: ['nosuch'],
    })
    expect(missing.status).toBe('failed')
    expect(missing.error?.code).toBe('skills.not_in_repository')
    expect(missing.error?.params?.skill).toBe('nosuch')
    expect(String(missing.error?.params?.available)).toContain('pdf')

    const existing = await api.addSkills({
      repository: 'anthropics/skills',
      skills: ['pdf'],
    })
    expect(existing.status).toBe('failed')
    expect(existing.error?.code).toBe('skills.confirmation_required')
    expect(existing.error?.hints).toEqual(['skills.hint.force'])

    const update = await api.updateSkills({ skills: ['pdf'] })
    expect(update.status).toBe('failed')
    expect(update.error?.code).toBe('skills.update_unsupported')

    await expect(api.removeSkill('nosuch')).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof ApiError &&
        error.status === 404 &&
        error.body.code === 'skills.not_found',
    )
  })

  it('в ограниченном режиме все маршруты отвечают 503 system.no_sbx', async () => {
    const api = createMockSkillsApi({ noSbx: true })
    const calls: Array<() => Promise<unknown>> = [
      () => api.listSkills(),
      () => api.previewSkillsImport(),
      () => api.importSkills({ force: false }),
      () => api.addSkills({ repository: 'anthropics/skills' }),
      () => api.updateSkills({ skills: [] }),
      () => api.removeSkill('pdf'),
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

describe('createHttpSkillsApi', () => {
  it('вызывает маршруты навыков с телами и именем в пути', async () => {
    const calls: Call[] = []
    const client = {
      GET: async (path: string, init?: Call['init']): Promise<CallResult> => {
        calls.push({ method: 'GET', path, init })
        return {
          data: {
            store: 'C:/store/agent-skills',
            skills: [{ name: 'pdf' }],
            experimental: true,
          },
          response: new Response(),
        }
      },
      POST: async (path: string, init?: Call['init']): Promise<CallResult> => {
        calls.push({ method: 'POST', path, init })
        const data =
          path === '/api/v1/skills/import/preview'
            ? { directories: [], items: [], total: 0 }
            : OPERATION
        return { data, response: new Response() }
      },
      DELETE: async (
        path: string,
        init?: Call['init'],
      ): Promise<CallResult> => {
        calls.push({ method: 'DELETE', path, init })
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
    const api = createHttpSkillsApi({ client, unwrap })

    expect((await api.listSkills()).skills).toEqual([{ name: 'pdf' }])
    await api.previewSkillsImport()
    await api.importSkills({ force: true })
    await api.addSkills({
      repository: 'anthropics/skills',
      skills: ['pdf'],
      force: false,
    })
    await api.updateSkills({ skills: ['pdf'] })
    await api.removeSkill('pdf')

    expect(calls).toEqual([
      { method: 'GET', path: '/api/v1/skills', init: undefined },
      {
        method: 'POST',
        path: '/api/v1/skills/import/preview',
        init: undefined,
      },
      {
        method: 'POST',
        path: '/api/v1/skills/import',
        init: { body: { force: true } },
      },
      {
        method: 'POST',
        path: '/api/v1/skills/add',
        init: {
          body: {
            repository: 'anthropics/skills',
            skills: ['pdf'],
            force: false,
          },
        },
      },
      {
        method: 'POST',
        path: '/api/v1/skills/update',
        init: { body: { skills: ['pdf'] } },
      },
      {
        method: 'DELETE',
        path: '/api/v1/skills/{name}',
        init: { params: { path: { name: 'pdf' } } },
      },
    ])
  })
})
