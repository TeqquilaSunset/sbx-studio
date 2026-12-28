// Данные списка образов: сводка ядра плюс поля документа, которых в ней нет
// (агент, инструменты), шаблон, тар, последние проверки и песочницы.
// Источники читаются параллельно: недоступный источник даёт «неизвестно»,
// а не сбой всего списка. Функции без компонентов; расхождение контракта
// (DocumentSummary без полей документа) отмечено в отчёте задачи T-1.8.3.

import { useQueryClient } from '@tanstack/react-query'

import { ApiError, api } from '@/shared/api'
import type {
  BuildReport,
  ImageState,
  PublicationView,
  TarView,
  TemplateView,
} from '@/shared/api/contracts'

import { listImages, readImage } from './api'
import {
  normalizeImageDocument,
  toolEntryName,
  type ValidateSummary,
} from './model'

/** Итог последней сборки образа: счётчики проверок и момент сборки */
export interface ImageChecks {
  passed: number
  failed: number
  skipped: number
  builtAt: string
}

/**
 * Ключ списка с дочитанными полями (ImageListInfo). Отдельный от
 * `['library', 'images', 'list']`, под которым лежит `DocumentSummary[]`:
 * инвалидация по префиксу `['library', 'images', 'list']` затрагивает оба.
 */
export const imageListInfoKey = ['library', 'images', 'list', 'info'] as const

/** Состояние публикаций образа: сколько публикаций и устарела ли какая-то */
export interface ImagePublicationInfo {
  count: number
  stale: boolean
  stores: string[]
}

/** Строка списка: сводка + поля документа, шаблон, тар, проверки, песочницы */
export interface ImageListInfo {
  id: string
  title: string
  version: string
  agent: string
  tools: string[]
  modifiedAt: string
  /** Публикации образа в хранилищах; null — не опубликован */
  publication: ImagePublicationInfo | null
  /** Ссылка шаблона образа; null — шаблона нет */
  template: string | null
  /** Хранилище шаблонов недоступно — показывать «неизвестно» */
  templateKnown: boolean
  /** Имя файла тара в папке раздачи; null — тара нет */
  tar: string | null
  /** Список таров недоступен — показывать «неизвестно» */
  tarKnown: boolean
  /** Итог последней сборки; null — образ не собирали */
  checks: ImageChecks | null
  /** Отчёт о сборке недоступен — показывать «неизвестно» */
  checksKnown: boolean
  /** Число песочниц, использующих шаблон образа */
  sandboxes: number
  /** Список шаблонов недоступен — песочницы неизвестны */
  sandboxesKnown: boolean
}

/** Значение источника и признак доступности: false — источник не ответил */
interface Loaded<T> {
  known: boolean
  value: T
}

async function loadSource<T>(
  load: () => Promise<T>,
  fallback: T,
): Promise<Loaded<T>> {
  try {
    return { known: true, value: await load() }
  } catch {
    return { known: false, value: fallback }
  }
}

async function loadChecks(id: string): Promise<Loaded<ImageChecks | null>> {
  try {
    const report = await api.imageReport(id)
    return {
      known: true,
      value: report === null ? null : checksFromReport(report),
    }
  } catch (error) {
    // 404 — отчёта нет, образ не собирали; прочие сбои — «неизвестно»
    if (error instanceof ApiError && error.status === 404) {
      return { known: true, value: null }
    }
    return { known: false, value: null }
  }
}

function checksFromReport(report: BuildReport): ImageChecks {
  return {
    passed: report.passed,
    failed: report.failed,
    skipped: report.skipped,
    builtAt: report.builtAt,
  }
}

/** Шаблон образа: предпочитается собранный конвейером docker.io/library/<id>:<версия> */
function templateForImage(
  templates: readonly TemplateView[],
  id: string,
  version: string,
  matched: TemplateView,
): TemplateView | null {
  const canonical = `docker.io/library/${id}:${version}`
  if (matched.reference === canonical) return matched
  return (
    templates.find(
      (item) => item.images.includes(id) && item.reference === canonical,
    ) ?? matched
  )
}

/**
 * Список с агентом, инструментами, шаблоном, таром, последними проверками и
 * песочницами. Сводка ядра (DocumentSummary) не несёт полей документа —
 * интерфейс дочитывает каждый образ.
 */
export async function loadImageListInfo(): Promise<ImageListInfo[]> {
  const summaries = await listImages()
  const [templates, tars, publications, states] = await Promise.all([
    loadSource(() => api.listTemplates(), [] as TemplateView[]),
    loadSource(() => api.listTars(), [] as TarView[]),
    loadSource(() => api.publications(), [] as PublicationView[]),
    loadSource(() => api.listImageStates(), [] as ImageState[]),
  ])
  const rows = await Promise.all(
    summaries.map(async (summary) => {
      // Несобранному образу отчёт не запрашиваем: иначе на каждый такой
      // образ уходит 404 (T-3.13.108, производительность). Неизвестное
      // состояние — запасной путь к отчёту.
      const state = states.known
        ? (states.value.find((item) => item.id === summary.id) ?? null)
        : null
      const [document, checks] = await Promise.all([
        readImage(summary.id)
          .then((envelope) => {
            const image = normalizeImageDocument(envelope.document)
            return {
              title: image.title || summary.title,
              version: image.version,
              agent:
                image.agent.kind === 'opencode' && image.agent.release
                  ? `opencode ${image.agent.release}`
                  : image.agent.kind,
              tools: image.tools
                .map(toolEntryName)
                .filter((name) => name !== ''),
              modifiedAt: envelope.modifiedAt,
            }
          })
          .catch(() => ({
            title: summary.title,
            version: '—',
            agent: '—',
            tools: [] as string[],
            modifiedAt: summary.modifiedAt,
          })),
        state?.built === false
          ? Promise.resolve({ known: true, value: null })
          : loadChecks(summary.id),
      ])
      return { summary, document, checks }
    }),
  )

  return rows.map(({ summary, document, checks }) => {
    const matched = templates.known
      ? (templates.value.find((item) => item.images.includes(summary.id)) ??
        null)
      : null
    const template = matched
      ? templateForImage(templates.value, summary.id, document.version, matched)
      : null
    const tar = tars.known
      ? (tars.value.find((item) => item.image === summary.id) ?? null)
      : null
    const imagePublications = publications.known
      ? publications.value.filter((item) => item.image === summary.id)
      : []
    const publication =
      imagePublications.length > 0
        ? {
            count: imagePublications.length,
            stale: imagePublications.some((item) => item.stale),
            stores: [
              ...new Set(
                imagePublications.map((item) => item.storeTitle ?? item.store),
              ),
            ],
          }
        : null
    return {
      id: summary.id,
      title: document.title,
      version: document.version,
      agent: document.agent,
      tools: document.tools,
      modifiedAt: document.modifiedAt,
      publication,
      template: template?.reference ?? null,
      templateKnown: templates.known,
      tar: tar?.name ?? null,
      tarKnown: tars.known,
      checks: checks.value,
      checksKnown: checks.known,
      sandboxes: template?.sandboxes.length ?? 0,
      sandboxesKnown: templates.known,
    }
  })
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
