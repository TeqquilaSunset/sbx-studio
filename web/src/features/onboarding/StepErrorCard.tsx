// Карточка ошибки шага мастера (FR-GEN-03, NFR-REL-03): заголовок, перевод
// кода ошибки, код, подробности и подсказки, технические подробности под
// раскрытием и повтор действия.

import { useTranslation } from 'react-i18next'

import type { ErrorBody } from '@/shared/api/contracts'
import { issueHintText, issueText } from '@/features/network/issue-text'
import { Button } from '@/shared/ui/button'

const NAMESPACES = ['onboarding', 'operations', 'common']

export interface StepErrorCardProps {
  title: string
  error: ErrorBody
  /** Пространства имён словарей кодов, по порядку */
  namespaces?: string[]
  onRetry?: () => void
}

export function StepErrorCard({
  title,
  error,
  namespaces = NAMESPACES,
  onRetry,
}: StepErrorCardProps) {
  const { t, i18n } = useTranslation(['onboarding', 'common'])
  const details = error.details ?? []
  const hints = error.hints ?? []
  const firstNamespace = namespaces[0] ?? 'onboarding'
  return (
    <section
      role="alert"
      className="flex flex-col gap-2 rounded-sm border border-danger bg-surface px-4 py-3"
    >
      <p className="m-0 font-medium text-danger">{title}</p>
      <p className="m-0 text-md">
        {issueText(
          i18n,
          { code: error.code, params: error.params },
          namespaces,
        )}
      </p>
      <p className="sbx-mono sbx-muted m-0 text-xs">
        {t('error.code', { code: error.code })}
      </p>
      {details.length > 0 ? (
        <ul className="m-0 flex list-disc flex-col gap-1 pl-5 text-sm">
          {details.map((detail, index) => (
            <li key={index}>
              {issueText(i18n, detail, namespaces)}
              {detail.hint ? (
                <span className="text-fg-muted">
                  {' '}
                  — {issueHintText(i18n, detail.hint, firstNamespace)}
                </span>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
      {hints.length > 0 ? (
        <ul className="m-0 flex list-disc flex-col gap-1 pl-5 text-sm">
          {hints.map((hint) => (
            <li key={hint}>{issueHintText(i18n, hint, firstNamespace)}</li>
          ))}
        </ul>
      ) : null}
      {error.technical !== '' ? (
        <details className="text-sm">
          <summary className="sbx-muted cursor-pointer text-sm font-medium">
            {t('error.technical')}
          </summary>
          <pre className="sbx-mono m-0 mt-1 max-h-64 overflow-auto rounded-xs border border-border bg-surface-2 p-2 font-mono text-xs break-words whitespace-pre-wrap">
            {error.technical}
          </pre>
        </details>
      ) : null}
      {onRetry ? (
        <div>
          <Button variant="secondary" size="sm" onClick={onRetry}>
            {t('common:actions.retry')}
          </Button>
        </div>
      ) : null}
    </section>
  )
}
