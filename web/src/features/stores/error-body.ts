// Тело ошибки для карточек экрана «Хранилища»: тело ApiError или нейтральная
// заглушка для неожиданных сбоев.

import { ApiError } from '@/shared/api'
import type { ErrorBody } from '@/shared/api/contracts'

export function storesErrorBody(error: unknown): ErrorBody {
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

/** Заглушка тела ошибки для упавшей операции проверки без подробностей */
export function unknownStoreOperationError(technical: string): ErrorBody {
  return {
    code: 'api.unknown',
    params: {},
    technical,
    details: [],
    hints: [],
    output: '',
  }
}
