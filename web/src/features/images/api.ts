// Запросы образов: тонкие обёртки над типизированным клиентом SbxApi.
// Пути, разбор ошибок и режим-заглушка — на уровне shared/api (10.10.3).

import { ApiError, api } from '@/shared/api'
import type {
  Catalog,
  DocumentEnvelope,
  DocumentSummary,
} from '@/shared/api/contracts'

import type { ImageDocument } from './model'

/** Каталог агентов и инструментов движка (FR-IMG-04) */
export function readCatalog(): Promise<Catalog> {
  return api.getCatalog()
}

/** Список образов текущей библиотеки */
export function listImages(): Promise<DocumentSummary[]> {
  return api.listImages()
}

/** Документ образа с хешем (для сохранения с проверкой baseHash) */
export function readImage(id: string): Promise<DocumentEnvelope> {
  return api.readImage(id)
}

/** Сохранить образ */
export function saveImage(
  id: string,
  document: ImageDocument,
  baseHash?: string,
): Promise<DocumentEnvelope> {
  return api.saveImage(id, document, baseHash)
}

/**
 * Запуск проверки образа: 202 и операция `image.validate`.
 * Список проблем — в `error.details` завершённой операции.
 */
export function submitImageValidate(id: string) {
  return api.submitImageValidate(id)
}

/**
 * Запуск предпросмотра рендера: 202 и операция `image.render`.
 * Точка рендера ставится другим исполнителем и может отсутствовать:
 * 404 — не сбой (isRenderUnavailable).
 */
export function submitImageRender(id: string) {
  return api.submitImageRender(id)
}

/** render.json последнего рендера (после завершения операции) */
export function imageRenderResult(id: string) {
  return api.readImageRender(id)
}

/** Исходник файла библиотеки: images/<имя>.yaml, groups/<имя>.yaml (только чтение) */
export function readFileSource(path: string) {
  return api.libraryFileSource(path)
}

/** 404 от точек рендера — «недоступно в этой сборке», не сбой */
export function isRenderUnavailable(error: unknown): boolean {
  return error instanceof ApiError && error.status === 404
}
