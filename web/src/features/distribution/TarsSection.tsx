// Раздел «Тары» (SC-20, T-2.3.7…10, FR-DST-01/03/07): таблица таров
// библиотеки, экспорт образа в тар, импорт тара и строка состояния операции.
// Списки перечитываются по завершении операции; в демо-режиме меняющие
// действия не показываются — вместо них объяснение.

import { useId, useState } from 'react'
import { Link } from '@tanstack/react-router'
import { useTranslation } from 'react-i18next'

import type { Operation, TarView } from '@/shared/api/contracts'
import { useSystemStatus } from '@/shared/api/queries'
import { ApiErrorCard } from '@/features/network/ApiErrorCard'
import { StatusChip } from '@/features/operations/status'
import { EmptyState, ErrorState, LoadingState } from '@/features/shell/states'
import { formatDate, formatSize } from '@/shared/lib/format'
import { Button } from '@/shared/ui/button'
import { CopyableRow } from '@/shared/ui/copyable-row'
import { StatusBadge } from '@/shared/ui/status-badge'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/shared/ui/table'

import { ExportDialog } from './ExportDialog'
import { ImportDialog } from './ImportDialog'
import { unknownOperationError } from './error-body'
import { useDistributionOperation, useTars } from './use-distribution'

interface ActiveOperation {
  kind: 'export' | 'import'
  name: string
  operation: Operation
}

function shortChecksum(sha256: string): string {
  return sha256.length > 12 ? `${sha256.slice(0, 12)}…` : sha256
}

function formatDateSafe(iso: string, lang: string): string {
  const date = new Date(iso)
  return Number.isNaN(date.getTime()) ? iso : formatDate(date, { lang })
}

function TarRow({ tar, lang }: { tar: TarView; lang: string }) {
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
  const [active, setActive] = useState<ActiveOperation | null>(null)
  const tracked = useDistributionOperation(active?.operation.id ?? null)
  const current = active ? (tracked.data ?? active.operation) : null

  const lang = i18n.language
  const rows = tars.data ?? []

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
          className="flex flex-wrap items-center gap-2 text-md"
          role="status"
          data-testid="tars-operation-status"
        >
          <Link
            to="/operations/$id"
            params={{ id: current.id }}
            className="underline underline-offset-2 hover:text-fg-muted"
          >
            {active.kind === 'export'
              ? t('tars.exporting', { name: active.name })
              : t('tars.importing', { name: active.name })}
          </Link>
          <StatusChip status={current.status} />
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
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((tar) => (
                <TarRow key={tar.name} tar={tar} lang={lang} />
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
    </section>
  )
}
