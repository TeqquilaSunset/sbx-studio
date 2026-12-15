// Карточка ошибки сохранения (T-1.8.1): что случилось и что сделать;
// код ошибки ядром — моноширинно. Введённое остаётся в форме.

import { useTranslation } from 'react-i18next'

import { ApiError } from '@/shared/api/client'
import { ErrorCard } from '@/shared/ui/error-card'

export function SaveErrorCard({ error }: { error: unknown }) {
  const { t } = useTranslation('settings')
  const code = error instanceof ApiError ? error.body.code : null
  return (
    <ErrorCard
      title={t('saveError.title')}
      what={
        <>
          {t('saveError.what')}{' '}
          {code ? (
            <code className="rounded-xs bg-surface-2 px-1 font-mono text-base">
              {code}
            </code>
          ) : null}
        </>
      }
      whatToDo={t('saveError.whatToDo')}
    />
  )
}
