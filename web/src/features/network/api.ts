// Запросы сетевых групп: тонкие обёртки над типизированным клиентом SbxApi.
// Пути, разбор ошибок и режим-заглушка — на уровне shared/api (10.10.3).

import { api } from '@/shared/api'
import type {
  DocumentEnvelope,
  DocumentSummary,
} from '@/shared/api/contracts'

import type { NetworkGroupDocument } from './model'
import { listImages, readImage } from '@/features/images/api'

/** Список групп текущей библиотеки */
export function listNetworkGroups(): Promise<DocumentSummary[]> {
  return api.listNetworkGroups()
}

/** Документ группы с хешем (для сохранения с проверкой baseHash) */
export function readNetworkGroup(id: string): Promise<DocumentEnvelope> {
  return api.readNetworkGroup(id)
}

/** Сохранить группу; новое имя файла создаёт документ */
export function saveNetworkGroup(
  id: string,
  document: NetworkGroupDocument,
  baseHash?: string,
): Promise<DocumentEnvelope> {
  return api.saveNetworkGroup(id, document, baseHash)
}

/** Удалить группу; при ссылках — 409 network.group_in_use (FR-LIB-03) */
export function deleteNetworkGroup(id: string): Promise<void> {
  return api.deleteNetworkGroup(id)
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
  const [summaries] = await Promise.all([listNetworkGroups()])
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
