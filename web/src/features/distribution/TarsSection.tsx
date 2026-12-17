// Раздел «Тары» (SC-20, T-2.3.7…10, T-3.5.1/3.5.2, FR-DST-01/03/04/05):
// таблица таров библиотеки, экспорт образа в тар, импорт тара, копирование
// в папку, публикация на GitHub и строка состояния операции с прогрессом.
// Списки перечитываются по завершении операции; в демо-режиме меняющие
// действия не показываются — вместо них объяснение.

import { useId, useRef, useState } from 'react'
import { Link } from '@tanstack/react-router'
import { useTranslation } from 'react-i18next'

import type {
  Operation,
  OperationProgress,
  TarView,
} from '@/shared/api/contracts'
import { useSystemStatus } from '@/shared/api/queries'
import { ApiErrorCard } from '@/features/network/ApiErrorCard'
import { StatusChip } from '@/features/operations/status'
import { EmptyState, ErrorState, LoadingState } from '@/features/shell/states'
import { formatDate, formatNumber, formatSize } from '@/shared/lib/format'
import { Button } from '@/shared/ui/button'
import { CopyableRow } from '@/shared/ui/copyable-row'
import { Progress } from '@/shared/ui/progress'
import { StatusBadge } from '@/shared/ui/status-badge'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/shared/ui/table'

import { CopyTarDialog } from './CopyTarDialog'
import { ExportDialog } from './ExportDialog'
import { ImportDialog } from './ImportDialog'
import { PublishDialog, type PublishDraft } from './PublishDialog'
import { unknownOperationError } from './error-body'
import { useDistributionOperation, useTars } from './use-distribution'

interface ActiveOperation {
  kind: 'export' | 'import' | 'copy' | 'publish'
  name: string
  operation: Operation
  /** Черновик публикации — для повтора с перезаписью существующего тега */
  publishDraft?: PublishDraft
}

interface PublishTarget {
  id: number
  initialName: string | null
  initialDraft: PublishDraft | null
  existingTag: string | null
}

function shortChecksum(sha256: string): string {
  return sha256.length > 12 ? `${sha256.slice(0, 12)}…` : sha256
}

function formatDateSafe(iso: string, lang: string): string {
  const date = new Date(iso)
  return Number.isNaN(date.getTime()) ? iso : formatDate(date, { lang })
}

function OperationProgressView({ progress }: { progress: OperationProgress }) {
  const { t, i18n } = useTranslation('distribution')
  const lang = i18n.language
  const done = progress.done ?? 0
  const total = progress.total ?? null
  const hasTotal = total !== null && total > 0
  const rate = progress.rate ?? null
  let label: string
  if (progress.unit === 'bytes') {
    const doneText = formatSize(done, { lang })
    const totalText =
      hasTotal && total !== null ? formatSize(total, { lang }) : '—'
    if (rate === 0) {
      label = t('tars.progressStalled', { done: doneText, total: totalText })
    } else if (rate !== null) {
      label = t('tars.progressBytesRate', {
        done: doneText,
        total: totalText,
        rate: formatSize(rate, { lang }),
      })
    } else {
      label = t('tars.progressBytes', { done: doneText, total: totalText })
    }
  } else {
    const doneText = formatNumber(done, { lang })
    const totalText = total !== null ? formatNumber(total, { lang }) : '—'
    const unit = progress.unit ?? ''
    if (rate !== null) {
      label = t('tars.progressUnitsRate', {
        done: doneText,
        total: totalText,
        unit,
        rate: formatNumber(rate, { lang, maximumFractionDigits: 1 }),
      })
    } else {
      label = t('tars.progressUnits', {
        done: doneText,
        total: totalText,
        unit,
      })
    }
  }
  return (
    <Progress
      value={hasTotal && total !== null ? Math.min(done, total) : undefined}
      max={hasTotal && total !== null ? total : 100}
      label={label}
      ariaLabel={t('tars.progressAria')}
    />
  )
}

