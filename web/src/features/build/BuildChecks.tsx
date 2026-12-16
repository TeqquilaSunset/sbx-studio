// Результаты проверок образа из отчёта сборки (FR-IMG-11): счётчики
// пройдено/провалено/пропущено и список строк со статусом. У провалившихся
// строк вывод показан явно, у остальных — вторичной строкой.

import { useTranslation } from 'react-i18next'
import { CircleCheck, CircleHelp, CircleMinus, CircleX } from 'lucide-react'

import type { BuildReport, CheckResult } from '@/shared/api/contracts'
import { ErrorState, LoadingState } from '@/features/shell/states'

function CheckIcon({ status }: { status: string }) {
  if (status === 'pass') {
    return (
      <CircleCheck
        aria-hidden
        className="mt-0.5 size-4 flex-none text-success"
      />
    )
  }
  if (status === 'fail') {
    return (
      <CircleX aria-hidden className="mt-0.5 size-4 flex-none text-danger" />
    )
  }
  if (status === 'skip') {
    return (
      <CircleMinus
        aria-hidden
        className="mt-0.5 size-4 flex-none text-fg-muted"
      />
    )
  }
  return (
    <CircleHelp aria-hidden className="mt-0.5 size-4 flex-none text-fg-muted" />
  )
}

function CheckRow({ check }: { check: CheckResult }) {
  const { t } = useTranslation('build')
  const known =
    check.status === 'pass' ||
    check.status === 'fail' ||
    check.status === 'skip'
  const statusLabel = known
    ? t(`checks.status.${check.status}`)
    : t('checks.status.unknown', { status: check.status })
  const detail = check.detail ?? ''
  return (
    <li
      data-check-id={check.id}
      data-check-status={check.status}
      className="flex items-start gap-2 text-sm"
    >
      <CheckIcon status={check.status} />
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <div className="flex flex-wrap items-baseline gap-2">
          <span className="sbx-mono font-medium break-all">{check.id}</span>
          <span className="sbx-subtle text-xs">{statusLabel}</span>
        </div>
        {detail !== '' ? (
          check.status === 'fail' ? (
            <p className="m-0 text-sm break-words text-danger">{detail}</p>
          ) : (
            <p className="sbx-muted m-0 text-xs break-words">{detail}</p>
          )
        ) : null}
      </div>
    </li>
  )
}

export function BuildChecks({
  report,
  loading = false,
  error = null,
  onRetry,
}: {
  report: BuildReport | null
  loading?: boolean
  error?: unknown
  onRetry?: () => void
}) {
  const { t } = useTranslation('build')
  if (loading) {
    return <LoadingState label={t('checks.loading')} />
  }
  if (error !== null && error !== undefined) {
    return <ErrorState error={error} retry={onRetry} />
  }
  if (!report) return null
  return (
    <div className="flex flex-col gap-2">
      <div className="sbx-mono flex flex-wrap gap-x-4 gap-y-1 text-xs text-fg-muted">
        <span>{t('checks.passed', { count: report.passed })}</span>
        <span className={report.failed > 0 ? 'text-danger' : undefined}>
          {t('checks.failed', { count: report.failed })}
        </span>
        <span>{t('checks.skipped', { count: report.skipped })}</span>
      </div>
      {report.checks.length === 0 ? (
        <p className="sbx-muted m-0 text-sm">{t('checks.empty')}</p>
      ) : (
        <ul
          aria-label={t('checks.listAria')}
          className="m-0 flex list-none flex-col gap-2 p-0"
        >
          {report.checks.map((check, index) => (
            <CheckRow key={`${check.id}-${index}`} check={check} />
          ))}
        </ul>
      )}
    </div>
  )
}
