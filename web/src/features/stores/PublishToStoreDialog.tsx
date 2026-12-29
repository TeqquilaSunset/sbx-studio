// Диалог публикации выпуска в хранилище (T-3.1.12, FR-REG-06/09/12):
// выбор хранилища, предпросмотр состава паспорта, предупреждение для
// анонимного хранилища с подтверждением, подтверждение действия второго
// класса, перезапись существующего тега с вводом версии, прогресс операции
// по байтам с отменой и итог (ссылка, digest, размер, время).

import { useEffect, useMemo, useState, type ReactNode } from 'react'
import type { TFunction } from 'i18next'
import { Link } from '@tanstack/react-router'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'

import {
  ApiError,
  api,
  applyOperation,
  isActiveOperationStatus,
} from '@/shared/api'
import type {
  ErrorBody,
  Operation,
  PublicationView,
  StorePublishBody,
  StorePublishPreview,
  StoreSummary,
} from '@/shared/api/contracts'
import { useSystemStatus } from '@/shared/api/queries'
import { ApiErrorCard } from '@/features/network/ApiErrorCard'
import { StatusChip } from '@/features/operations/status'
import { EmptyState, LoadingState } from '@/features/shell/states'
import { formatDateTime, formatNumber, formatSize } from '@/shared/lib/format'
import { Button } from '@/shared/ui/button'
import { Checkbox } from '@/shared/ui/checkbox'
import { ConfirmDialog } from '@/shared/ui/confirm-dialog'
import { CopyableRow } from '@/shared/ui/copyable-row'
import { Dialog } from '@/shared/ui/dialog'
import { Field } from '@/shared/ui/field'
import { Input } from '@/shared/ui/input'
import { Notification } from '@/shared/ui/notification'
import { StatusBadge } from '@/shared/ui/status-badge'

import { shortDigest } from './digest'
import { storesErrorBody, unknownStoreOperationError } from './error-body'
import { StoreOperationProgress } from './StoreOperationProgress'
import { usePublishPreview, useStoreOperation, useStores } from './use-stores'

const ISSUE_NAMESPACES = ['stores', 'network', 'common']

type Phase = 'form' | 'confirm' | 'operation' | 'result'

function storeKindLabel(store: StoreSummary, t: TFunction<'stores'>): string {
  if (store.kind === 'file' && store.file) {
    return t('kinds.withFileType', {
      kind: t('kinds.file'),
      type: t(`kinds.fileType.${store.file.type}`),
    })
  }
  return t(`kinds.${store.kind}`)
}

function agentText(passport: StorePublishPreview['passport']): string {
  const kind = passport.agentKind || '—'
  return passport.agentRelease ? `${kind} ${passport.agentRelease}` : kind
}

function listText(values: readonly string[], none: string): string {
  return values.length > 0 ? values.join(', ') : none
}

export interface PublishToStoreDialogProps {
  open: boolean
  imageId: string
  /** Заголовок образа для подписи (необязательно) */
  imageTitle?: string
  onClose: () => void
}