function TarRow({
  tar,
  lang,
  demo,
  onCopy,
  onPublish,
}: {
  tar: TarView
  lang: string
  demo: boolean
  onCopy: (tar: TarView) => void
  onPublish: (name: string) => void
}) {
  const { t } = useTranslation('distribution')
  return (
    <TableRow data-tar-name={tar.name}>
      <TableCell className="sbx-mono">{tar.name}</TableCell>
      <TableCell className="whitespace-nowrap">
        {formatSize(tar.size, { lang })}
      </TableCell>
      <TableCell className="whitespace-nowrap">
        {formatDateSafe(tar.createdAt, lang)}
      </TableCell>
      <TableCell>
        {tar.sha256 !== null ? (
          <CopyableRow
            value={tar.sha256}
            displayValue={shortChecksum(tar.sha256)}
          />
        ) : (
          '—'
        )}
      </TableCell>
      <TableCell>
        {tar.passport !== null ? (
          <StatusBadge tone="success" variant="pill">
            {t('tars.passportYes')}
          </StatusBadge>
        ) : (
          <StatusBadge tone="neutral" variant="pill">
            {t('tars.passportNo')}
          </StatusBadge>
        )}
      </TableCell>
      <TableCell>
        {tar.template !== null ? (
          <span className="sbx-mono text-base">{tar.template}</span>
        ) : (
          <StatusBadge tone="neutral" variant="pill">
            {t('tars.notLoaded')}
          </StatusBadge>
        )}
      </TableCell>
      <TableCell>
        {tar.image !== null ? (
          <Link
            to="/images"
            search={{ image: tar.image }}
            className="underline underline-offset-2 hover:text-fg-muted"
          >
            {tar.image}
          </Link>
        ) : (
          '—'
        )}
      </TableCell>
      <TableCell>
        {demo ? (
          '—'
        ) : (
          <div className="flex flex-wrap items-center gap-1.5">
            <Button variant="secondary" size="sm" onClick={() => onCopy(tar)}>
              {t('tars.copyAction')}
            </Button>
            <Button
              variant="secondary"
              size="sm"
              onClick={() => onPublish(tar.name)}
            >
              {t('tars.publishAction')}
            </Button>
          </div>
        )}
      </TableCell>
    </TableRow>
  )
}

