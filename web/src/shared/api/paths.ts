// Описание путей API в формате openapi-typescript. Пока ядро не раздаёт
// сгенерированную схему, интерфейс описан вручную по разделу 10.9 и будет
// заменён сгенерированным с теми же адресами и типами из contracts.ts.

import type {
  ErrorBody,
  LogPage,
  Operation,
  OperationList,
  SystemStatus,
} from './contracts'

export interface ApiPaths {
  '/api/v1/system/status': {
    get: {
      responses: {
        200: { content: { 'application/json': SystemStatus } }
      }
    }
  }
  '/api/v1/operations': {
    get: {
      parameters: { query: { limit?: number } }
      responses: {
        200: { content: { 'application/json': OperationList } }
      }
    }
  }
  '/api/v1/operations/{id}': {
    get: {
      parameters: { path: { id: string } }
      responses: {
        200: { content: { 'application/json': Operation } }
        404: { content: { 'application/json': { error: ErrorBody } } }
      }
    }
  }
  '/api/v1/operations/{id}/log': {
    get: {
      parameters: {
        path: { id: string }
        query: { from?: number; limit?: number; format?: 'text' }
      }
      responses: {
        200: { content: { 'application/json': LogPage; 'text/plain': string } }
        404: { content: { 'application/json': { error: ErrorBody } } }
      }
    }
  }
  '/api/v1/operations/{id}/cancel': {
    post: {
      parameters: { path: { id: string } }
      responses: {
        200: { content: { 'application/json': Operation } }
        202: { content: { 'application/json': Operation } }
        404: { content: { 'application/json': { error: ErrorBody } } }
        409: { content: { 'application/json': { error: ErrorBody } } }
      }
    }
  }
  '/api/v1/auth/session': {
    get: {
      responses: {
        200: { content: { 'application/json': { authenticated: boolean } } }
        401: { content: { 'application/json': { error: ErrorBody } } }
      }
    }
    post: {
      requestBody: { content: { 'application/json': { ticket: string } } }
      responses: {
        200: { content: { 'application/json': { authenticated: boolean } } }
        401: { content: { 'application/json': { error: ErrorBody } } }
      }
    }
  }
}