export function PublishToStoreDialog({
  open,
  imageId,
  imageTitle,
  onClose,
}: PublishToStoreDialogProps) {
  const { t, i18n } = useTranslation(['stores', 'common'])
  const queryClient = useQueryClient()
  const status = useSystemStatus()
  const demo = status.data?.demo === true
  const stores = useStores(open)

  const [selectedStoreId, setSelectedStoreId] = useState<string | null>(null)
  const [phase, setPhase] = useState<Phase>('form')
  const [replaceTag, setReplaceTag] = useState<string | null>(null)
  const [confirmTag, setConfirmTag] = useState('')
  const [acceptedStoreId, setAcceptedStoreId] = useState<string | null>(null)
  const [submitError, setSubmitError] = useState<ErrorBody | null>(null)
  const [operation, setOperation] = useState<Operation | null>(null)
  const [operationTarget, setOperationTarget] = useState<{
    storeId: string
    version: string
  } | null>(null)
  const [result, setResult] = useState<PublicationView | null>(null)
  const [confirmSnapshot, setConfirmSnapshot] =
    useState<StorePublishPreview | null>(null)
  const [closeConfirmOpen, setCloseConfirmOpen] = useState(false)

  const effectiveStoreId = selectedStoreId ?? stores.data?.[0]?.id ?? null
  const selectedStore =
    stores.data?.find((store) => store.id === effectiveStoreId) ?? null
  const preview = usePublishPreview(
    effectiveStoreId,
    imageId,
    open && phase !== 'operation' && phase !== 'result',
  )
  const tracked = useStoreOperation(
    phase === 'operation' && operation !== null ? operation.id : null,
  )
  const current = operation ? (tracked.data ?? operation) : null

  const publish = useMutation({
    mutationFn: (input: { storeId: string; body: StorePublishBody }) =>
      api.publishToStore(input.storeId, input.body),
  })

  const succeededId =
    current?.status === 'succeeded' && phase === 'operation' ? current.id : null
  const targetStoreId = operationTarget?.storeId ?? null
  const targetVersion = operationTarget?.version ?? null

  useEffect(() => {
    if (succeededId === null || targetStoreId === null) return
    let cancelled = false
    void api
      .publications(imageId, targetStoreId)
      .then((list) => {
        if (cancelled) return
        const match =
          list.find(
            (item) =>
              item.store === targetStoreId &&
              item.image === imageId &&
              item.version === targetVersion,
          ) ??
          list.find((item) => item.image === imageId) ??
          null
        setResult(match)
        setPhase('result')
      })
      .catch(() => {
        if (cancelled) return
        setResult(null)
        setPhase('result')
      })
    return () => {
      cancelled = true
    }
  }, [succeededId, targetStoreId, targetVersion, imageId])

  const lang = i18n.language
  const previewReady = preview.isSuccess && !preview.isFetching
  const confirmDataChanged =
    phase === 'confirm' &&
    confirmSnapshot !== null &&
    preview.data !== undefined &&
    JSON.stringify(preview.data) !== JSON.stringify(confirmSnapshot)

  const canFormPublish = useMemo(() => {
    if (demo || publish.isPending || !previewReady || !preview.data) {
      return false
    }
    const anonymousOk =
      !preview.data.anonymous ||
      (effectiveStoreId !== null && acceptedStoreId === effectiveStoreId)
    const replaceOk = replaceTag === null || confirmTag.trim() === replaceTag
    return anonymousOk && replaceOk
  }, [
    demo,
    publish.isPending,
    previewReady,
    preview.data,
    effectiveStoreId,
    acceptedStoreId,
    replaceTag,
    confirmTag,
  ])

  const selectStore = (storeId: string) => {
    setSelectedStoreId(storeId)
    setReplaceTag(null)
    setConfirmTag('')
    setSubmitError(null)
    setConfirmSnapshot(null)
    setPhase('form')
  }

  const startPublish = (options: {
    replace?: boolean
    confirmedTag?: string
    version?: string
  }) => {
    if (effectiveStoreId === null || publish.isPending) return
    const version = options.version ?? preview.data?.version
    if (!version) return
    setSubmitError(null)
    const body: StorePublishBody = {
      image: imageId,
      version,
      ...(options.replace
        ? { replace: true, confirmedTag: options.confirmedTag ?? '' }
        : {}),
    }
    const storeId = effectiveStoreId
    publish.mutate(
      { storeId, body },
      {
        onSuccess: (submitted) => {
          applyOperation(queryClient, submitted)
          setOperationTarget({ storeId, version })
          setOperation(submitted)
          setPhase('operation')
        },
        onError: (cause) => {
          const bodyError = storesErrorBody(cause)
          if (bodyError.code === 'store.tag_exists') {
            const versionParam = bodyError.params?.version
            setReplaceTag(
              typeof versionParam === 'string' && versionParam !== ''
                ? versionParam
                : version,
            )
            setConfirmTag('')
            setSubmitError(null)
            setPhase('form')
            return
          }
          setSubmitError(bodyError)
          setPhase('form')
        },
      },
    )
  }

  const handleClose = () => {
    if (publish.isPending) return
    if (
      phase === 'operation' &&
      current !== null &&
      isActiveOperationStatus(current.status)
    ) {
      setCloseConfirmOpen(true)
      return
    }
    onClose()
  }

  const confirmCloseDuringRun = () => {
    setCloseConfirmOpen(false)
    onClose()
  }

  const previewBody = () => {
    if (stores.isPending) {
      return <LoadingState label={t('publishDialog.loadingStores')} />
    }
    if (stores.isError) {
      if (stores.error instanceof ApiError) {
        return (
          <div className="flex flex-col items-start gap-2">
            <ApiErrorCard
              title={t('publishDialog.storesFailed')}
              error={stores.error.body}
              namespaces={ISSUE_NAMESPACES}
            />
            <Button
              variant="secondary"
              size="sm"
              onClick={() => void stores.refetch()}
            >
              {t('common:actions.retry')}
            </Button>
          </div>
        )
      }
      return (
        <p role="alert" className="m-0 text-md text-danger">
          {t('publishDialog.storesFailed')}
        </p>
      )
    }
    const list = stores.data ?? []
    if (list.length === 0) {
      return (
        <EmptyState
          title={t('publishDialog.noStoresTitle')}
          hint={t('publishDialog.noStoresHint')}
          action={
            <Button variant="secondary" size="sm" asChild>
              <Link to="/distribution/stores">
                {t('publishDialog.goToStores')}
              </Link>
            </Button>
          }
        />
      )
    }
    return (
      <div className="flex flex-col gap-4">
        <p className="sbx-muted m-0 text-md">{t('publishDialog.subtitle')}</p>
        {submitError ? (
          <ApiErrorCard
            title={t('publishDialog.submittedFailed')}
            error={submitError}
            namespaces={ISSUE_NAMESPACES}
          />
        ) : null}
        <fieldset
          disabled={replaceTag !== null}
          className="m-0 flex min-w-0 flex-col gap-2 border-0 p-0"
        >
          <legend className="mb-1 p-0 font-medium">
            {t('publishDialog.storesLabel')}
          </legend>
          <ul className="m-0 flex list-none flex-col gap-2 p-0">
            {list.map((store) => {
              const title = store.title || store.id
              return (
                <li key={store.id}>
                  <label
                    className="flex cursor-pointer flex-col gap-0.5 rounded-xs border border-border p-2"
                    data-store-id={store.id}
                  >
                    <span className="flex flex-wrap items-center gap-2">
                      <input
                        type="radio"
                        name="publish-store"
                        value={store.id}
                        disabled={replaceTag !== null}
                        checked={effectiveStoreId === store.id}
                        onChange={() => selectStore(store.id)}
                        className="size-4 flex-none accent-accent-solid disabled:opacity-50"
                      />
                      <span className="font-medium">{title}</span>
                      <span className="sbx-mono sbx-muted text-base">
                        {store.id}
                      </span>
                      {store.auth.method === 'anonymous' ? (
                        <StatusBadge tone="neutral" variant="pill">
                          {t('publishDialog.anonymousBadge')}
                        </StatusBadge>
                      ) : null}
                    </span>
                    <span className="sbx-muted pl-6 text-sm">
                      {storeKindLabel(store, t)} · {store.endpoint}
                    </span>
                  </label>
                </li>
              )
            })}
          </ul>
        </fieldset>

        {demo ? (
          <p role="status" className="sbx-muted m-0 text-md">
            {t('publishDialog.demoHint')}
          </p>
        ) : null}

        {preview.isPending ? (
          <LoadingState label={t('publishDialog.previewLoading')} />
        ) : preview.isError ? (
          <div className="flex flex-col items-start gap-2">
            <ApiErrorCard
              title={t('publishDialog.previewFailed')}
              error={storesErrorBody(preview.error)}
              namespaces={ISSUE_NAMESPACES}
            />
            <Button
              variant="secondary"
              size="sm"
              onClick={() => void preview.refetch()}
            >
              {t('common:actions.retry')}
            </Button>
          </div>
        ) : preview.data ? (
          <PassportPreview
            preview={preview.data}
            imageTitle={imageTitle}
            t={t}
            lang={lang}
          />
        ) : null}

        {preview.data?.anonymous && effectiveStoreId !== null ? (
          <section
            role="alert"
            className="flex flex-col gap-2 rounded-xs border border-warning bg-surface p-3"
          >
            <h3 className="m-0 text-md font-medium">
              {t('publishDialog.anonymousWarningTitle')}
            </h3>
            <p className="sbx-muted m-0 text-md">
              {t('publishDialog.anonymousWarningText')}
            </p>
            <Checkbox
              label={t('publishDialog.anonymousAccept')}
              inputProps={{
                checked: acceptedStoreId === effectiveStoreId,
                onChange: (event) =>
                  setAcceptedStoreId(
                    event.target.checked ? effectiveStoreId : null,
                  ),
              }}
            />
          </section>
        ) : null}

        {replaceTag !== null ? (
          <section
            aria-label={t('publishDialog.replaceTitle')}
            className="flex flex-col gap-2 rounded-xs border border-warning bg-surface p-3"
          >
            <h3 className="m-0 text-md font-medium">
              {t('publishDialog.replaceTitle')}
            </h3>
            <p className="sbx-muted m-0 text-md">
              {t('publishDialog.replaceDescription', {
                image: imageId,
                version: replaceTag,
              })}
            </p>
            <p className="m-0 text-md font-medium">
              {t('publishDialog.replaceConsequence', {
                image: imageId,
                version: replaceTag,
              })}
            </p>
            <Field
              label={t('publishDialog.replaceLabel')}
              hint={t('publishDialog.replaceHint', { version: replaceTag })}
            >
              <Input
                mono
                autoComplete="off"
                spellCheck={false}
                value={confirmTag}
                onChange={(event) => {
                  setConfirmTag(event.target.value)
                  setSubmitError(null)
                }}
              />
            </Field>
          </section>
        ) : null}
      </div>
    )
  }

  const operationBody = () => {
    if (!operation || !current) return null
    const version = operationTarget?.version ?? preview.data?.version ?? ''
    const operationError =
      current.status === 'failed'
        ? (current.error ??
          unknownStoreOperationError(
            `store publish operation ${current.id} finished with status ${current.status}`,
          ))
        : null
    return (
      <div className="flex flex-col gap-3">
        <p className="m-0 text-md font-medium">
          {t('publishDialog.publishing', { image: imageId, version })}
        </p>
        <div className="flex flex-wrap items-center gap-2 text-md">
          <StatusChip status={current.status} />
          <Link
            to="/operations/$id"
            params={{ id: current.id }}
            className="text-sm underline underline-offset-2 hover:text-fg-muted"
          >
            {t('publishDialog.openLog')}
          </Link>
        </div>
        {isActiveOperationStatus(current.status) ? (
          <StoreOperationProgress
            operation={current}
            stepsLabel={t('publishDialog.operationSteps')}
          />
        ) : null}
        {operationError ? (
          <ApiErrorCard
            title={t('publishDialog.operationFailed')}
            error={operationError}
            namespaces={ISSUE_NAMESPACES}
          />
        ) : null}
        {current.status === 'interrupted' ? (
          <p role="alert" className="m-0 text-md text-danger">
            {t('publishDialog.interrupted')}
          </p>
        ) : null}
      </div>
    )
  }

  const resultBody = () => {
    const storeTitle =
      result?.storeTitle ?? selectedStore?.title ?? effectiveStoreId ?? '—'
    return (
      <div className="flex flex-col gap-3" data-testid="publish-result">
        <Notification
          tone="success"
          title={t('publishDialog.resultTitle')}
          description={t('publishDialog.resultDescription', {
            image: imageId,
            version: operationTarget?.version ?? '',
            store: storeTitle,
          })}
        />
        <dl className="m-0 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-sm">
          <dt className="sbx-muted">{t('publishDialog.resultStore')}</dt>
          <dd className="m-0">{storeTitle}</dd>
          {result ? (
            <>
              <dt className="sbx-muted">{t('publishDialog.resultVersion')}</dt>
              <dd className="sbx-mono m-0">{result.version}</dd>
              <dt className="sbx-muted">
                {t('publishDialog.resultReference')}
              </dt>
              <dd className="m-0 min-w-0">
                <CopyableRow value={result.reference} />
              </dd>
              {result.digest !== null ? (
                <>
                  <dt className="sbx-muted">
                    {t('publishDialog.resultDigest')}
                  </dt>
                  <dd className="m-0 min-w-0">
                    <CopyableRow
                      value={result.digest}
                      displayValue={shortDigest(result.digest)}
                    />
                  </dd>
                </>
              ) : null}
              {result.size !== null ? (
                <>
                  <dt className="sbx-muted">{t('publishDialog.resultSize')}</dt>
                  <dd className="m-0">{formatSize(result.size, { lang })}</dd>
                </>
              ) : null}
              <dt className="sbx-muted">{t('publishDialog.resultDate')}</dt>
              <dd className="m-0">
                {formatDateTime(new Date(result.publishedAt), { lang })}
              </dd>
            </>
          ) : null}
        </dl>
      </div>
    )
  }

  const footer = () => {
    if (phase === 'result') {
      return (
        <Button variant="secondary" onClick={handleClose}>
          {t('publishDialog.close')}
        </Button>
      )
    }
    if (phase === 'operation') {
      const active = current !== null && isActiveOperationStatus(current.status)
      if (active) {
        return (
          <Button variant="secondary" onClick={handleClose}>
            {t('publishDialog.close')}
          </Button>
        )
      }
      return (
        <>
          {current?.status === 'failed' ? (
            <Button
              variant="secondary"
              onClick={() => {
                setSubmitError(
                  current.error ??
                    unknownStoreOperationError(
                      `store publish operation ${current.id} finished with status ${current.status}`,
                    ),
                )
                setOperation(null)
                setOperationTarget(null)
                setPhase('form')
              }}
            >
              {t('publishDialog.retry')}
            </Button>
          ) : null}
          <Button variant="secondary" onClick={handleClose}>
            {t('publishDialog.close')}
          </Button>
        </>
      )
    }
    if (phase === 'confirm') {
      return (
        <>
          <Button
            variant="secondary"
            onClick={() => {
              setConfirmSnapshot(null)
              setPhase('form')
            }}
          >
            {t('publishDialog.back')}
          </Button>
          <Button
            variant="primary"
            loading={publish.isPending}
            disabled={confirmActionDisabled}
            onClick={() => {
              if (confirmSnapshot === null || confirmDataChanged) return
              startPublish({ version: confirmSnapshot.version })
            }}
          >
            {t('publishDialog.confirmAction')}
          </Button>
        </>
      )
    }
    if (replaceTag !== null) {
      return (
        <>
          <Button
            variant="secondary"
            disabled={publish.isPending}
            onClick={() => {
              setReplaceTag(null)
              setConfirmTag('')
              setSubmitError(null)
            }}
          >
            {t('publishDialog.back')}
          </Button>
          <Button
            variant="destructive"
            loading={publish.isPending}
            disabled={!canFormPublish}
            onClick={() =>
              startPublish({ replace: true, confirmedTag: confirmTag.trim() })
            }
          >
            {t('publishDialog.replaceConfirm')}
          </Button>
        </>
      )
    }
    return (
      <>
        <Button variant="secondary" onClick={handleClose}>
          {t('common:actions.cancel')}
        </Button>
        <Button
          variant="primary"
          disabled={!canFormPublish || effectiveStoreId === null}
          onClick={() => {
            if (!preview.data) return
            setConfirmSnapshot(preview.data)
            setPhase('confirm')
          }}
        >
          {t('publishDialog.publish')}
        </Button>
      </>
    )
  }

  const confirmActionDisabled =
    demo ||
    publish.isPending ||
    !preview.data ||
    !previewReady ||
    confirmSnapshot === null ||
    confirmDataChanged

  // Основное действие текущей фазы: Ctrl+Enter вызывает его, только пока
  // соответствующая кнопка доступна
  const primaryAction = (): (() => void) | undefined => {
    if (phase === 'confirm') {
      if (confirmActionDisabled || confirmSnapshot === null) return undefined
      const snapshot = confirmSnapshot
      return () => startPublish({ version: snapshot.version })
    }
    if (phase === 'form') {
      if (replaceTag !== null) {
        if (!canFormPublish) return undefined
        return () =>
          startPublish({ replace: true, confirmedTag: confirmTag.trim() })
      }
      const data = preview.data
      if (!canFormPublish || effectiveStoreId === null || data === undefined) {
        return undefined
      }
      return () => {
        setConfirmSnapshot(data)
        setPhase('confirm')
      }
    }
    return undefined
  }

  let body: ReactNode = previewBody()
  if (phase === 'confirm') {
    const version = confirmSnapshot?.version ?? ''
    body = (
      <div className="flex flex-col gap-3">
        <h3 className="m-0 text-md font-medium">
          {t('publishDialog.confirmTitle', { image: imageId, version })}
        </h3>
        <p className="m-0 text-md">
          {t('publishDialog.confirmDescription', {
            image: imageId,
            version,
            store: selectedStore?.title ?? effectiveStoreId ?? '',
          })}
        </p>
        <p className="sbx-muted m-0 text-md">
          {t('publishDialog.confirmKeeps')}
        </p>
        {confirmSnapshot?.anonymous ? (
          <p className="m-0 text-md text-warning">
            {t('publishDialog.confirmAnonymous')}
          </p>
        ) : null}
        {confirmDataChanged ? (
          <p role="alert" className="m-0 text-md text-danger">
            {t('publishDialog.dataChanged')}
          </p>
        ) : null}
      </div>
    )
  } else if (phase === 'operation') {
    body = operationBody()
  } else if (phase === 'result') {
    body = resultBody()
  }

  return (
    <>
      <Dialog
        open={open}
        onClose={handleClose}
        title={t('publishDialog.title')}
        size="md"
        onPrimary={primaryAction()}
        footer={footer()}
      >
        {body}
      </Dialog>
      <ConfirmDialog
        open={closeConfirmOpen}
        onClose={() => setCloseConfirmOpen(false)}
        onConfirm={confirmCloseDuringRun}
        title={t('publishDialog.closeDuringRunTitle')}
        description={t('publishDialog.closeDuringRunDescription')}
        confirmLabel={t('publishDialog.close')}
      />
    </>
  )
}

