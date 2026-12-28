// Уведомление о сбое отмены операции (СИСТ-3): общий заголовок для всех
// экранов, причина — перевод кода ошибки; не-API сбой показывается как
// api.unknown.

import { useTranslation } from 'react-i18next'

import { toErrorBody } from '@/shared/api'
import { messageText } from '@/features/shell/message-text'
import { Notification } from '@/shared/ui/notification'

export interface CancelErrorNoticeProps {
  error: unknown
  onDismiss?: () => void
  className?: string
}

export function CancelErrorNotice({
  error,
  onDismiss,
  className,
}: CancelErrorNoticeProps) {
  const { t, i18n } = useTranslation('operations')
  const body = toErrorBody(error)
  return (
    <Notification
      tone="error"
      title={t('cancelFailed')}
      description={messageText(i18n, {
        code: body.code,
        params: body.params,
      })}
      onDismiss={onDismiss}
      className={className}
    />
  )
}
