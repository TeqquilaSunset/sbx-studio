// Данные списка образов: сводка ядра плюс поля документа, которых в ней нет
// (агент, инструменты). Функции без компонентов; расхождение контракта
// (DocumentSummary без полей документа) отмечено в отчёте задачи T-1.8.3.

import { useQueryClient } from '@tanstack/react-query'

import { listImages, readImage } from './api'
import {
  normalizeImageDocument,
  toolEntryName,
  type ValidateSummary,
} from './model'

/** Строка списка: сводка + поля документа, которых нет в сводке */
export interface ImageListInfo {
  id: string
  title: string
  version: string
  agent: string
  tools: string[]
  modifiedAt: string
}

/**
 * Список с агентом и инструментами. Сводка ядра (DocumentSummary) не несёт
 * полей документа — интерфейс дочитывает каждый образ.
 */
export async function loadImageListInfo(): Promise<ImageListInfo[]> {
  const summaries = await listImages()
  return Promise.all(
    summaries.map(async (summary): Promise<ImageListInfo> => {
      try {
        const envelope = await readImage(summary.id)
        const image = normalizeImageDocument(envelope.document)
        return {
          id: summary.id,
          title: image.title || summary.title,
          version: image.version,
          agent:
            image.agent.kind === 'opencode' && image.agent.release
              ? `opencode ${image.agent.release}`
              : image.agent.kind,
          tools: image.tools.map(toolEntryName).filter((name) => name !== ''),
          modifiedAt: envelope.modifiedAt,
        }
      } catch {
        return {
          id: summary.id,
          title: summary.title,
          version: '—',
          agent: '—',
          tools: [],
          modifiedAt: summary.modifiedAt,
        }
      }
    }),
  )
}

/** Результат последней проверки образа в этом сеансе (кладёт ChecksTab) */
export function lastValidateResult(
  queryClient: ReturnType<typeof useQueryClient>,
  id: string,
): ValidateSummary | null {
  return (
    queryClient.getQueryData<ValidateSummary>([
      'library',
      'images',
      id,
      'validate',
    ]) ?? null
  )
}
