// Диалог экспорта образа в тар (T-2.3.7, T-3.5.3, FR-DST-01/06): выбор
// образа текущей библиотеки; образ без шаблона выключен с подсказкой
// «Сначала соберите образ». Экспорт — операция image.export; рядом —
// упаковка кита текущего рендера в zip (результат — путь и сумма, для
// неотрендеренного образа — карточка с переходом к сборке). Там же —
// публикация кита v3 в подключённое OCI-хранилище операцией `dist.push`:
// выбор хранилища, подтверждение, перезапись существующего тега, прогресс
// с отменой и итог (ссылка, digest, размер).

import { useState } from 'react'
import { Link } from '@tanstack/react-router'
import { useTranslation } from 'react-i18next'
import { useQuery } from '@tanstack/react-query'

import { api, isTerminalOperationStatus } from '@/shared/api'
import type {
  ErrorBody,
  KitPublishBody,
  KitZipView,
  Operation,
  TemplateView,
} from '@/shared/api/contracts'
import { useSystemStatus } from '@/shared/api/queries'
import { LoadingState, ErrorState } from '@/features/shell/states'
import { ApiErrorCard } from '@/features/network/ApiErrorCard'
import { useCancelOperation } from '@/features/operations/use-operations'
import { CancelErrorNotice } from '@/features/operations/CancelErrorNotice'
import { StatusChip, StepChip } from '@/features/operations/status'
import { messageText } from '@/features/shell/message-text'
import { useStores } from '@/features/stores/use-stores'
import { formatSize } from '@/shared/lib/format'
import { Button } from '@/shared/ui/button'
import { ConfirmDialog } from '@/shared/ui/confirm-dialog'
import { CopyableRow } from '@/shared/ui/copyable-row'
import { Dialog } from '@/shared/ui/dialog'
import { Field } from '@/shared/ui/field'
import { Input } from '@/shared/ui/input'
import { Notification } from '@/shared/ui/notification'
import { cn } from '@/shared/lib/cn'

import { distributionErrorBody, unknownOperationError } from './error-body'
import { OperationProgressView } from './OperationProgressView'
import {
  useDistributionOperation,
  useExportImage,
  usePublishKit,
  useTemplates,
  useZipKit,
} from './use-distribution'

export interface ExportDialogProps {
  open: boolean
  onClose: () => void
  /** Операция подана: показать строку «Экспортирую …» со статусом */
  onStarted: (operation: Operation, imageId: string) => void
  /** Образ, с которого открыт диалог: выбран заранее (карточка образа) */
  initialImageId?: string | null
}

interface KitPublishResult {
  reference: string
  digest: string
  size: number | null
}

/** Итог публикации кита из detail шагов `verify`/`push` операции `dist.push` */
function kitPublishResult(operation: Operation): KitPublishResult | null {
  if (operation.status !== 'succeeded') return null
  for (const stepId of ['verify', 'push']) {
    const step = (operation.steps ?? []).find((item) => item.id === stepId)
    const detail = step?.detail as Record<string, unknown> | undefined
    if (
      detail &&
      typeof detail.reference === 'string' &&
      typeof detail.digest === 'string'
    ) {
      return {
        reference: detail.reference,
        digest: detail.digest,
        size: typeof detail.size === 'number' ? detail.size : null,
      }
    }
  }
  return null
}

function templateFor(
  templates: readonly TemplateView[] | undefined,
  imageId: string,
): TemplateView | null {
  return templates?.find((item) => item.images.includes(imageId)) ?? null
}

