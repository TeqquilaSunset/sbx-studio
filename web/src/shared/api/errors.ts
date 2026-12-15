// Ошибка API: тело `{ error: ErrorBody }` (10.9). Вынесено из client.ts,
// чтобы домены (domains/login.ts) могли бросать ту же ошибку без цикла импортов.

import type { ErrorBody } from './contracts'

export class ApiError extends Error {
  readonly status: number
  readonly body: ErrorBody

  constructor(status: number, body: ErrorBody) {
    super(body.technical || body.code)
    this.name = 'ApiError'
    this.status = status
    this.body = body
  }
}

export const asErrorBody = (value: unknown): ErrorBody => {
  const envelope = value as { error?: ErrorBody } | null
  return (
    envelope?.error ?? {
      code: 'api.unknown',
      technical: JSON.stringify(value ?? null),
      details: [],
      hints: [],
      output: '',
    }
  )
}
