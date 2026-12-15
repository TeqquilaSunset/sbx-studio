// Карточка ошибки API для экранов библиотеки: код тела и подробности
// переводятся словарями network/images (12.13: что случилось, почему,
// что сделать). В отличие от ErrorCard из states.tsx работает с
// пространствами имён экранов, а не operations.

import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'

import type { ErrorBody } from '@/shared/api/contracts'

import { issueHintText, issueText } from './issue-text'

export interface ApiErrorCardProps {
  title: ReactNode
  error: ErrorBody
  /** Пространства имён словарей кодов, по порядку */
  namespaces?: string[]
  className?: string
}

export function ApiErrorCard({
  title,
  error,
  namespaces = ['network'],
  className,
}: ApiErrorCardProps) {
  // Подписи секций — из ui (дизайн-система); коды ошибок — из словарей экранов
  const { t, i18n } = useTranslation('ui')
  const first = namespaces[0] ?? 'network'
  return (
    <section
      role="alert"
      className={
        className ??
        'flex flex-col gap-3 rounded-sm border border-danger bg-surface px-4 py-4'
      }
    >
      <p className="flex items-center gap-2 font-medium text-danger">{title}</p>
      <p className="m-0 text-md">
        {issueText(
          i18n,
          { code: error.code, params: error.params },
          namespaces,
        )}
      </p>
      {error.details && error.details.length > 0 ? (
        <div className="flex flex-col gap-1">
          <p className="m-0 text-md font-medium text-fg-muted">
            {t('errorCard.why')}
          </p>
          <ul className="m-0 flex list-disc flex-col gap-1 pl-5 text-md">
            {error.details.map((detail, index) => (
              <li key={index}>
                {issueText(i18n, detail, namespaces)}
                {detail.hint ? (
                  <span className="text-fg-muted">
                    {' '}
                    — {issueHintText(i18n, detail.hint, first)}
                  </span>
                ) : null}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {error.hints && error.hints.length > 0 ? (
        <div className="flex flex-col gap-1">
          <p className="m-0 text-md font-medium text-fg-muted">
            {t('errorCard.whatToDo')}
          </p>
          <ul className="m-0 flex list-disc flex-col gap-1 pl-5 text-md">
            {error.hints.map((hint) => (
              <li key={hint}>{issueHintText(i18n, hint, first)}</li>
            ))}
          </ul>
        </div>
      ) : null}
    </section>
  )
}
