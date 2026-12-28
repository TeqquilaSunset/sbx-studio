// Запросы образов: тонкие обёртки над типизированным клиентом SbxApi.
// Пути, разбор ошибок и режим-заглушка — на уровне shared/api (10.10.3).

import { ApiError, api } from '@/shared/api'
import type {
  Catalog,
  DocumentEnvelope,
  DocumentSummary,
  ImageDeleteOptions,
  ImageDuplicateBody,
  ImageRenameBody,
  ImageState,
  RenderFile,
  RenderManifest,
  RenderRevision,
  SourceFile,
  SourcePutRequest,
} from '@/shared/api/contracts'

export type { RenderFile, RenderRevision } from '@/shared/api/contracts'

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

/** Манифест рендера: текущего или предыдущего (render/manifest) */
export function imageRenderManifest(
  id: string,
  revision: RenderRevision = 'current',
): Promise<RenderManifest> {
  return api.readImageRenderManifest(id, revision)
}

/** Файл кита из рендера: текст, обрезка, двоичность (render/file) */
export function imageRenderFile(
  id: string,
  path: string,
  revision: RenderRevision = 'current',
): Promise<RenderFile> {
  return api.readImageRenderFile(id, path, revision)
}

/** Исходник файла библиотеки: images/<имя>.yaml, groups/<имя>.yaml (только чтение) */
export function readFileSource(path: string) {
  return api.libraryFileSource(path)
}

/** Сохранить исходник файла: разбор, проверка и запись с baseHash (FR-LIB-07) */
export function saveFileSource(body: SourcePutRequest): Promise<SourceFile> {
  return api.saveFileSource(body)
}

/** Состояния образов: собран ли, расходится ли состав, ссылки и отчёт */
export function listImageStates(): Promise<ImageState[]> {
  return api.listImageStates()
}

/** Состояние одного образа; неизвестный — 404 render.image_not_found */
export function readImageState(id: string): Promise<ImageState> {
  return api.readImageState(id)
}

/** Дублировать образ с новым идентификатором */
export function duplicateImage(
  id: string,
  body: ImageDuplicateBody,
): Promise<DocumentEnvelope> {
  return api.duplicateImage(id, body)
}

/** Переименовать образ: новый идентификатор файла */
export function renameImage(
  id: string,
  body: ImageRenameBody,
): Promise<DocumentEnvelope> {
  return api.renameImage(id, body)
}

/** Удалить образ; при ссылках — 409 image.in_use, подтверждение — confirmReferences */
export function deleteImage(
  id: string,
  options?: ImageDeleteOptions,
): Promise<void> {
  return options === undefined
    ? api.deleteImage(id)
    : api.deleteImage(id, options)
}

/** 404 от точек рендера — «недоступно в этой сборке», не сбой */
export function isRenderUnavailable(error: unknown): boolean {
  return error instanceof ApiError && error.status === 404
}
