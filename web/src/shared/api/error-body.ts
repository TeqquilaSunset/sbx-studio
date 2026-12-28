// Тело ошибки для карточек (T-3.13.120): тело ApiError или нейтральная
// заглушка api.unknown; общая заглушка упавшей операции без подробностей.

import { ApiError } from './errors'
import type { ErrorBody } from './contracts'

/** Тело ошибки для карточки: тело ApiError или заглушка api.unknown */
export function toErrorBody(
  error: unknown,
  fallbackCode: ErrorBody['code'] = 'api.unknown',
): ErrorBody {
  if (error instanceof ApiError) return error.body
  return {
    code: fallbackCode,
    params: {},
    technical: error instanceof Error ? error.message : String(error),
    details: [],
    hints: [],
    output: '',
  }
}

/** Заглушка тела ошибки для упавшей операции без подробностей */
export function unknownOperationError(technical: string): ErrorBody {
  return {
    code: 'api.unknown',
    params: {},
    technical,
    details: [],
    hints: [],
    output: '',
  }
}
