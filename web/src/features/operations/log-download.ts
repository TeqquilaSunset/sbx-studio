// Скачивание журнала операции (FR-OPS-02): текст журнала с ядра и сохранение
// файлом. Сбой (сеть, пустой ответ) возвращается телом ошибки — экран
// показывает его карточкой, а не молчит.

import { api, ApiError } from '@/shared/api'
import type { ErrorBody } from '@/shared/api/contracts'

function errorBody(code: string, technical: string): ErrorBody {
  return {
    code,
    params: {},
    technical,
    details: [],
    hints: [],
    output: '',
  }
}

/** Скачать журнал операции; ошибка — телом для карточки, успех — null */
export async function downloadOperationLog(
  operationId: string,
): Promise<ErrorBody | null> {
  try {
    const text = await api.logText(operationId)
    if (text === '') {
      return errorBody('operation.log_empty', 'operation log is empty')
    }
    const blob = new Blob([text], { type: 'text/plain;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const anchor = document.createElement('a')
    anchor.href = url
    anchor.download = `operation-${operationId}.log`
    anchor.click()
    URL.revokeObjectURL(url)
    return null
  } catch (error) {
    if (error instanceof ApiError) return error.body
    return errorBody(
      'operation.log_download_failed',
      error instanceof Error ? error.message : String(error),
    )
  }
}
