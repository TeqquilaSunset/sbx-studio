// Контракты документов библиотеки для экранов «Сеть» и «Образы».
// Новый файл вместо записей в shared/api/paths.ts: paths.ts принадлежит
// каркасу и будет заменён сгенерированными типами OpenAPI (T-1.8.2, T-1.8.3).
// Типы сверены с ядром: core/sbx_studio/api/{library,network,images}.py,
// library/service.py (DocumentSummary, DocumentEnvelope, SourceFile).

import type { ErrorBody, Operation } from '@/shared/api/contracts'

/** Краткое описание документа для списков (DocumentSummary ядра) */
export interface DocumentSummary {
  id: string
  title: string
  hash: string
  modifiedAt: string
}

/** Документ с хешем и временем изменения — общий вид чтения и записи */
export interface DocumentEnvelope {
  document: Record<string, unknown>
  hash: string
  modifiedAt: string
}

/** Одна подробность ошибки (Issue ядра, раздел 10.9) */
export interface LibraryIssue {
  file?: string | null
  key?: string | null
  line?: number | null
  column?: number | null
  code: string
  params?: Record<string, string | number>
  hint?: string | null
}

/** Результат проверки: предупреждения не делают проверку неудачной */
export interface ValidateResult {
  ok: boolean
  issues: LibraryIssue[]
}

/** Исходник файла: только чтение (SourceFile ядра) */
export interface SourceFile {
  path: string
  content: string
  hash: string
  modifiedAt: string
}

/** Тело PUT: документ формы и хеш файла, на котором основана правка */
export interface DocumentPutRequest {
  document: object
  baseHash?: string
}

/** Файлы предпросмотра рендера (точка рендера — WP-1.6, контракт уточняется) */
export interface RenderResult {
  files: Array<{ path: string; content: string }>
}

// Адреса ядра, нужные экранам сети и образов; общий вид — как в paths.ts
export interface LibraryApiPaths {
  '/api/v1/network/groups': {
    get: {
      responses: {
        200: { content: { 'application/json': DocumentSummary[] } }
      }
    }
  }
  '/api/v1/network/groups/{groupId}': {
    get: {
      parameters: { path: { groupId: string } }
      responses: {
        200: { content: { 'application/json': DocumentEnvelope } }
        404: { content: { 'application/json': { error: ErrorBody } } }
      }
    }
    put: {
      parameters: { path: { groupId: string } }
      requestBody: { content: { 'application/json': DocumentPutRequest } }
      responses: {
        200: { content: { 'application/json': DocumentEnvelope } }
        400: { content: { 'application/json': { error: ErrorBody } } }
        409: { content: { 'application/json': { error: ErrorBody } } }
      }
    }
    delete: {
      parameters: { path: { groupId: string } }
      responses: {
        204: { content: { 'application/json': never } }
        404: { content: { 'application/json': { error: ErrorBody } } }
        409: { content: { 'application/json': { error: ErrorBody } } }
      }
    }
  }
  '/api/v1/images': {
    get: {
      responses: {
        200: { content: { 'application/json': DocumentSummary[] } }
      }
    }
  }
  '/api/v1/images/{imageId}': {
    get: {
      parameters: { path: { imageId: string } }
      responses: {
        200: { content: { 'application/json': DocumentEnvelope } }
        404: { content: { 'application/json': { error: ErrorBody } } }
      }
    }
    put: {
      parameters: { path: { imageId: string } }
      requestBody: { content: { 'application/json': DocumentPutRequest } }
      responses: {
        200: { content: { 'application/json': DocumentEnvelope } }
        400: { content: { 'application/json': { error: ErrorBody } } }
        409: { content: { 'application/json': { error: ErrorBody } } }
      }
    }
  }
  '/api/v1/images/{imageId}/validate': {
    post: {
      parameters: { path: { imageId: string } }
      responses: {
        200: { content: { 'application/json': ValidateResult } }
        404: { content: { 'application/json': { error: ErrorBody } } }
      }
    }
  }
  '/api/v1/images/{imageId}/render': {
    post: {
      parameters: { path: { imageId: string } }
      responses: {
        202: { content: { 'application/json': Operation } }
        404: { content: { 'application/json': unknown } }
      }
    }
    get: {
      parameters: { path: { imageId: string } }
      responses: {
        200: { content: { 'application/json': RenderResult } }
        404: { content: { 'application/json': unknown } }
      }
    }
  }
  '/api/v1/library/files/source': {
    get: {
      parameters: { query: { path: string } }
      responses: {
        200: { content: { 'application/json': SourceFile } }
        400: { content: { 'application/json': { error: ErrorBody } } }
        404: { content: { 'application/json': { error: ErrorBody } } }
      }
    }
  }
}