export function TarsSection({
  initialImportOpen = false,
}: {
  /** Открыть диалог импорта тара сразу (переход с якорем import=1) */
  initialImportOpen?: boolean
} = {}) {
  const { t, i18n } = useTranslation('distribution')
  const titleId = useId()
  const status = useSystemStatus()
  const demo = status.data?.demo === true
  const tars = useTars()

  const [exportOpen, setExportOpen] = useState(false)
  const [importOpen, setImportOpen] = useState(initialImportOpen)
  const [copyTarget, setCopyTarget] = useState<TarView | null>(null)
  const [publishTarget, setPublishTarget] = useState<PublishTarget | null>(null)
  const [active, setActive] = useState<ActiveOperation | null>(null)
  const publishSeq = useRef(0)
  const tracked = useDistributionOperation(active?.operation.id ?? null)
  const current = active ? (tracked.data ?? active.operation) : null

  const lang = i18n.language
  const rows = tars.data ?? []

  const openPublish = (
    initialName: string | null,
    initialDraft: PublishDraft | null = null,
    existingTag: string | null = null,
  ) => {
    publishSeq.current += 1
    setPublishTarget({
      id: publishSeq.current,
      initialName,
      initialDraft,
      existingTag,
    })
  }

  const openOverwrite = () => {
    if (!active || !current || active.kind !== 'publish') return
    const draft = active.publishDraft ?? null
    const tagParam = current.error?.params?.tag
    const existingTag =
      typeof tagParam === 'string' && tagParam !== ''
        ? tagParam
        : (draft?.tag ?? '')
    openPublish(draft?.names[0] ?? null, draft, existingTag)
  }

  return (
    <section aria-labelledby={titleId} className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-3">
        <h2 id={titleId} className="m-0 flex-1 text-lg font-medium">
          {t('tars.title')}
        </h2>
        {!demo ? (
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="primary" onClick={() => setExportOpen(true)}>
              {t('tars.export')}
            </Button>
            <Button variant="secondary" onClick={() => setImportOpen(true)}>
              {t('tars.import')}
            </Button>
          </div>
        ) : null}
      </div>
      <p className="sbx-muted m-0 max-w-[70ch] text-md">{t('tars.subtitle')}</p>
      {demo && (rows.length > 0 || tars.isError) ? (
        <p role="status" className="sbx-muted m-0 text-md">
          {t('tars.demoHint')}
        </p>
      ) : null}

      {active && current ? (
        <div
          className="flex flex-col gap-2"
          role="status"
          data-testid="tars-operation-status"
        >
          <div className="flex flex-wrap items-center gap-2 text-md">
            <Link
              to="/operations/$id"
              params={{ id: current.id }}
              className="underline underline-offset-2 hover:text-fg-muted"
            >
              {active.kind === 'export'
                ? t('tars.exporting', { name: active.name })
                : active.kind === 'import'
                  ? t('tars.importing', { name: active.name })
                  : active.kind === 'copy'
                    ? t('tars.copying', { name: active.name })
                    : t('tars.publishing', { name: active.name })}
            </Link>
            <StatusChip status={current.status} />
          </div>
          {current.progress ? (
            <OperationProgressView progress={current.progress} />
          ) : null}
        </div>
      ) : null}
      {active && current?.status === 'failed' ? (
        <div className="flex flex-col items-start gap-2">
          <ApiErrorCard
            title={t('tars.operationFailed')}
            error={
              current.error ??
              unknownOperationError('distribution operation failed')
            }
            namespaces={['distribution']}
          />
          {active.kind === 'publish' &&
          current.error?.code === 'release.tag_exists' ? (
            <Button variant="secondary" size="sm" onClick={openOverwrite}>
              {t('tars.publishOverwrite')}
            </Button>
          ) : null}
          <Link
            to="/operations/$id"
            params={{ id: current.id }}
            className="text-sm underline underline-offset-2 hover:text-fg-muted"
          >
            {t('tars.openLog')}
          </Link>
        </div>
      ) : null}

      {tars.isPending ? (
        <LoadingState label={t('tars.loading')} />
      ) : tars.isError ? (
        <ErrorState error={tars.error} retry={() => void tars.refetch()} />
      ) : rows.length === 0 ? (
        <EmptyState
          title={t('tars.empty')}
          hint={demo ? t('tars.demoHint') : t('tars.emptyHint')}
          action={
            demo ? undefined : (
              <div className="flex flex-wrap items-center justify-center gap-2">
                <Button variant="secondary" onClick={() => setExportOpen(true)}>
                  {t('tars.exportShort')}
                </Button>
                <Button variant="secondary" onClick={() => setImportOpen(true)}>
                  {t('tars.importShort')}
                </Button>
              </div>
            )
          }
        />
      ) : (
        <div className="overflow-x-auto">
          <Table aria-label={t('tars.title')}>
            <TableHeader>
              <TableRow>
                <TableHead scope="col">{t('tars.columnName')}</TableHead>
                <TableHead scope="col">{t('tars.columnSize')}</TableHead>
                <TableHead scope="col">{t('tars.columnDate')}</TableHead>
                <TableHead scope="col">{t('tars.columnChecksum')}</TableHead>
                <TableHead scope="col">{t('tars.columnPassport')}</TableHead>
                <TableHead scope="col">{t('tars.columnTemplate')}</TableHead>
                <TableHead scope="col">{t('tars.columnImage')}</TableHead>
                <TableHead scope="col">{t('tars.columnActions')}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((tar) => (
                <TarRow
                  key={tar.name}
                  tar={tar}
                  lang={lang}
                  demo={demo}
                  onCopy={setCopyTarget}
                  onPublish={(name) => openPublish(name)}
                />
              ))}
            </TableBody>
          </Table>
        </div>
      )}

      <ExportDialog
        open={exportOpen}
        onClose={() => setExportOpen(false)}
        onStarted={(operation, imageId) => {
          setActive({ kind: 'export', name: imageId, operation })
        }}
      />
      <ImportDialog
        open={importOpen && !demo}
        onClose={() => setImportOpen(false)}
        onStarted={(operation, fileName) => {
          setActive({ kind: 'import', name: fileName, operation })
        }}
      />
      {copyTarget !== null ? (
        <CopyTarDialog
          key={copyTarget.name}
          open
          tar={copyTarget}
          onClose={() => setCopyTarget(null)}
          onStarted={(operation, tarName) => {
            setCopyTarget(null)
            setActive({ kind: 'copy', name: tarName, operation })
          }}
        />
      ) : null}
      {publishTarget !== null ? (
        <PublishDialog
          key={publishTarget.id}
          open
          tars={rows}
          initialName={publishTarget.initialName}
          initialDraft={publishTarget.initialDraft}
          existingTag={publishTarget.existingTag}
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
    </section>
  )
}
