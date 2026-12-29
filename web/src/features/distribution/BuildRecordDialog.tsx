// Карточка записи истории сборок (T-3.5.5, SC-30, FR-IMG-18): подробности
// (образ, состояние, начало, длительность, шаги, платформа, материалы,
// вложения, каталог сборки), журнал текстом с фильтром строк, действия
// «Скачать трассировку», «Экспортировать запись» (выбор папки) и «Удалить
// запись» с подтверждением.

import { useId, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ChevronDown, ChevronRight } from 'lucide-react'

import { api } from '@/shared/api'
import type {
  BuildExportResult,
  BuildRecord,
  ErrorBody,
} from '@/shared/api/contracts'
import { ApiErrorCard } from '@/features/network/ApiErrorCard'
import { FolderPicker } from '@/features/onboarding/FolderPicker'
import { LoadingState } from '@/features/shell/states'
import { downloadBlob, downloadText } from '@/shared/lib/download-text'
import {
  formatDateTime,
  formatDuration,
  formatNumber,
} from '@/shared/lib/format'
import { Button } from '@/shared/ui/button'
import { ConfirmDialog } from '@/shared/ui/confirm-dialog'
import { Dialog } from '@/shared/ui/dialog'
import { Input } from '@/shared/ui/input'
import { KeyValueList } from '@/shared/ui/key-value'
import { Notification } from '@/shared/ui/notification'
import { StatusBadge } from '@/shared/ui/status-badge'

import { distributionErrorBody } from './error-body'
import {
  useBuildLog,
  useBuildRecord,
  useDeleteBuildRecord,
  useExportBuildRecord,
} from './use-builds'

const STATUS_TONE: Record<
  BuildRecord['status'],
  'success' | 'danger' | 'neutral'
> = {
  completed: 'success',
  error: 'danger',
  canceled: 'neutral',
}

function formatStart(iso: string | null, lang: string): string {
  if (iso === null) return '—'
  const date = new Date(iso)
  return Number.isNaN(date.getTime()) ? iso : formatDateTime(date, { lang })
}

export interface BuildRecordDialogProps {
  recordRef: string
  onClose: () => void
}

