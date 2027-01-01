// Ход операции `company.apply` для действия «Доктора» «Применить заново»
// (FR-REG-14, FR-DIA-01, T-3.14.16): шаги и итог, карточка ошибки подачи,
// предупреждение о перезапуске демона; по завершении здоровье и зависимые
// данные перечитываются.

import { useTranslation } from 'react-i18next'

import { isActiveOperationStatus, toErrorBody } from '@/shared/api'
import type { Operation } from '@/shared/api/contracts'
import { useTrackedOperation } from '@/shared/api/queries'
import { ApiErrorCard } from '@/features/network/ApiErrorCard'
import { OperationSummary } from '@/features/operations/OperationSummary'

import { companyApplyOutcome, localizeCompanyError } from './company-model'
import { CompanyOutcomeDetails } from './company-outcome'
import { useRefreshAfterCompanyOperation } from './use-company-profile'

export interface CompanyOperationViewProps {
  operationId: string | null
  /** Идентификатор хранилища — запасное название профиля в итоге */
  storeId: string
  /** Операция ещё не создана: подача в полёте */
  pending?: boolean
  /** Ошибка подачи операции (POST .../company-profile/apply) */
  submitError?: unknown
  className?: string
}

export function CompanyOperationView({
  operationId,
  storeId,
  pending,
  submitError,
  className,
}: CompanyOperationViewProps) {
  const { t } = useTranslation(['company', 'operations', 'common'])
  const tracked = useTrackedOperation(operationId, {
    pollMs: 500,
    structuralSharing: true,
  })
  const operation = tracked.data
  useRefreshAfterCompanyOperation(operation)

  if (submitError !== undefined && submitError !== null) {
    const error = localizeCompanyError(toErrorBody(submitError), t)
    return (
      <ApiErrorCard
        title={t('submitFailed')}
        error={error}
        namespaces={['company', 'stores', 'common']}
        className={className}
      />
    )
  }
  if (operation === undefined) {
    if (operationId === null && pending !== true) return null
    return (
      <p role="status" className="m-0 text-sm text-fg-muted">
        {t('applying')}
      </p>
    )
  }

  // У конфликта режима политики значения из params переводятся в метки
  // режимов до показа карточкой операции
  const displayOperation: Operation =
    operation.error !== null && operation.error !== undefined
      ? { ...operation, error: localizeCompanyError(operation.error, t) }
      : operation
  const outcome =
    operation.status === 'succeeded' ? companyApplyOutcome(operation) : null

  return (
    <div className="flex flex-col gap-2">
      {isActiveOperationStatus(operation.status) ? (
        <p role="status" className="m-0 text-sm text-fg-muted">
          {t('applying')}
        </p>
      ) : null}
      <OperationSummary className={className} operation={displayOperation} />
      {operation.status === 'interrupted' ? (
        <p role="alert" className="m-0 text-md text-danger">
          {t('interrupted')}
        </p>
      ) : null}
      {outcome !== null ? (
        <CompanyOutcomeDetails
          outcome={outcome}
          fallbackTitle={storeId}
          fallbackVersion="—"
        />
      ) : null}
    </div>
  )
}
