// Уведомление об ошибке скачивания журнала: сбой сети, пустой ответ или
// ошибка ядра с переведённым кодом.

import { useTranslation } from 'react-i18next'

import { Notification } from '@/shared/ui/notification'
import { messageText } from '@/features/shell/message-text'

import type { LogDownloadFailure } from './log-download'

export function LogDownloadError({ failure }: { failure: LogDownloadFailure }) {
  const { t, i18n } = useTranslation('operations')
  const description =
    failure.kind === 'api'
      ? messageText(i18n, {
          code: failure.error.code,
          params: failure.error.params,
        })
      : failure.kind === 'empty'
        ? t('log.downloadEmpty')
        : t('log.downloadNetwork')
  return (
    <Notification
      tone="error"
      title={t('log.downloadFailed')}
      description={description}
    />
  )
}
