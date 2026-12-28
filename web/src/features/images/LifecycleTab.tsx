// Вкладка «Шаблон и тар» (T-3.11.10, T-3.12.14, FR-IMG-09, FR-DST-01…05,
// FR-DST-09): жизненный цикл сохранённого образа в одном месте — состояние
// шаблона в хранилище sbx (с тем же удалением и защитой «используется», что у
// «Шаблонов sbx») и тар в папке раздачи (размер, дата, сумма, паспорт) с
// действиями экспорта, копирования в папку, публикации на GitHub и удаления.
// Диалоги — общие с «Раздачей» (ExportDialog, CopyTarDialog, PublishDialog);
// публикация в хранилище остаётся в шапке редактора (PublishToStoreDialog). В
// демо-режиме меняющие действия скрыты с пояснением — как у соседних разделов.

import { useId, useRef, useState } from 'react'
import { Link } from '@tanstack/react-router'
import { useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'

import { api } from '@/shared/api'
import type { ErrorBody, Operation } from '@/shared/api/contracts'
import { useSystemStatus } from '@/shared/api/queries'
import { PublicationsBlock } from '@/features/stores/PublicationsBlock'
import { CopyTarDialog } from '@/features/distribution/CopyTarDialog'
import { ExportDialog } from '@/features/distribution/ExportDialog'
import { OperationProgressView } from '@/features/distribution/OperationProgressView'
import {
  PublishDialog,
  type PublishDraft,
} from '@/features/distribution/PublishDialog'
import { ApiErrorCard } from '@/features/network/ApiErrorCard'
import { OperationCancelButton } from '@/features/operations/OperationCancelButton'
import { StatusChip } from '@/features/operations/status'
import { messageText } from '@/features/shell/message-text'
import { ErrorState, LoadingState } from '@/features/shell/states'
import { formatDate, formatSize } from '@/shared/lib/format'
import { Button } from '@/shared/ui/button'
import { CopyableRow } from '@/shared/ui/copyable-row'
import { ConfirmDialog } from '@/shared/ui/confirm-dialog'
import { Notification } from '@/shared/ui/notification'
import { StatusBadge } from '@/shared/ui/status-badge'

import {
  distributionErrorBody,
  unknownOperationError,
} from '@/features/distribution/error-body'
import {
  distributionKeys,
  useDistributionOperation,
  useRemoveTemplate,
  useTemplates,
  useTars,
} from '@/features/distribution/use-distribution'

/** Строка состояния операции с таром: экспорт, копирование, публикация */
interface ActiveOperation {
  kind: 'export' | 'copy' | 'publish'
  name: string
  operation: Operation
  /** Черновик публикации — для повтора с перезаписью существующего тега */
  publishDraft?: PublishDraft
}

/** Цель публикации — пересоздание диалога при повторе с перезаписью тега */
interface PublishTarget {
  id: number
  draft: PublishDraft | null
  existingTag: string
}

/** Строка состояния удаления шаблона */
interface ActiveRemove {
  reference: string
  operation: Operation
}

function shortChecksum(sha256: string): string {
  return sha256.length > 12 ? `${sha256.slice(0, 12)}…` : sha256
}

function formatDateSafe(iso: string, lang: string): string {
  const date = new Date(iso)
  return Number.isNaN(date.getTime()) ? iso : formatDate(date, { lang })
}

function InfoRow({
  label,
  children,
}: {
  label: string
  children: React.ReactNode
}) {
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
      <span className="text-fg-muted">{label}</span>
      {children}
    </div>
  )
}

