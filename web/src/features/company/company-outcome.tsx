// Итог операции `company.apply`: что сделано по шагам (приложение,
// сертификаты, провайдеры) и предупреждение о перезапуске демона
// (SC-35, FR-REG-14, T-3.14.16).

import { useTranslation } from 'react-i18next'
import { TriangleAlert } from 'lucide-react'

import { changeLabel, type CompanyApplyOutcome } from './company-model'

export interface CompanyOutcomeDetailsProps {
  outcome: CompanyApplyOutcome
  /** Название профиля для строки итога, если операция его не вернула */
  fallbackTitle: string
  fallbackVersion: string
}

export function CompanyOutcomeDetails({
  outcome,
  fallbackTitle,
  fallbackVersion,
}: CompanyOutcomeDetailsProps) {
  const { t } = useTranslation('company')
  const fields = (ids: readonly string[]): string =>
    ids.map((id) => changeLabel(id, t)).join('; ')
  const lines: Array<{
    key: string
    text: string
    tone?: 'muted' | 'warning'
  }> = []
  if (outcome.appApplied.length > 0) {
    lines.push({
      key: 'app-applied',
      text: t('resultApp', { fields: fields(outcome.appApplied) }),
    })
  }
  if (outcome.appAlready.length > 0) {
    lines.push({
      key: 'app-already',
      text: t('resultAppAlready', { fields: fields(outcome.appAlready) }),
      tone: 'muted',
    })
  }
  if (outcome.certificatesCreated.length > 0) {
    lines.push({
      key: 'certificates-created',
      text: t('resultCertificatesCreated', {
        names: outcome.certificatesCreated.join(', '),
      }),
    })
  }
  if (outcome.certificatesDifferent.length > 0) {
    lines.push({
      key: 'certificates-different',
      text: t('resultCertificatesDifferent', {
        names: outcome.certificatesDifferent.join(', '),
      }),
      tone: 'warning',
    })
  }
  if (outcome.providersCreated.length > 0) {
    lines.push({
      key: 'providers-created',
      text: t('resultProvidersCreated', {
        names: outcome.providersCreated.join(', '),
      }),
    })
  }
  if (outcome.providersExisting.length > 0) {
    lines.push({
      key: 'providers-existing',
      text: t('resultProvidersExisting', {
        names: outcome.providersExisting.join(', '),
      }),
      tone: 'muted',
    })
  }
  return (
    <div className="flex flex-col gap-2 rounded-sm border border-border p-3">
      <p role="status" className="m-0 font-medium text-success">
        {t('successTitle')}
      </p>
      <p className="m-0 text-sm">
        {t('successLine', {
          title: outcome.title ?? fallbackTitle,
          version: outcome.version ?? fallbackVersion,
        })}
      </p>
      {lines.length > 0 ? (
        <ul className="m-0 flex list-none flex-col gap-1 p-0 text-sm">
          {lines.map((line) => (
            <li
              key={line.key}
              className={
                line.tone === 'warning'
                  ? 'text-warning'
                  : line.tone === 'muted'
                    ? 'text-fg-muted'
                    : undefined
              }
            >
              {line.text}
            </li>
          ))}
        </ul>
      ) : null}
      {outcome.requiresRestart ? (
        <p
          role="note"
          className="m-0 flex items-start gap-2 text-sm text-warning"
          data-testid="company-restart-warning"
        >
          <TriangleAlert aria-hidden className="mt-0.5 size-4 flex-none" />
          <span>{t('restartWarning')}</span>
        </p>
      ) : null}
    </div>
  )
}
