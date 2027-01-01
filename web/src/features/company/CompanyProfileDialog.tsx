// Диалог SC-35 «Профиль компании: предпросмотр и применение» (FR-REG-14,
// T-3.14.16): читает предпросмотр «что изменится», показывает изменяемые
// параметры на виду и совпадающие под свёрткой, предупреждает о перезапуске
// демона и применяет профиль одной операцией `company.apply` с ходом,
// итогом по шагам и карточками ошибок. Ответ store.unauthorized открывает
// обновление пароля (T-3.14.20) с перечитыванием предпросмотра.

import { useEffect, useMemo, useRef, useState } from 'react'
import { Link } from '@tanstack/react-router'
import { useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'

import {
  isActiveOperationStatus,
  toErrorBody,
  unknownOperationError,
} from '@/shared/api'
import type {
  CompanyChange,
  ErrorBody,
  Operation,
  StoreSummary,
} from '@/shared/api/contracts'
import { useTrackedOperation } from '@/shared/api/queries'
import { ApiErrorCard } from '@/features/network/ApiErrorCard'
import { StatusChip } from '@/features/operations/status'
import { messageText } from '@/features/shell/message-text'
import { EmptyState, LoadingState } from '@/features/shell/states'
import { StoreOperationProgress } from '@/features/stores/StoreOperationProgress'
import { StorePasswordDialog } from '@/features/stores/StorePasswordDialog'
import { useStores } from '@/features/stores/use-stores'
import { formatNumber } from '@/shared/lib/format'
import { Button } from '@/shared/ui/button'
import { Dialog } from '@/shared/ui/dialog'
import { StatusBadge } from '@/shared/ui/status-badge'

import {
  changeLabel,
  companyApplyOutcome,
  formatChangeValue,
  localizeCompanyError,
  splitCompanyChanges,
} from './company-model'
import { CompanyOutcomeDetails } from './company-outcome'
import {
  invalidateAfterCompanyApply,
  useApplyCompanyProfile,
  useCompanyProfilePreview,
} from './use-company-profile'

const ISSUE_NAMESPACES = ['company', 'stores', 'network', 'common']

function ChangeRow({
  change,
  highlight,
}: {
  change: CompanyChange
  highlight?: boolean
}) {
  const { t, i18n } = useTranslation('company')
  const lang = i18n.language
  return (
    <li
      data-change-id={change.id}
      className={
        highlight
          ? 'flex flex-col gap-1 rounded-sm border border-border bg-surface-2 p-2.5 text-sm'
          : 'flex flex-col gap-1 p-1 text-sm'
      }
    >
      <span className="flex flex-wrap items-center gap-2">
        <span className="font-medium text-fg">{changeLabel(change.id, t)}</span>
        {highlight ? (
          <StatusBadge tone="warning" variant="pill">
            {t('changeMark')}
          </StatusBadge>
        ) : null}
      </span>
      <dl className="m-0 grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-sm">
        <dt className="sbx-muted">{t('nowLabel')}</dt>
        <dd className="m-0 break-words">
          {formatChangeValue(change.id, change.current, t, lang)}
        </dd>
        <dt className="sbx-muted">{t('afterLabel')}</dt>
        <dd className="m-0 break-words">
          {formatChangeValue(change.id, change.target, t, lang)}
        </dd>
      </dl>
    </li>
  )
}

export interface CompanyProfileDialogProps {
  storeId: string
  /** Название хранилища для подписей */
  storeTitle?: string
  onClose: () => void
  /** Профиль применён: родитель может перечитать свои данные */
  onApplied?: () => void
}

export function CompanyProfileDialog({
  storeId,
  storeTitle,
  onClose,
  onApplied,
}: CompanyProfileDialogProps) {
  const { t, i18n } = useTranslation(['company', 'stores', 'common'])
  const queryClient = useQueryClient()
  const preview = useCompanyProfilePreview(storeId)
  const applyMutation = useApplyCompanyProfile()
  const stores = useStores()
  const [operation, setOperation] = useState<Operation | null>(null)
  const [submitError, setSubmitError] = useState<ErrorBody | null>(null)
  const [passwordOpen, setPasswordOpen] = useState(false)

  // Операция, пришедшая уже завершённой, в опросе не нуждается; активная —
  // следится через общий кеш операций, пока не станет терминальной
  const initialActive =
    operation !== null && isActiveOperationStatus(operation.status)
  const tracked = useTrackedOperation(
    initialActive ? (operation?.id ?? null) : null,
  )
  const current = operation ? (tracked.data ?? operation) : null
  const active = current !== null && isActiveOperationStatus(current.status)
  const succeeded = current?.status === 'succeeded'
  const failed = current?.status === 'failed'
  const interrupted = current?.status === 'interrupted'

  const onAppliedRef = useRef(onApplied)
  useEffect(() => {
    onAppliedRef.current = onApplied
  })
  const finishedRef = useRef<string | null>(null)
  useEffect(() => {
    if (current === null || active) return
    if (finishedRef.current === current.id) return
    finishedRef.current = current.id
    invalidateAfterCompanyApply(queryClient)
    if (current.status === 'succeeded') onAppliedRef.current?.()
  }, [current, active, queryClient])

  const previewData = preview.data
  const displayStore = storeTitle ?? storeId
  const profileTitle = previewData?.title ?? displayStore
  const profileVersion = previewData?.version ?? '—'
  const split = splitCompanyChanges(
    previewData?.found === true ? (previewData.changes ?? []) : [],
  )

  const previewError = preview.isError
    ? localizeCompanyError(toErrorBody(preview.error), t)
    : null
  const submitErrorBody = submitError
    ? localizeCompanyError(submitError, t)
    : null
  const rawOperationError =
    failed && current !== null
      ? (current.error ??
        unknownOperationError(
          `company profile operation ${current.id} finished with status ${current.status}`,
        ))
      : null
  const operationError = rawOperationError
    ? localizeCompanyError(rawOperationError, t)
    : null
  const unauthorized =
    previewError?.code === 'store.unauthorized' ||
    submitErrorBody?.code === 'store.unauthorized' ||
    operationError?.code === 'store.unauthorized'

  const canApply =
    previewData?.found === true &&
    split.changed.length > 0 &&
    current === null &&
    !applyMutation.isPending
  const showRetry = submitErrorBody !== null || failed || interrupted

  const submitApply = async () => {
    if (applyMutation.isPending) return
    setSubmitError(null)
    setOperation(null)
    setPasswordOpen(false)
    try {
      const started = await applyMutation.mutateAsync(storeId)
      setOperation(started)
    } catch (error) {
      setSubmitError(toErrorBody(error))
    }
  }

  const handlePasswordSaved = () => {
    setPasswordOpen(false)
    setOperation(null)
    setSubmitError(null)
    void preview.refetch()
  }

  const passwordStore = useMemo<StoreSummary | null>(() => {
    const found = stores.data?.find((store) => store.id === storeId)
    if (found) return found
    if (!passwordOpen) return null
    // Карточка хранилища ещё не прочитана — диалогу пароля хватит имени и
    // идентификатора: документ он читает сам
    return {
      id: storeId,
      title: displayStore,
      kind: 'oci',
      endpoint: '',
      namespace: '',
      auth: { method: 'credentials' },
      baseHash: '',
      pathPrefix: null,
      ca: null,
      file: null,
      publicationCount: 0,
      credentialPresent: true,
    }
  }, [displayStore, passwordOpen, storeId, stores.data])

  if (passwordOpen && passwordStore !== null) {
    return (
      <StorePasswordDialog
        store={passwordStore}
        onClose={() => setPasswordOpen(false)}
        onSaved={handlePasswordSaved}
      />
    )
  }

  const passwordButton = unauthorized ? (
    <Button variant="primary" size="sm" onClick={() => setPasswordOpen(true)}>
      {t('stores:password.action')}
    </Button>
  ) : null

  const openLogLink = current ? (
    <Link
      to="/operations/$id"
      params={{ id: current.id }}
      className="text-sm underline underline-offset-2 hover:text-fg-muted"
    >
      {t('openLog')}
    </Link>
  ) : null

  const primaryAction = () => {
    if (succeeded) {
      onClose()
      return
    }
    if (showRetry) {
      if (!applyMutation.isPending) void submitApply()
      return
    }
    if (canApply) void submitApply()
  }

  const footer = () => {
    if (succeeded) {
      return (
        <Button variant="primary" onClick={onClose}>
          {t('done')}
        </Button>
      )
    }
    if (active) {
      return (
        <Button variant="secondary" onClick={onClose}>
          {t('close')}
        </Button>
      )
    }
    if (showRetry) {
      return (
        <>
          <Button variant="secondary" onClick={onClose}>
            {t('close')}
          </Button>
          <Button
            variant="primary"
            loading={applyMutation.isPending}
            disabled={applyMutation.isPending}
            onClick={() => void submitApply()}
          >
            {t('retry')}
          </Button>
        </>
      )
    }
    if (preview.isPending || previewError !== null) {
      return (
        <Button variant="secondary" onClick={onClose}>
          {t('close')}
        </Button>
      )
    }
    if (previewData?.found !== true || split.changed.length === 0) {
      return (
        <Button variant="secondary" onClick={onClose}>
          {t('close')}
        </Button>
      )
    }
    return (
      <>
        <Button
          variant="secondary"
          disabled={applyMutation.isPending}
          onClick={onClose}
        >
          {t('cancel')}
        </Button>
        <Button
          variant="primary"
          loading={applyMutation.isPending}
          disabled={!canApply}
          onClick={() => void submitApply()}
        >
          {previewData.applied ? t('applyAgain') : t('apply')}
        </Button>
      </>
    )
  }

  const outcome = succeeded && current ? companyApplyOutcome(current) : null

  return (
    <Dialog
      open
      onClose={onClose}
      title={t('title')}
      size="md"
      onPrimary={primaryAction}
      footer={footer()}
    >
      <div className="flex flex-col gap-4">
        {preview.isPending ? <LoadingState label={t('loading')} /> : null}

        {previewError !== null ? (
          <div className="flex flex-col items-start gap-2">
            <ApiErrorCard
              title={t('loadFailed')}
              error={previewError}
              namespaces={ISSUE_NAMESPACES}
              onRetry={() => void preview.refetch()}
              showDiagnostics
            />
            {previewError.code === 'store.unauthorized' ? passwordButton : null}
          </div>
        ) : null}

        {previewData?.found === false ? (
          <EmptyState
            title={t('notFound')}
            hint={t('notFoundHint', { store: displayStore })}
          />
        ) : null}

        {previewData?.found === true ? (
          <>
            <div className="flex flex-col gap-1">
              <p className="m-0 text-md font-medium">
                {t('profile', {
                  title: profileTitle,
                  version: profileVersion,
                })}
              </p>
              <p className="sbx-muted m-0 text-sm">
                {t('store', { store: displayStore })}
              </p>
            </div>

            {applyMutation.isPending && current === null ? (
              <p role="status" className="sbx-muted m-0 text-sm">
                {t('applying')}
              </p>
            ) : null}

            {submitErrorBody !== null ? (
              <div className="flex flex-col items-start gap-2">
                <ApiErrorCard
                  title={t('submitFailed')}
                  error={submitErrorBody}
                  namespaces={ISSUE_NAMESPACES}
                  showDiagnostics
                />
                {submitErrorBody.code === 'store.unauthorized'
                  ? passwordButton
                  : null}
              </div>
            ) : null}

            {current === null && submitErrorBody === null ? (
              split.changed.length === 0 ? (
                <div className="flex flex-col gap-1">
                  <p className="m-0 text-md font-medium">
                    {previewData.applied ? t('alreadyApplied') : t('noChanges')}
                  </p>
                  <p className="sbx-muted m-0 max-w-[70ch] text-sm">
                    {previewData.applied
                      ? t('alreadyAppliedHint')
                      : t('noChangesHint')}
                  </p>
                </div>
              ) : (
                <>
                  {previewData.applied ? (
                    <p
                      role="note"
                      className="m-0 max-w-[70ch] text-sm text-warning"
                    >
                      {t('previouslyApplied')}
                    </p>
                  ) : null}
                  <section
                    aria-label={t('changesHeading')}
                    className="flex flex-col gap-2"
                  >
                    <h3 className="m-0 text-sm font-medium">
                      {t('changesHeading')}
                    </h3>
                    <ul className="m-0 flex list-none flex-col gap-2 p-0">
                      {split.changed.map((change) => (
                        <ChangeRow key={change.id} change={change} highlight />
                      ))}
                    </ul>
                  </section>
                  {split.unchanged.length > 0 ? (
                    <details className="rounded-sm border border-border p-3">
                      <summary className="cursor-pointer text-sm font-medium">
                        {t('unchangedSummary', {
                          count: formatNumber(split.unchanged.length, {
                            lang: i18n.language,
                          }),
                        })}
                      </summary>
                      <ul className="m-0 mt-2 flex list-none flex-col gap-1 p-0">
                        {split.unchanged.map((change) => (
                          <ChangeRow key={change.id} change={change} />
                        ))}
                      </ul>
                    </details>
                  ) : null}
                  <p
                    role="note"
                    className="m-0 max-w-[70ch] text-sm text-warning"
                  >
                    {t('warning')}
                  </p>
                </>
              )
            ) : null}
          </>
        ) : null}

        {current !== null ? (
          <section className="flex flex-col gap-3">
            <div className="flex flex-wrap items-center gap-2 text-md">
              <span className="font-medium">
                {messageText(i18n, current.title)}
              </span>
              <StatusChip status={current.status} />
              {openLogLink}
            </div>
            {active ? (
              <p role="status" className="sbx-muted m-0 text-sm">
                {t('applying')}
              </p>
            ) : null}
            <StoreOperationProgress
              operation={current}
              stepsLabel={t('stepsLabel')}
            />
            {operationError !== null ? (
              <div className="flex flex-col items-start gap-2">
                <ApiErrorCard
                  title={t('applyFailed')}
                  error={operationError}
                  namespaces={ISSUE_NAMESPACES}
                  showDiagnostics
                />
                {operationError.code === 'store.unauthorized'
                  ? passwordButton
                  : null}
              </div>
            ) : null}
            {interrupted ? (
              <p role="alert" className="m-0 text-md text-danger">
                {t('interrupted')}
              </p>
            ) : null}
            {outcome !== null ? (
              <CompanyOutcomeDetails
                outcome={outcome}
                fallbackTitle={profileTitle}
                fallbackVersion={profileVersion}
              />
            ) : null}
          </section>
        ) : null}
      </div>
    </Dialog>
  )
}