function PassportPreview({
  preview,
  imageTitle,
  t,
  lang,
}: {
  preview: StorePublishPreview
  imageTitle?: string
  t: TFunction<'stores'>
  lang: string
}) {
  const passport = preview.passport
  const none = t('publishDialog.none')
  const createdAt = passport.createdAt
    ? formatDateTime(new Date(passport.createdAt), { lang })
    : '—'
  const hosts = passport.networkAllow
  const hostsValue =
    hosts.length === 0
      ? none
      : t('publishDialog.hostsValue', {
          count: formatNumber(hosts.length, { lang }),
          list: hosts.join(', '),
        })
  return (
    <section
      aria-label={t('publishDialog.passportTitle')}
      className="flex flex-col gap-2 rounded-xs border border-border p-3"
    >
      <h3 className="m-0 text-md font-medium">
        {t('publishDialog.passportTitle')}
      </h3>
      <p className="sbx-muted m-0 text-sm">{t('publishDialog.passportHint')}</p>
      <dl className="m-0 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-sm">
        <dt className="sbx-muted">{t('publishDialog.fields.image')}</dt>
        <dd className="m-0">
          <span className="font-medium">{imageTitle || preview.title}</span>{' '}
          <span className="sbx-mono sbx-muted">{preview.image}</span>
        </dd>
        <dt className="sbx-muted">{t('publishDialog.fields.version')}</dt>
        <dd className="sbx-mono m-0">{preview.version}</dd>
        <dt className="sbx-muted">{t('publishDialog.fields.title')}</dt>
        <dd className="m-0">{preview.title}</dd>
        <dt className="sbx-muted">{t('publishDialog.fields.agent')}</dt>
        <dd className="m-0">{agentText(passport)}</dd>
        <dt className="sbx-muted">{t('publishDialog.fields.serverPort')}</dt>
        <dd className="sbx-mono m-0">
          {passport.serverPort !== null ? String(passport.serverPort) : '—'}
        </dd>
        <dt className="sbx-muted">{t('publishDialog.fields.networkAllow')}</dt>
        <dd className="sbx-mono m-0 break-words">{hostsValue}</dd>
        <dt className="sbx-muted">{t('publishDialog.fields.env')}</dt>
        <dd className="sbx-mono m-0 break-words">
          {listText(passport.env, none)}
        </dd>
        <dt className="sbx-muted">{t('publishDialog.fields.provider')}</dt>
        <dd className="m-0">{passport.provider ?? '—'}</dd>
        <dt className="sbx-muted">{t('publishDialog.fields.certificates')}</dt>
        <dd className="sbx-mono m-0 break-words">
          {listText(passport.certificates, none)}
        </dd>
        <dt className="sbx-muted">{t('publishDialog.fields.sbxVersion')}</dt>
        <dd className="sbx-mono m-0">{passport.sbxVersion ?? '—'}</dd>
        <dt className="sbx-muted">{t('publishDialog.fields.schema')}</dt>
        <dd className="sbx-mono m-0">{String(passport.schema)}</dd>
        <dt className="sbx-muted">{t('publishDialog.fields.librarySchema')}</dt>
        <dd className="sbx-mono m-0">
          {passport.librarySchema !== null
            ? String(passport.librarySchema)
            : '—'}
        </dd>
        <dt className="sbx-muted">{t('publishDialog.fields.createdAt')}</dt>
        <dd className="m-0">{createdAt}</dd>
        <dt className="sbx-muted">{t('publishDialog.fields.size')}</dt>
        <dd className="m-0">
          {passport.size !== null ? formatSize(passport.size, { lang }) : '—'}
        </dd>
        {passport.sha256 !== null ? (
          <>
            <dt className="sbx-muted">{t('publishDialog.fields.sha256')}</dt>
            <dd className="m-0 min-w-0">
              <CopyableRow
                value={passport.sha256}
                displayValue={shortDigest(passport.sha256)}
              />
            </dd>
          </>
        ) : null}
      </dl>
    </section>
  )
}
