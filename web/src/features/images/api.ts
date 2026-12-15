// Запросы образов: список, чтение, сохранение, проверка, предпросмотр рендера,
// исходник файла библиотеки. Режим-заглушка — мир из mock-library.

import createClient from 'openapi-fetch'

import { ApiError, api } from '@/shared/api'
import type { Operation } from '@/shared/api/contracts'
import type {
  DocumentEnvelope,
  DocumentSummary,
  RenderResult,
  SourceFile,
  ValidateResult,
  LibraryApiPaths,
} from './api-types'

import type { ImageDocument } from './model'
import {
  mockFileSource,
  mockListImages,
  mockReadImage,
  mockRenderResult,
  mockRequestRender,
  mockSaveImage,
  mockValidateImage,
} from '@/features/network/mock-library'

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

/** Список образов текущей библиотеки */
export async function listImages(): Promise<DocumentSummary[]> {
  if (api.mode === 'mock') return mockListImages()
  return unwrap(() =>
    client.GET('/api/v1/images', { credentials: 'same-origin' }),
  )
}

/** Документ образа с хешем (для сохранения с проверкой baseHash) */
export async function readImage(id: string): Promise<DocumentEnvelope> {
  if (api.mode === 'mock') return mockReadImage(id)
  return unwrap(() =>
    client.GET('/api/v1/images/{imageId}', {
      credentials: 'same-origin',
      params: { path: { imageId: id } },
    }),
  )
}

/** Сохранить образ */
export async function saveImage(
  id: string,
  document: ImageDocument,
  baseHash?: string,
): Promise<DocumentEnvelope> {
  if (api.mode === 'mock') return mockSaveImage(id, document, baseHash)
  return unwrap(() =>
    client.PUT('/api/v1/images/{imageId}', {
      credentials: 'same-origin',
      params: { path: { imageId: id } },
      body: { document, baseHash },
    }),
  )
}

/** Проверка образа: список ошибок и предупреждений с местом в файле */
export async function validateImage(id: string): Promise<ValidateResult> {
  if (api.mode === 'mock') return mockValidateImage(id)
  return unwrap(() =>
    client.POST('/api/v1/images/{imageId}/validate', {
      credentials: 'same-origin',
      params: { path: { imageId: id } },
    }),
  )
}

/**
 * Запуск предпросмотра рендера: 202 и операция. Точка рендера ставится
 * другим исполнителем и может отсутствовать: 404 — не сбой.
 */
export async function requestImageRender(id: string): Promise<Operation> {
  if (api.mode === 'mock') return mockRequestRender(id)
  return unwrap(() =>
    client.POST('/api/v1/images/{imageId}/render', {
      credentials: 'same-origin',
      params: { path: { imageId: id } },
    }),
  )
}

/** Результат предпросмотра рендера (после завершения операции) */
export async function imageRenderResult(id: string): Promise<RenderResult> {
  if (api.mode === 'mock') return mockRenderResult(id)
  return unwrap(() =>
    client.GET('/api/v1/images/{imageId}/render', {
      credentials: 'same-origin',
      params: { path: { imageId: id } },
    }),
  )
}

/** Исходник файла библиотеки: images/<имя>.yaml, groups/<имя>.yaml (только чтение) */
export async function readFileSource(path: string): Promise<SourceFile> {
  if (api.mode === 'mock') return mockFileSource(path)
  return unwrap(() =>
    client.GET('/api/v1/library/files/source', {
      credentials: 'same-origin',
      params: { query: { path } },
    }),
  )
}

/** 404 от точки рендера — «недоступно в этой сборке», не сбой */
export function isRenderUnavailable(error: unknown): boolean {
  return error instanceof ApiError && error.status === 404
}
