// Карточка ошибки API для экранов библиотеки: код тела и подробности
// переводятся словарями network/images (12.13: что случилось, почему,
// что сделать). В отличие от ErrorCard из states.tsx работает с
// пространствами имён экранов, а не operations.

import { RefreshCw } from 'lucide-react'
import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { Link } from '@tanstack/react-router'

import { ApiError } from '@/shared/api'
import type { ErrorBody } from '@/shared/api/contracts'
import { Button } from '@/shared/ui/button'

import { issueHintText, issueText } from './issue-text'

export interface ApiErrorCardProps {
  title: ReactNode
  error: ErrorBody
  /** Пространства имён словарей кодов, по порядку */
  namespaces?: string[]
  className?: string
  /** Повторить чтение — кнопка «Повторить» */
  onRetry?: () => void
  /** Код, технические подробности под раскрытием и ссылка на журнал операций */
  showDiagnostics?: boolean
}

/** Тело ошибки из исключения; неожиданный сбой — нейтральное api.unknown */
export function errorBodyOf(error: unknown): ErrorBody {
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

export function ApiErrorCard({
  title,
  error,
  namespaces = ['network'],
  className,
  onRetry,
  showDiagnostics = false,
}: ApiErrorCardProps) {
  // Подписи секций — из ui (дизайн-система); коды ошибок — из словарей экранов
  const { t, i18n } = useTranslation('ui')
  const { t: tNetwork } = useTranslation('network')
  const { t: tCommon } = useTranslation('common')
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
      {showDiagnostics ? (
        <p className="sbx-mono sbx-muted m-0 text-xs break-all">
          {tNetwork('error.code', { code: error.code })}
        </p>
      ) : null}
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
      {showDiagnostics && error.technical !== '' ? (
        <details className="text-md">
          <summary className="sbx-muted cursor-pointer select-none">
            {tNetwork('error.technical')}
          </summary>
          <pre className="sbx-mono m-0 mt-1 max-h-64 overflow-auto rounded-xs border border-border bg-surface-2 p-2 font-mono text-xs break-words whitespace-pre-wrap">
            {error.technical}
          </pre>
        </details>
      ) : null}
      {onRetry !== undefined || showDiagnostics ? (
        <div className="flex flex-wrap items-center gap-3">
          {onRetry ? (
            <Button variant="secondary" size="sm" onClick={onRetry}>
              <RefreshCw aria-hidden className="size-4" />
              {tCommon('actions.retry')}
            </Button>
          ) : null}
          {showDiagnostics ? (
            <Link
              to="/operations"
              className="text-md underline underline-offset-2 hover:text-fg-muted"
            >
              {tCommon('actions.openOperations')}
            </Link>
          ) : null}
        </div>
      ) : null}
    </section>
  )
}