export function LifecycleTab({ imageId }: { imageId: string }) {
  const { t, i18n } = useTranslation(['images', 'distribution'])
  const queryClient = useQueryClient()
  const templateTitleId = useId()
  const tarTitleId = useId()
  const status = useSystemStatus()
  const demo = status.data?.demo === true
  const templates = useTemplates()
  const tars = useTars()
  const removeTemplate = useRemoveTemplate()

  const [deleteTarget, setDeleteTarget] = useState<string | null>(null)
  const [removeError, setRemoveError] = useState<ErrorBody | null>(null)
  const [activeRemove, setActiveRemove] = useState<ActiveRemove | null>(null)
  const [exportOpen, setExportOpen] = useState(false)
  const [copyOpen, setCopyOpen] = useState(false)
  const [publishTarget, setPublishTarget] = useState<PublishTarget | null>(null)
  const [active, setActive] = useState<ActiveOperation | null>(null)
  const [tarRemoveOpen, setTarRemoveOpen] = useState(false)
  const [tarRemoving, setTarRemoving] = useState(false)
  const [tarRemoveFailures, setTarRemoveFailures] = useState<
    { name: string; reason: string }[] | null
  >(null)
  const publishSeq = useRef(0)

  const tracked = useDistributionOperation(active?.operation.id ?? null)
  const current = active ? (tracked.data ?? active.operation) : null
  const trackedRemove = useDistributionOperation(
    activeRemove?.operation.id ?? null,
  )
  const currentRemove = activeRemove
    ? (trackedRemove.data ?? activeRemove.operation)
    : null

  const lang = i18n.language
  const tarRows = tars.data ?? []
  // Шаблон этого образа (совпадение имени и версии считает ядро) и его тар
  const template =
    templates.data?.find((item) => item.images.includes(imageId)) ?? null
  const tar = tarRows.find((item) => item.image === imageId) ?? null

  const openOverwrite = () => {
    if (!active || !current || active.kind !== 'publish') return
    const draft = active.publishDraft ?? null
    const tagParam = current.error?.params?.tag
    const existingTag =
      typeof tagParam === 'string' && tagParam !== ''
        ? tagParam
        : (draft?.tag ?? '')
    publishSeq.current += 1
    setPublishTarget({ id: publishSeq.current, draft, existingTag })
  }

  const confirmRemove = () => {
    const reference = deleteTarget
    if (!reference || removeTemplate.isPending) return
    setRemoveError(null)
    setActiveRemove(null)
    removeTemplate.mutate(reference, {
      onSuccess: (operation) => {
        setDeleteTarget(null)
        setActiveRemove({ reference, operation })
      },
      onError: (cause) => {
        setDeleteTarget(null)
        setRemoveError(distributionErrorBody(cause))
      },
    })
  }

  const confirmTarRemove = async () => {
    if (tar === null || tarRemoving) return
    const name = tar.name
    setTarRemoveOpen(false)
    setTarRemoveFailures(null)
    setTarRemoving(true)
    try {
      const results = await api.removeTars([name])
      const failures = results
        .filter((result) => !result.removed)
        .map((result) => ({
          name: result.name,
          reason: messageText(
            i18n,
            result.error ?? distributionErrorBody(null),
          ),
        }))
      setTarRemoveFailures(failures.length > 0 ? failures : null)
    } catch (cause) {
      setTarRemoveFailures([
        {
          name,
          reason: messageText(i18n, distributionErrorBody(cause)),
        },
      ])
    } finally {
      setTarRemoving(false)
      await queryClient.invalidateQueries({ queryKey: distributionKeys.tars })
      await queryClient.invalidateQueries({ queryKey: ['library'] })
    }
  }

  return (
    <div className="flex max-w-2xl flex-col gap-6">
      {demo ? (
        <p role="status" className="sbx-muted m-0 text-sm">
          {t('lifecycle.demoHint')}
        </p>
      ) : null}
      {/* --- Шаблон образа в хранилище sbx --- */}
      <section
        aria-labelledby={templateTitleId}
        className="flex flex-col gap-2"
      >
        <h3 id={templateTitleId} className="m-0 text-md font-medium">
          {t('lifecycle.templateTitle')}
        </h3>
        {templates.isPending ? (
          <LoadingState
            label={t('templates.loading', { ns: 'distribution' })}
          />
        ) : templates.isError ? (
          <ErrorState
            error={templates.error}
            retry={() => void templates.refetch()}
          />
        ) : template !== null ? (
          <div className="flex flex-col gap-2">
            <InfoRow
              label={t('templates.columnReference', { ns: 'distribution' })}
            >
              <span className="sbx-mono break-all">{template.reference}</span>
            </InfoRow>
            {template.size != null ? (
              <InfoRow label={t('lifecycle.tarSize')}>
                <span>{formatSize(template.size, { lang })}</span>
              </InfoRow>
            ) : null}
            {template.sandboxes.length > 0 ? (
              <p className="sbx-muted m-0 text-sm">
                {t('templates.inUse', {
                  ns: 'distribution',
                  sandboxes: template.sandboxes.join(', '),
                })}
              </p>
            ) : null}
            {demo ? null : template.sandboxes.length > 0 ? (
              <div>
                <Button variant="secondary" size="sm" disabled>
                  {t('lifecycle.deleteTemplate')}
                </Button>
              </div>
            ) : (
              <div>
                <Button
                  variant="destructive"
                  size="sm"
                  onClick={() => {
                    setRemoveError(null)
                    setDeleteTarget(template.reference)
                  }}
                >
                  {t('lifecycle.deleteTemplate')}
                </Button>
              </div>
            )}
          </div>
        ) : (
          <div className="flex flex-col gap-1">
            <p className="m-0 text-md">{t('lifecycle.templateAbsent')}</p>
            <p className="sbx-muted m-0 text-sm">
              {t('lifecycle.templateAbsentHint')}
            </p>
          </div>
        )}
        {activeRemove && currentRemove ? (
          <div
            className="flex flex-wrap items-center gap-2 text-md"
            role="status"
            data-testid="lifecycle-template-status"
          >
            <Link
              to="/operations/$id"
              params={{ id: currentRemove.id }}
              className="underline underline-offset-2 hover:text-fg-muted"
            >
              {t('templates.removing', {
                ns: 'distribution',
                reference: activeRemove.reference,
              })}
            </Link>
            <StatusChip status={currentRemove.status} />
          </div>
        ) : null}
        {removeError ? (
          <ApiErrorCard
            title={t('templates.operationFailed', { ns: 'distribution' })}
            error={removeError}
            namespaces={['distribution']}
          />
        ) : null}
        {activeRemove && currentRemove?.status === 'failed' ? (
          <div className="flex flex-col items-start gap-2">
            <ApiErrorCard
              title={t('templates.operationFailed', { ns: 'distribution' })}
              error={
                currentRemove.error ??
                unknownOperationError('template remove operation failed')
              }
              namespaces={['distribution']}
            />
            <Link
              to="/operations/$id"
              params={{ id: currentRemove.id }}
              className="text-sm underline underline-offset-2 hover:text-fg-muted"
            >
              {t('templates.openLog', { ns: 'distribution' })}
            </Link>
          </div>
        ) : null}
      </section>

      {/* --- Тар образа в папке раздачи --- */}
      <section aria-labelledby={tarTitleId} className="flex flex-col gap-2">
        <h3 id={tarTitleId} className="m-0 text-md font-medium">
          {t('lifecycle.tarTitle')}
        </h3>
        {tars.isPending ? (
          <LoadingState label={t('lifecycle.tarLoading')} />
        ) : tars.isError ? (
          <ErrorState error={tars.error} retry={() => void tars.refetch()} />
        ) : tar !== null ? (
          <div className="flex flex-col gap-2">
            <InfoRow label={t('lifecycle.tarName')}>
              <span className="sbx-mono break-all">{tar.name}</span>
            </InfoRow>
            <InfoRow label={t('lifecycle.tarSize')}>
              <span>{formatSize(tar.size, { lang })}</span>
            </InfoRow>
            <InfoRow label={t('lifecycle.tarDate')}>
              <span>{formatDateSafe(tar.createdAt, lang)}</span>
            </InfoRow>
            <InfoRow label={t('lifecycle.tarChecksum')}>
              {tar.sha256 !== null ? (
                <CopyableRow
                  value={tar.sha256}
                  displayValue={shortChecksum(tar.sha256)}
                />
              ) : (
                <span>—</span>
              )}
            </InfoRow>
            <InfoRow label={t('lifecycle.tarPassport')}>
              {tar.passport !== null ? (
                <StatusBadge tone="success" variant="pill">
                  {t('lifecycle.passportYes')}
                </StatusBadge>
              ) : (
                <StatusBadge tone="neutral" variant="pill">
                  {t('lifecycle.passportNo')}
                </StatusBadge>
              )}
            </InfoRow>
          </div>
        ) : (
          <div className="flex flex-col gap-1">
            <p className="m-0 text-md">{t('lifecycle.tarAbsent')}</p>
            <p className="sbx-muted m-0 text-sm">
              {t('lifecycle.tarAbsentHint')}
            </p>
          </div>
        )}
        {!demo ? (
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="secondary" onClick={() => setExportOpen(true)}>
              {t('lifecycle.exportTar')}
            </Button>
            {tar !== null ? (
              <>
                <Button variant="secondary" onClick={() => setCopyOpen(true)}>
                  {t('lifecycle.copyTar')}
                </Button>
                <Button
                  variant="secondary"
                  onClick={() => {
                    publishSeq.current += 1
                    setPublishTarget({
                      id: publishSeq.current,
                      draft: null,
                      existingTag: '',
                    })
                  }}
                >
                  {t('lifecycle.publishTar')}
                </Button>
                <Button
                  variant="destructive"
                  size="sm"
                  disabled={tarRemoving}
                  onClick={() => {
                    setTarRemoveFailures(null)
                    setTarRemoveOpen(true)
                  }}
                >
                  {t('lifecycle.tarRemove')}
                </Button>
              </>
            ) : null}
          </div>
        ) : null}

        {tarRemoveFailures ? (
          <Notification
            tone="warning"
            title={t('orphanTars.removeFailedTitle', { ns: 'distribution' })}
            description={
              <span className="flex flex-col gap-0.5">
                {tarRemoveFailures.map((failure) => (
                  <span key={failure.name}>
                    {t('orphanTars.removeFailedItem', {
                      ns: 'distribution',
                      name: failure.name,
                      reason: failure.reason,
                    })}
                  </span>
                ))}
              </span>
            }
            onDismiss={() => setTarRemoveFailures(null)}
          />
        ) : null}

        {active && current ? (
          <div
            className="flex flex-col gap-2"
            role="status"
            data-testid="lifecycle-operation-status"
          >
            <div className="flex flex-wrap items-center gap-2 text-md">
              <Link
                to="/operations/$id"
                params={{ id: current.id }}
                className="underline underline-offset-2 hover:text-fg-muted"
              >
                {active.kind === 'export'
                  ? t('tars.exporting', {
                      ns: 'distribution',
                      name: active.name,
                    })
                  : active.kind === 'copy'
                    ? t('tars.copying', {
                        ns: 'distribution',
                        name: active.name,
                      })
                    : t('tars.publishing', {
                        ns: 'distribution',
                        name: active.name,
                      })}
              </Link>
              <StatusChip status={current.status} />
              <OperationCancelButton operation={current} />
            </div>
            {current.progress ? (
              <OperationProgressView progress={current.progress} />
            ) : null}
            {current.status === 'interrupted' ? (
              <p role="status" className="m-0 text-md text-fg-muted">
                {t('lifecycle.operationInterrupted')}
              </p>
            ) : null}
          </div>
        ) : null}
        {active && current?.status === 'failed' ? (
          <div className="flex flex-col items-start gap-2">
            <ApiErrorCard
              title={t('tars.operationFailed', { ns: 'distribution' })}
              error={
                current.error ??
                unknownOperationError('distribution operation failed')
              }
              namespaces={['distribution']}
            />
            {active.kind === 'publish' &&
            current.error?.code === 'release.tag_exists' ? (
              <Button variant="secondary" size="sm" onClick={openOverwrite}>
                {t('tars.publishOverwrite', { ns: 'distribution' })}
              </Button>
            ) : null}
            <Link
              to="/operations/$id"
              params={{ id: current.id }}
              className="text-sm underline underline-offset-2 hover:text-fg-muted"
            >
              {t('tars.openLog', { ns: 'distribution' })}
            </Link>
          </div>
        ) : null}
      </section>

      {/* --- Публикации в хранилищах — часть жизненного цикла образа --- */}
      <PublicationsBlock imageId={imageId} />

      <ConfirmDialog
        open={deleteTarget !== null}
        onClose={() => setDeleteTarget(null)}
        onConfirm={confirmRemove}
        title={t('templates.deleteTitle', {
          ns: 'distribution',
          reference: deleteTarget ?? '',
        })}
        description={t('templates.deleteDescription', { ns: 'distribution' })}
        destructive
        consequences={[
          t('templates.deleteConsequence', {
            ns: 'distribution',
            reference: deleteTarget ?? '',
          }),
        ]}
        confirmLabel={t('templates.delete', { ns: 'distribution' })}
      />

      <ConfirmDialog
        open={tarRemoveOpen && tar !== null}
        onClose={() => setTarRemoveOpen(false)}
        onConfirm={() => void confirmTarRemove()}
        destructive
        title={t('lifecycle.tarRemoveTitle', { name: tar?.name ?? '' })}
        description={t('orphanTars.removeDescription', { ns: 'distribution' })}
        consequences={tar !== null ? [tar.name] : []}
        confirmLabel={t('orphanTars.removeConfirm', { ns: 'distribution' })}
      />

      {exportOpen ? (
        <ExportDialog
          open
          initialImageId={imageId}
          onClose={() => setExportOpen(false)}
          onStarted={(operation, exportedId) => {
            setExportOpen(false)
            setActive({ kind: 'export', name: exportedId, operation })
          }}
        />
      ) : null}
      {copyOpen && tar !== null ? (
        <CopyTarDialog
          key={tar.name}
          open
          tar={tar}
          onClose={() => setCopyOpen(false)}
          onStarted={(operation, tarName) => {
            setCopyOpen(false)
            setActive({ kind: 'copy', name: tarName, operation })
          }}
        />
      ) : null}
      {publishTarget !== null ? (
        <PublishDialog
          key={publishTarget.id}
          open
          tars={tarRows}
          initialName={tar?.name ?? null}
          initialDraft={publishTarget.draft}
          existingTag={publishTarget.existingTag || null}
          onClose={() => setPublishTarget(null)}
          onStarted={(operation, draft) => {
            setPublishTarget(null)
            setActive({
              kind: 'publish',
              name: draft.names.join(', '),
              operation,
              publishDraft: draft,
            })
          }}
        />
      ) : null}
    </div>
  )
}
