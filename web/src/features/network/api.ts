// Запросы сетевых групп: список, чтение, сохранение с baseHash, удаление.
// Режим-заглушка обслуживается миром из mock-library (api.mode — единственная
// режимная ветка, в компонентах веток нет).

import createClient from 'openapi-fetch'

import { ApiError, api } from '@/shared/api'
import type {
  DocumentEnvelope,
  DocumentSummary,
  LibraryApiPaths,
} from '@/features/images/api-types'

import type { NetworkGroupDocument } from './model'
import {
  mockDeleteGroup,
  mockListGroups,
  mockReadGroup,
  mockSaveGroup,
} from './mock-library'

const client = createClient<LibraryApiPaths>({ credentials: 'same-origin' })

const unwrap = async <T>(
  call: () => Promise<{ data?: T; error?: unknown; response: Response }>,
): Promise<T> => {
  const { data, error, response } = await call()
  if (error !== undefined || !response.ok) {
    throw new ApiError(
      response.status,
      (error as { error?: ApiError['body'] })?.error ?? {
        code: 'api.unknown',
        technical: JSON.stringify(error ?? null),
        details: [],
        hints: [],
      },
    )
  }
  return data as T
}

/** Список групп текущей библиотеки */
export async function listNetworkGroups(): Promise<DocumentSummary[]> {
  if (api.mode === 'mock') return mockListGroups()
  return unwrap(() =>
    client.GET('/api/v1/network/groups', { credentials: 'same-origin' }),
  )
}

/** Документ группы с хешем (для сохранения с проверкой baseHash) */
export async function readNetworkGroup(id: string): Promise<DocumentEnvelope> {
  if (api.mode === 'mock') return mockReadGroup(id)
  return unwrap(() =>
    client.GET('/api/v1/network/groups/{groupId}', {
      credentials: 'same-origin',
      params: { path: { groupId: id } },
    }),
  )
}

/** Сохранить группу; новое имя файла создаёт документ */
export async function saveNetworkGroup(
  id: string,
  document: NetworkGroupDocument,
  baseHash?: string,
): Promise<DocumentEnvelope> {
  if (api.mode === 'mock') return mockSaveGroup(id, document, baseHash)
  return unwrap(() =>
    client.PUT('/api/v1/network/groups/{groupId}', {
      credentials: 'same-origin',
      params: { path: { groupId: id } },
      body: { document, baseHash },
    }),
  )
}

/** Удалить группу; при ссылках — 409 network.group_in_use (FR-LIB-03) */
export async function deleteNetworkGroup(id: string): Promise<void> {
  if (api.mode === 'mock') return mockDeleteGroup(id)
  await unwrap(() =>
    client.DELETE('/api/v1/network/groups/{groupId}', {
      credentials: 'same-origin',
      params: { path: { groupId: id } },
    }),
  )
}

/** Строка списка групп: число хостов и кто ссылается (образы) */
export interface GroupListInfo {
  summary: DocumentSummary
  hostCount: number
  /** Образы, у которых группа упомянута в network.groups */
  usedByImages: string[]
}

/**
 * Список с числом хостов и пометкой «используется образами». У списка ядра
 * (DocumentSummary) этих данных нет — интерфейс дочитывает документы групп
 * и образов; расхождение контракта отмечено в отчёте задачи T-1.8.2.
 */
export async function loadGroupListInfo(): Promise<GroupListInfo[]> {
  const [{ listImages, readImage }, summaries] = await Promise.all([
    import('@/features/images/api'),
    listNetworkGroups(),
  ])
  const groups = await Promise.all(
    summaries.map(async (summary) => {
      try {
        const envelope = await readNetworkGroup(summary.id)
        const hosts = (envelope.document as { hosts?: unknown }).hosts
        return {
          summary,
          hostCount: Array.isArray(hosts) ? hosts.length : 0,
          usedByImages: [] as string[],
        }
      } catch {
        return { summary, hostCount: 0, usedByImages: [] as string[] }
      }
    }),
  )
  let images: DocumentSummary[]
  try {
    images = await listImages()
  } catch {
    return groups // образы недоступны — пометка «используется» не показывается
  }
  const references = new Map<string, string[]>()
  await Promise.all(
    images.map(async (image) => {
      try {
        const envelope = await readImage(image.id)
        const network = (
          envelope.document as { network?: { groups?: unknown } }
        ).network
        const ids = Array.isArray(network?.groups)
          ? (network?.groups as unknown[]).filter(
              (value): value is string => typeof value === 'string',
            )
          : []
        for (const id of ids) {
          references.set(id, [...(references.get(id) ?? []), image.id])
        }
      } catch {
        // Битый образ пропускается: список групп не зависит от него
      }
    }),
  )
  return groups.map((group) => ({
    ...group,
    usedByImages: references.get(group.summary.id) ?? [],
  }))
}
