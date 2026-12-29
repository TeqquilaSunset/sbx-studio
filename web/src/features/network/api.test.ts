// Тесты чтения сетевых групп (СИСТ-6): сбой чтения группы, списка образов
// или документа образа не подменяется нулём или пустым списком — ошибка
// доходит до экрана.

import { afterEach, describe, expect, it, vi } from 'vitest'

import { api } from '@/shared/api'
import type { DocumentSummary } from '@/shared/api/contracts'

import { loadGroupListInfo } from './api'

function summary(id: string): DocumentSummary {
  return {
    id,
    title: id,
    hash: `hash-${id}`,
    modifiedAt: '2026-12-28T10:00:00.000Z',
  }
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('loadGroupListInfo — ошибки чтения доходят до экрана', () => {
  it('сбой чтения документа группы не подменяется нулём хостов', async () => {
    vi.spyOn(api, 'listNetworkGroups').mockResolvedValue([summary('groups/g1')])
    vi.spyOn(api, 'readNetworkGroup').mockRejectedValue(
      new Error('group unreadable'),
    )

    await expect(loadGroupListInfo()).rejects.toThrow('group unreadable')
  })

  it('сбой чтения списка образов не подменяется списком без пометки', async () => {
    vi.spyOn(api, 'listNetworkGroups').mockResolvedValue([])
    vi.spyOn(api, 'listImages').mockRejectedValue(
      new Error('images unavailable'),
    )

    await expect(loadGroupListInfo()).rejects.toThrow('images unavailable')
  })

  it('сбой чтения документа образа не пропускается молча', async () => {
    vi.spyOn(api, 'listNetworkGroups').mockResolvedValue([])
    vi.spyOn(api, 'listImages').mockResolvedValue([summary('img-1')])
    vi.spyOn(api, 'readImage').mockRejectedValue(new Error('image unreadable'))

    await expect(loadGroupListInfo()).rejects.toThrow('image unreadable')
  })
})
