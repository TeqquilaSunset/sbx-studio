// Тесты общих помощников тела ошибки (T-3.13.120): тело ApiError,
// заглушка api.unknown для неожиданного сбоя и заглушка упавшей операции.

import { describe, expect, it } from 'vitest'

import { ApiError } from './errors'
import { toErrorBody, unknownOperationError } from './error-body'
import type { ErrorBody } from './contracts'

const body: ErrorBody = {
  code: 'volume.remove_failed',
  params: { name: 'v-free' },
  technical: 'still listed',
  details: [],
  hints: [],
  output: '',
}

describe('toErrorBody (T-3.13.120)', () => {
  it('возвращает тело ApiError без изменений', () => {
    const error = new ApiError(409, body)
    expect(toErrorBody(error)).toBe(body)
  })

  it('неожиданный сбой — заглушка api.unknown с подробностями ошибки', () => {
    expect(toErrorBody(new Error('boom'))).toEqual({
      code: 'api.unknown',
      params: {},
      technical: 'boom',
      details: [],
      hints: [],
      output: '',
    })
    expect(toErrorBody('boom')).toMatchObject({
      code: 'api.unknown',
      technical: 'boom',
    })
    expect(toErrorBody(new Error('boom'), 'internal.error')).toMatchObject({
      code: 'internal.error',
      technical: 'boom',
    })
  })
})

describe('unknownOperationError (T-3.13.120)', () => {
  it('заглушка упавшей операции без подробностей', () => {
    expect(unknownOperationError('operation failed')).toEqual({
      code: 'api.unknown',
      params: {},
      technical: 'operation failed',
      details: [],
      hints: [],
      output: '',
    })
  })
})