export function ExportDialog({
  open,
  onClose,
  onStarted,
  initialImageId = null,
}: ExportDialogProps) {
  const { t, i18n } = useTranslation(['distribution', 'common'])
  const status = useSystemStatus()
  const demo = status.data?.demo === true
  const images = useQuery({
    queryKey: ['distribution', 'export-images'],
    queryFn: () => api.listImages(),
    enabled: open,
  })
  const templates = useTemplates(open)
  const storesQuery = useStores(open)
  const exportImage = useExportImage()
  const zipKit = useZipKit()
  const publishKit = usePublishKit()
  const cancelOperation = useCancelOperation()
  const [selected, setSelected] = useState<string | null>(initialImageId)
  const [error, setError] = useState<ErrorBody | null>(null)
  const [zipResult, setZipResult] = useState<KitZipView | null>(null)
  const [zipError, setZipError] = useState<ErrorBody | null>(null)
  const [zipImageId, setZipImageId] = useState<string | null>(null)
  const [storeId, setStoreId] = useState<string | null>(null)
  const [publishError, setPublishError] = useState<ErrorBody | null>(null)
  const [confirmOpen, setConfirmOpen] = useState(false)
  const [replaceVersion, setReplaceVersion] = useState<string | null>(null)
  const [confirmVersion, setConfirmVersion] = useState('')
  const [publishOperation, setPublishOperation] = useState<Operation | null>(
    null,
  )

  const trackedPublish = useDistributionOperation(publishOperation?.id ?? null)
  const currentPublish = publishOperation
    ? (trackedPublish.data ?? publishOperation)
    : null
  const publishResult = currentPublish ? kitPublishResult(currentPublish) : null
  const publishActive =
    currentPublish !== null && !isTerminalOperationStatus(currentPublish.status)
  const publishSteps = currentPublish?.steps ?? []

  const ociStores = (storesQuery.data ?? []).filter(
    (store) => store.kind === 'oci',
  )
  const selectedStore = ociStores.find((store) => store.id === storeId) ?? null

  const resetPublishRun = () => {
    setPublishError(null)
    setReplaceVersion(null)
    setConfirmVersion('')
    setPublishOperation(null)
    setConfirmOpen(false)
  }

  const reset = () => {
    setSelected(null)
    setError(null)
    setZipResult(null)
    setZipError(null)
    setZipImageId(null)
    setStoreId(null)
    resetPublishRun()
  }

  const handleClose = () => {
    // Пока запрос подачи публикации в полёте, диалог не закрывается: иначе
    // его результат или ошибка потеряются.
    if (publishKit.isPending) return
    reset()
    onClose()
  }

  const submit = () => {
    if (selected === null || exportImage.isPending) return
    setError(null)
    setZipResult(null)
    setZipError(null)
    const imageId = selected
    exportImage.mutate(imageId, {
      onSuccess: (operation) => {
        onStarted(operation, imageId)
        setSelected(null)
        onClose()
      },
      onError: (cause) => {
        setError(distributionErrorBody(cause))
      },
    })
  }

  const submitZip = () => {
    if (selected === null || zipKit.isPending) return
    setZipResult(null)
    setZipError(null)
    setZipImageId(null)
    const imageId = selected
    zipKit.mutate(imageId, {
      onSuccess: (view) => {
        setZipResult(view)
      },
      onError: (cause) => {
        setZipError(distributionErrorBody(cause))
        setZipImageId(imageId)
      },
    })
  }

  const submitPublishKit = (replace: boolean, confirmedTag?: string) => {
    if (selected === null || storeId === null || publishKit.isPending) return
    setConfirmOpen(false)
    setPublishError(null)
    const body: KitPublishBody = {
      store: storeId,
      replace,
      ...(replace
        ? { confirmedTag: confirmedTag ?? confirmVersion.trim() }
        : {}),
    }
    publishKit.mutate(
      { imageId: selected, body },
      {
        onSuccess: (operation) => {
          setReplaceVersion(null)
          setConfirmVersion('')
          setPublishOperation(operation)
        },
        onError: (cause) => {
          const errorBody = distributionErrorBody(cause)
          if (errorBody.code === 'store.tag_exists') {
            const versionParam = errorBody.params?.version
            setReplaceVersion(
              typeof versionParam === 'string' ? versionParam : '',
            )
            setConfirmVersion('')
            setPublishError(null)
            return
          }
          setPublishError(errorBody)
        },
      },
    )
  }

  const busy =
    exportImage.isPending ||
    zipKit.isPending ||
    publishKit.isPending ||
    publishActive
  const blockedHint = publishActive
    ? t('tars.exportBlockedByPublish')
    : undefined

  const loading = images.isPending || templates.isPending
  const loadError = images.isError
    ? images.error
    : templates.isError
      ? templates.error
      : null
  const list = images.data ?? []

  const canPublish =
    selected !== null &&
    selectedStore !== null &&
    !publishKit.isPending &&
    !publishActive

  return (
    <>
      <Dialog
        open={open}
        onClose={handleClose}
        title={t('tars.exportDialogTitle')}
        size="md"
        onPrimary={() => {
          if (selected !== null && !busy) submit()
        }}
        footer={
          <>
            <Button variant="secondary" onClick={handleClose}>
              {t('common:actions.cancel')}
            </Button>
            <Button
              variant="secondary"
              disabled={selected === null || busy}
              loading={zipKit.isPending}
              title={blockedHint}
              aria-description={blockedHint}
              onClick={submitZip}
            >
              {t('tars.zipKit')}
            </Button>
            <Button
              variant="primary"
              disabled={selected === null || busy}
              loading={exportImage.isPending}
              title={blockedHint}
              aria-description={blockedHint}
              onClick={submit}
            >
              {t('tars.exportConfirm')}
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-3">
          <p className="sbx-muted m-0 text-md">{t('tars.exportDialogHint')}</p>
          {error ? (
            <ApiErrorCard
              title={t('tars.exportFailed')}
              error={error}
              namespaces={['distribution']}
            />
          ) : null}
          {zipError ? (
            <div className="flex flex-col items-start gap-2">
              <ApiErrorCard
                title={t('tars.zipFailed')}
                error={zipError}
                namespaces={['distribution']}
              />
              {zipError.code === 'render.not_rendered' &&
              zipImageId !== null ? (
                <Button variant="secondary" size="sm" asChild>
                  <Link
                    to="/images/$imageId/build"
                    params={{ imageId: zipImageId }}
                  >
                    {t('tars.zipGoToBuild')}
                  </Link>
                </Button>
              ) : null}
            </div>
          ) : null}
          {zipResult ? (
            <Notification
              tone="success"
              title={t('tars.zipDoneTitle', { name: zipResult.name })}
              description={
                <span className="flex flex-col gap-0.5">
                  <span>{t('tars.zipDonePath', { path: zipResult.path })}</span>
                  <span className="sbx-mono break-all">
                    {t('tars.zipDoneChecksum', { sha256: zipResult.sha256 })}
                  </span>
                </span>
              }
            />
          ) : null}
          {loading ? (
            <LoadingState label={t('tars.exportLoading')} />
          ) : loadError ? (
            <ErrorState
              error={loadError}
              retry={() => {
                void images.refetch()
                void templates.refetch()
              }}
            />
          ) : list.length === 0 ? (
            <p className="sbx-muted m-0 text-md">{t('tars.exportEmpty')}</p>
          ) : (
            <ul className="m-0 flex list-none flex-col gap-2 p-0">
              {list.map((image) => {
                const template = templateFor(templates.data, image.id)
                const enabled = template !== null
                return (
                  <li key={image.id}>
                    <label
                      className={cn(
                        'flex flex-col gap-0.5 rounded-xs border border-border p-2',
                        enabled ? 'cursor-pointer' : 'cursor-default',
                      )}
                      data-image-id={image.id}
                    >
                      <span className="flex flex-wrap items-center gap-2">
                        <input
                          type="radio"
                          name="export-image"
                          value={image.id}
                          disabled={!enabled}
                          checked={selected === image.id}
                          onChange={() => {
                            setSelected(image.id)
                            setError(null)
                            setZipResult(null)
                            setZipError(null)
                            setZipImageId(null)
                            resetPublishRun()
                          }}
                          className="size-4 flex-none accent-accent-solid disabled:opacity-50"
                        />
                        <span className="font-medium">{image.title}</span>
                        <span className="sbx-mono sbx-muted text-base">
                          {image.id}
                        </span>
                      </span>
                      <span className="sbx-muted pl-6 text-sm">
                        {template !== null
                          ? t('tars.exportHasTemplate', {
                              reference: template.reference,
                            })
                          : t('tars.exportNoTemplate')}
                      </span>
                    </label>
                  </li>
                )
              })}
            </ul>
          )}

          {demo ? (
            <p role="status" className="sbx-muted m-0 text-md">
              {t('tars.kitPublishDemo')}
            </p>
          ) : (
            <section
              aria-label={t('tars.kitPublishTitle')}
              data-testid="kit-publish"
              className="flex flex-col gap-3 rounded-xs border border-border p-3"
            >
              <div className="flex flex-col gap-1">
                <h3 className="m-0 text-md font-medium">
                  {t('tars.kitPublishTitle')}
                </h3>
                <p className="sbx-muted m-0 text-md">
                  {t('tars.kitPublishHint')}
                </p>
                <p className="sbx-mono m-0 text-sm">
                  {t('tars.kitPublishFormat')}
                </p>
              </div>

              {storesQuery.isPending ? (
                <p className="sbx-muted m-0 text-md">
                  {t('tars.kitPublishStoresLoading')}
                </p>
              ) : storesQuery.isError ? (
                <ErrorState
                  error={storesQuery.error}
                  retry={() => void storesQuery.refetch()}
                />
              ) : ociStores.length === 0 ? (
                <p className="sbx-muted m-0 text-md">
                  {t('tars.kitPublishNoStores')}{' '}
                  <Link
                    to="/distribution/stores"
                    className="underline underline-offset-2 hover:text-fg-muted"
                  >
                    {t('tars.kitPublishToStores')}
                  </Link>
                </p>
              ) : (
                <fieldset className="m-0 flex min-w-0 flex-col gap-2 border-0 p-0">
                  <legend className="p-0 text-sm font-medium">
                    {t('tars.kitPublishStoreLabel')}
                  </legend>
                  <ul className="m-0 flex list-none flex-col gap-2 p-0">
                    {ociStores.map((store) => (
                      <li key={store.id}>
                        <label
                          className="flex cursor-pointer flex-col gap-0.5 rounded-xs border border-border p-2"
                          data-store-id={store.id}
                        >
                          <span className="flex flex-wrap items-center gap-2">
                            <input
                              type="radio"
                              name="kit-publish-store"
                              value={store.id}
                              checked={storeId === store.id}
                              onChange={() => {
                                setStoreId(store.id)
                                resetPublishRun()
                              }}
                              className="size-4 flex-none accent-accent-solid"
                            />
                            <span className="font-medium">
                              {store.title || store.id}
                            </span>
                            <span className="sbx-mono sbx-muted text-base">
                              {store.id}
                            </span>
                          </span>
                          <span className="sbx-muted pl-6 text-sm">
                            {store.endpoint} · {store.namespace}
                          </span>
                        </label>
                      </li>
                    ))}
                  </ul>
                </fieldset>
              )}

              {selected === null ? (
                <p className="sbx-muted m-0 text-sm">
                  {t('tars.kitPublishNeedsImage')}
                </p>
              ) : selectedStore === null && ociStores.length > 0 ? (
                <p className="sbx-muted m-0 text-sm">
                  {t('tars.kitPublishNeedStore')}
                </p>
              ) : null}

              {publishError ? (
                <ApiErrorCard
                  title={t('tars.kitPublishFailed')}
                  error={publishError}
                  namespaces={['distribution']}
                />
              ) : null}

              {replaceVersion !== null ? (
                <section
                  aria-label={t('tars.kitPublishReplaceTitle')}
                  className="flex flex-col gap-2 rounded-xs border border-warning bg-surface p-3"
                >
                  <h4 className="m-0 text-md font-medium">
                    {t('tars.kitPublishReplaceTitle')}
                  </h4>
                  <p className="sbx-muted m-0 text-md">
                    {t('tars.kitPublishReplaceDescription', {
                      version: replaceVersion,
                    })}
                  </p>
                  <p className="m-0 text-md font-medium">
                    {t('tars.kitPublishReplaceConsequence', {
                      version: replaceVersion,
                    })}
                  </p>
                  <Field
                    label={t('tars.kitPublishReplaceLabel')}
                    hint={t('tars.kitPublishReplaceHint', {
                      version: replaceVersion,
                    })}
                  >
                    <Input
                      mono
                      autoComplete="off"
                      spellCheck={false}
                      value={confirmVersion}
                      onChange={(event) => {
                        setConfirmVersion(event.target.value)
                        setPublishError(null)
                      }}
                    />
                  </Field>
                  <div className="flex flex-wrap items-center gap-2">
                    <Button
                      variant="destructive"
                      disabled={
                        replaceVersion === '' ||
                        confirmVersion.trim() !== replaceVersion ||
                        publishKit.isPending ||
                        publishActive
                      }
                      loading={publishKit.isPending}
                      onClick={() =>
                        submitPublishKit(true, confirmVersion.trim())
                      }
                    >
                      {t('tars.kitPublishReplaceConfirm')}
                    </Button>
                  </div>
                </section>
              ) : null}

              {currentPublish ? (
                <section
                  aria-label={t('tars.kitPublishSteps')}
                  data-testid="kit-publish-progress"
                  className="flex flex-col gap-2 rounded-xs border border-border p-3"
                >
                  <div className="flex flex-wrap items-center gap-2 text-md">
                    <span className="font-medium">
                      {messageText(i18n, currentPublish.title)}
                    </span>
                    <StatusChip status={currentPublish.status} />
                    <Link
                      to="/operations/$id"
                      params={{ id: currentPublish.id }}
                      className="text-sm underline underline-offset-2 hover:text-fg-muted"
                    >
                      {t('tars.kitPublishOpenOperation')}
                    </Link>
                  </div>
                  {publishSteps.length > 0 ? (
                    <ol
                      aria-label={t('tars.kitPublishSteps')}
                      className="m-0 flex list-none flex-col gap-1 p-0"
                    >
                      {publishSteps.map((step) => (
                        <li
                          key={step.id}
                          className="flex flex-wrap items-center gap-2 text-sm"
                        >
                          <StepChip status={step.status} />
                          <span>{messageText(i18n, step.title)}</span>
                        </li>
                      ))}
                    </ol>
                  ) : null}
                  {currentPublish.progress ? (
                    <OperationProgressView progress={currentPublish.progress} />
                  ) : null}
                  {publishActive && currentPublish.cancellable ? (
                    <div className="flex flex-wrap items-center gap-2">
                      <Button
                        variant="secondary"
                        size="sm"
                        disabled={cancelOperation.isPending}
                        loading={cancelOperation.isPending}
                        onClick={() =>
                          cancelOperation.mutate(currentPublish.id)
                        }
                      >
                        {cancelOperation.isPending
                          ? t('tars.kitPublishCancelling')
                          : t('tars.kitPublishCancel')}
                      </Button>
                    </div>
                  ) : null}
                  {cancelOperation.error ? (
                    <CancelErrorNotice
                      error={cancelOperation.error}
                      onDismiss={() => cancelOperation.reset()}
                    />
                  ) : null}
                  {currentPublish.status === 'failed' ? (
                    <ApiErrorCard
                      title={t('tars.kitPublishFailed')}
                      error={
                        currentPublish.error ??
                        unknownOperationError('kit publish operation failed')
                      }
                      namespaces={['distribution']}
                    />
                  ) : null}
                  {publishResult ? (
                    <Notification
                      tone="success"
                      title={t('tars.kitPublishDoneTitle', {
                        image: selected ?? '',
                      })}
                      description={
                        <span className="flex flex-col gap-1">
                          <span className="flex flex-wrap items-center gap-2">
                            <span className="text-fg-muted">
                              {t('tars.kitPublishReference')}:
                            </span>
                            <CopyableRow value={publishResult.reference} />
                          </span>
                          <span className="flex flex-wrap items-center gap-2">
                            <span className="text-fg-muted">
                              {t('tars.kitPublishDigest')}:
                            </span>
                            <CopyableRow value={publishResult.digest} />
                          </span>
                          {publishResult.size !== null ? (
                            <span>
                              {t('tars.kitPublishSize')}:{' '}
                              {formatSize(publishResult.size, {
                                lang: i18n.language,
                              })}
                            </span>
                          ) : null}
                        </span>
                      }
                    />
                  ) : null}
                </section>
              ) : null}

              {replaceVersion === null ? (
                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    variant="primary"
                    disabled={!canPublish}
                    loading={publishKit.isPending}
                    onClick={() => setConfirmOpen(true)}
                  >
                    {t('tars.kitPublishButton')}
                  </Button>
                </div>
              ) : null}
            </section>
          )}
        </div>
      </Dialog>
      <ConfirmDialog
        open={confirmOpen}
        onClose={() => setConfirmOpen(false)}
        onConfirm={() => submitPublishKit(false)}
        title={t('tars.kitPublishConfirmTitle')}
        description={t('tars.kitPublishConfirmDescription', {
          image: selected ?? '',
          store: selectedStore?.title || selectedStore?.id || '',
        })}
        consequences={[
          t('tars.kitPublishConfirmConsequence', {
            image: selected ?? '',
            store: selectedStore?.title || selectedStore?.id || '',
          }),
        ]}
        confirmLabel={t('tars.kitPublishConfirm')}
      />
    </>
  )
}