export function BuildRecordDialog({
  recordRef,
  onClose,
}: BuildRecordDialogProps) {
  const { t, i18n } = useTranslation(['distribution', 'common'])
  const lang = i18n.language
  const detail = useBuildRecord(recordRef)
  const log = useBuildLog(recordRef)
  const exportRecord = useExportBuildRecord()
  const deleteRecord = useDeleteBuildRecord()

  const [picking, setPicking] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [logOpen, setLogOpen] = useState(false)
  const [filter, setFilter] = useState('')
  const [actionError, setActionError] = useState<ErrorBody | null>(null)
  const [exportResult, setExportResult] = useState<BuildExportResult | null>(
    null,
  )
  const [traceBusy, setTraceBusy] = useState(false)
  const logId = useId()

  const allLines = useMemo(
    () =>
      log.data === undefined || log.data === '' ? [] : log.data.split(/\r?\n/),
    [log.data],
  )
  const needle = filter.trim().toLowerCase()
  const visibleLines = useMemo(
    () =>
      needle === ''
        ? allLines
        : allLines.filter((line) => line.toLowerCase().includes(needle)),
    [allLines, needle],
  )

  const downloadTrace = async () => {
    setActionError(null)
    setTraceBusy(true)
    try {
      const blob = await api.downloadBuildTrace(recordRef)
      downloadBlob(`${recordRef.replace(/[^\w.-]+/g, '_')}.trace.json`, blob)
    } catch (cause) {
      setActionError(distributionErrorBody(cause))
    } finally {
      setTraceBusy(false)
    }
  }

  const downloadLog = () => {
    if (log.data === undefined) return
    downloadText(`${recordRef.replace(/[^\w.-]+/g, '_')}.log`, log.data)
  }

  const chooseFolder = (path: string) => {
    setPicking(false)
    setActionError(null)
    setExportResult(null)
    exportRecord.mutate(
      { ref: recordRef, body: { destination: path } },
      {
        onSuccess: (result) => {
          setExportResult(result)
        },
        onError: (cause) => {
          setActionError(distributionErrorBody(cause))
        },
      },
    )
  }

  const removeRecord = () => {
    if (deleteRecord.isPending) return
    setActionError(null)
    deleteRecord.mutate(recordRef, {
      onSuccess: () => {
        setConfirmDelete(false)
        onClose()
      },
      onError: (cause) => {
        setConfirmDelete(false)
        setActionError(distributionErrorBody(cause))
      },
    })
  }

  const record = detail.data
  const stepsText = record
    ? t('builds.steps', {
        completed: formatNumber(record.stepsCompleted, { lang }),
        total: formatNumber(record.stepsTotal, { lang }),
        cached: formatNumber(record.stepsCached, { lang }),
      })
    : ''

  return (
    <>
      <Dialog
        open={!picking && !confirmDelete}
        onClose={onClose}
        title={t('builds.dialogTitle', { ref: recordRef })}
        size="md"
        footer={
          <Button variant="secondary" onClick={onClose}>
            {t('common:actions.close')}
          </Button>
        }
      >
        <div className="flex flex-col gap-4">
          {actionError ? (
            <ApiErrorCard
              title={t('builds.actionFailed')}
              error={actionError}
              namespaces={['distribution']}
            />
          ) : null}
          {exportResult ? (
            <Notification
              tone="success"
              title={t('builds.exportDoneTitle')}
              description={t('builds.exportDonePath', {
                path: exportResult.path,
              })}
            />
          ) : null}
          {detail.isPending ? (
            <LoadingState label={t('builds.loadingRecord')} />
          ) : detail.isError ? (
            <div className="flex flex-col items-start gap-2">
              <ApiErrorCard
                title={t('builds.recordFailed')}
                error={distributionErrorBody(detail.error)}
                namespaces={['distribution']}
              />
              <Button
                variant="secondary"
                size="sm"
                onClick={() => void detail.refetch()}
              >
                {t('common:actions.retry')}
              </Button>
            </div>
          ) : record ? (
            <>
              <KeyValueList
                items={[
                  {
                    term: t('builds.imageLabel'),
                    value:
                      record.image !== null ? (
                        <span className="font-mono">{record.image}</span>
                      ) : (
                        <span className="font-mono">{record.name}</span>
                      ),
                  },
                  {
                    term: t('builds.statusLabel'),
                    value: (
                      <StatusBadge
                        tone={STATUS_TONE[record.status]}
                        variant="pill"
                      >
                        {t(`builds.status.${record.status}`)}
                      </StatusBadge>
                    ),
                  },
                  {
                    term: t('builds.startedLabel'),
                    value: formatStart(record.startedAt, lang),
                  },
                  {
                    term: t('builds.durationLabel'),
                    value: formatDuration(record.durationSec, { lang }),
                    mono: true,
                  },
                  {
                    term: t('builds.stepsLabel'),
                    value: stepsText,
                    mono: true,
                  },
                  {
                    term: t('builds.platform'),
                    value:
                      record.platform.length > 0
                        ? record.platform.join(', ')
                        : '—',
                    mono: true,
                  },
                  {
                    term: t('builds.context'),
                    value: record.context ?? '—',
                    mono: true,
                  },
                ]}
              />
              <section
                aria-label={t('builds.materials')}
                className="flex flex-col gap-1"
              >
                <h3 className="m-0 text-md font-medium">
                  {t('builds.materials')}
                </h3>
                {record.materials.length === 0 ? (
                  <p className="sbx-muted m-0 text-sm">—</p>
                ) : (
                  <ul className="m-0 flex list-none flex-col gap-2 p-0 text-sm">
                    {record.materials.map((material, index) => (
                      <li key={`${material.uri}-${index}`}>
                        <p className="sbx-mono m-0 break-all">{material.uri}</p>
                        {material.digests.length === 0 ? (
                          <p className="sbx-muted m-0 text-sm">—</p>
                        ) : (
                          material.digests.map((digest) => (
                            <p
                              key={digest}
                              className="sbx-mono sbx-muted m-0 break-all text-xs"
                            >
                              {digest}
                            </p>
                          ))
                        )}
                      </li>
                    ))}
                  </ul>
                )}
              </section>
              <section
                aria-label={t('builds.attachments')}
                className="flex flex-col gap-1"
              >
                <h3 className="m-0 text-md font-medium">
                  {t('builds.attachments')}
                </h3>
                {record.attachments.length === 0 ? (
                  <p className="sbx-muted m-0 text-sm">—</p>
                ) : (
                  <ul className="m-0 flex list-none flex-col gap-1 p-0 text-sm">
                    {record.attachments.map((attachment, index) => (
                      <li
                        key={`${attachment.digest}-${index}`}
                        className="flex flex-wrap items-baseline gap-2"
                      >
                        <span className="sbx-mono">{attachment.type}</span>
                        <span className="sbx-mono sbx-muted break-all text-xs">
                          {attachment.digest}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </section>
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  variant="secondary"
                  size="sm"
                  loading={traceBusy}
                  onClick={() => void downloadTrace()}
                >
                  {t('builds.downloadTrace')}
                </Button>
                <Button
                  variant="secondary"
                  size="sm"
                  loading={exportRecord.isPending}
                  onClick={() => {
                    setPicking(true)
                  }}
                >
                  {t('builds.exportRecord')}
                </Button>
                <Button
                  variant="destructive"
                  size="sm"
                  onClick={() => {
                    setActionError(null)
                    setConfirmDelete(true)
                  }}
                >
                  {t('builds.deleteRecord')}
                </Button>
              </div>
              <section
                aria-label={t('builds.logTitle')}
                className="flex flex-col gap-2"
              >
                <button
                  type="button"
                  aria-expanded={logOpen}
                  aria-controls={logId}
                  onClick={() => setLogOpen((value) => !value)}
                  className="inline-flex w-fit cursor-pointer items-center gap-1.5 self-start border-0 bg-transparent p-0 text-left font-medium text-fg"
                >
                  {logOpen ? (
                    <ChevronDown aria-hidden className="size-4" />
                  ) : (
                    <ChevronRight aria-hidden className="size-4" />
                  )}
                  <span>{t('builds.logTitle')}</span>
                </button>
                {logOpen ? (
                  <div id={logId} className="flex flex-col gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <Input
                        value={filter}
                        onChange={(event) => setFilter(event.target.value)}
                        placeholder={t('builds.logFilter')}
                        aria-label={t('builds.logFilterAria')}
                        className="max-w-[220px]"
                      />
                      <Button
                        variant="secondary"
                        size="sm"
                        disabled={log.data === undefined}
                        onClick={downloadLog}
                      >
                        {t('builds.logDownload')}
                      </Button>
                    </div>
                    {log.isPending ? (
                      <LoadingState label={t('builds.logLoading')} />
                    ) : log.isError ? (
                      <div className="flex flex-col items-start gap-2">
                        <ApiErrorCard
                          title={t('builds.logFailed')}
                          error={distributionErrorBody(log.error)}
                          namespaces={['distribution']}
                        />
                        <Button
                          variant="secondary"
                          size="sm"
                          onClick={() => void log.refetch()}
                        >
                          {t('common:actions.retry')}
                        </Button>
                      </div>
                    ) : allLines.length === 0 ? (
                      <p className="sbx-muted m-0 text-sm">
                        {t('builds.logEmpty')}
                      </p>
                    ) : visibleLines.length === 0 ? (
                      <p className="sbx-muted m-0 text-sm">
                        {t('builds.logFilterEmpty')}
                      </p>
                    ) : (
                      <pre
                        data-testid="build-log"
                        className="sbx-mono m-0 max-h-80 overflow-auto rounded-xs border border-border bg-surface-2 p-2 font-mono text-sm break-words whitespace-pre-wrap"
                      >
                        {visibleLines.join('\n')}
                      </pre>
                    )}
                  </div>
                ) : null}
              </section>
            </>
          ) : null}
        </div>
      </Dialog>
      {picking ? (
        <FolderPicker
          open
          onClose={() => setPicking(false)}
          onChoose={chooseFolder}
        />
      ) : null}
      <ConfirmDialog
        open={confirmDelete}
        onClose={() => setConfirmDelete(false)}
        onConfirm={removeRecord}
        title={t('builds.deleteTitle', { ref: recordRef })}
        description={t('builds.deleteDescription')}
        destructive
        consequences={[t('builds.deleteConsequence', { ref: recordRef })]}
        confirmLabel={t('builds.deleteRecord')}
      />
    </>
  )
}
