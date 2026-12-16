// Тело ошибки для карточек экрана «Раздача»: тело ApiError или нейтральная
// заглушка для неожиданных сбоев.

import { ApiError } from '@/shared/api'
import type { ErrorBody } from '@/shared/api/contracts'

export function distributionErrorBody(error: unknown): ErrorBody {
  if (error instanceof ApiError) return error.body
  return {
    code: 'api.unknown',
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
