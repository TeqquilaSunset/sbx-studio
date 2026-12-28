// Скачивание журнала операции (FR-OPS-02): текст журнала с ядра и сохранение
// файлом. Сбой (сеть, пустой ответ, ошибка ядра) возвращается с описанием —
// экран показывает его уведомлением об ошибке, а не молчит.

import { api, ApiError } from '@/shared/api'
import type { ErrorBody } from '@/shared/api/contracts'

export type LogDownloadFailure =
  | { kind: 'api'; error: ErrorBody }
  | { kind: 'empty' }
  | { kind: 'network'; technical: string }

/** Скачать журнал операции; сбой — описанием для уведомления, успех — null */
export async function downloadOperationLog(
  operationId: string,
): Promise<LogDownloadFailure | null> {
  try {
    const text = await api.logText(operationId)
    if (text === '') {
      return { kind: 'empty' }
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
    if (error instanceof ApiError) return { kind: 'api', error: error.body }
    return {
      kind: 'network',
      technical: error instanceof Error ? error.message : String(error),
    }
  }
}
