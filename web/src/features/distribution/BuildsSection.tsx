// Раздел «История сборок» (T-3.5.5, SC-30, FR-IMG-18): таблица записей
// сборок китов (образ, состояние, начало, длительность, шаги), обновление по
// кнопке, карточка записи с журналом и действиями. Нет Docker (builder.*) —
// карточка с пояснением об инфраструктуре Docker; пусто — подсказка.
// Список перечитывается после завершения операций image.build.

import { useState } from 'react'
import { Link } from '@tanstack/react-router'
import { useQuery } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'

import { api } from '@/shared/api'
import type { BuildRecord, ErrorBody } from '@/shared/api/contracts'
import { ApiErrorCard } from '@/features/network/ApiErrorCard'
import { EmptyState, ErrorState, LoadingState } from '@/features/shell/states'
import {
  formatDateTime,
  formatDuration,
  formatNumber,
} from '@/shared/lib/format'
import { Button } from '@/shared/ui/button'
import { StatusBadge } from '@/shared/ui/status-badge'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/shared/ui/table'

import { BuildRecordDialog } from './BuildRecordDialog'
import { distributionErrorBody } from './error-body'
import { useBuildRecords, useRefreshBuildsOnBuildFinished } from './use-builds'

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

export function BuildsSection() {
  const { t, i18n } = useTranslation('distribution')
  const lang = i18n.language
  const builds = useBuildRecords()
  useRefreshBuildsOnBuildFinished()
  // Ссылка на образ — только пока он есть в библиотеке (T-3.12.37)
  const images = useQuery({
    queryKey: ['library', 'images', 'list'],
    queryFn: () => api.listImages(),
    staleTime: 5_000,
  })
  const [selectedRef, setSelectedRef] = useState<string | null>(null)

  const errorBody: ErrorBody | null = builds.isError
    ? distributionErrorBody(builds.error)
    : null
  const dockerError =
    errorBody !== null && errorBody.code.startsWith('builder.')
      ? errorBody
      : null
  const rows = builds.data ?? []

  return (
    <section aria-label={t('builds.title')} className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-end gap-3">
        {dockerError === null ? (
          <Button
            variant="secondary"
            loading={builds.isFetching}
            onClick={() => void builds.refetch()}
          >
            {t('builds.refresh')}
          </Button>
        ) : null}
      </div>

      {dockerError !== null ? (
        <div className="flex flex-col items-start gap-3">
          <ApiErrorCard
            title={t('builds.dockerTitle')}
            error={dockerError}
            namespaces={['distribution']}
          />
          <p className="sbx-muted m-0 max-w-[70ch] text-md">
            {t('builds.dockerExplanation')}
          </p>
          <Button variant="secondary" size="sm" asChild>
            <Link to="/diagnostics">{t('builds.openDoctor')}</Link>
          </Button>
        </div>
      ) : builds.isPending ? (
        <LoadingState label={t('builds.loading')} />
      ) : builds.isError ? (
        <ErrorState error={builds.error} retry={() => void builds.refetch()} />
      ) : rows.length === 0 ? (
        <EmptyState
          title={t('builds.empty')}
          hint={t('builds.emptyHint')}
          action={
            <Button variant="secondary" asChild>
              <Link to="/images">{t('builds.emptyAction')}</Link>
            </Button>
          }
        />
      ) : (
        <div className="overflow-x-auto">
          <Table aria-label={t('builds.tableLabel')}>
            <TableHeader>
              <TableRow>
                <TableHead scope="col">{t('builds.columnImage')}</TableHead>
                <TableHead scope="col">{t('builds.columnStatus')}</TableHead>
                <TableHead scope="col">{t('builds.columnStarted')}</TableHead>
                <TableHead scope="col">{t('builds.columnDuration')}</TableHead>
                <TableHead scope="col">{t('builds.columnSteps')}</TableHead>
                <TableHead scope="col">{t('builds.columnActions')}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((record) => (
                <TableRow key={record.ref} data-build-ref={record.ref}>
                  <TableCell>
                    {record.image !== null ? (
                      images.data?.some(
                        (image) => image.id === record.image,
                      ) === true ? (
                        <Link
                          to="/images"
                          search={{ image: record.image }}
                          className="font-mono underline underline-offset-2 hover:text-fg-muted"
                        >
                          {record.image}
                        </Link>
                      ) : (
                        <span className="font-mono">{record.image}</span>
                      )
                    ) : (
                      <span className="sbx-mono">{record.name}</span>
                    )}
                  </TableCell>
                  <TableCell>
                    <StatusBadge
                      tone={STATUS_TONE[record.status]}
                      variant="pill"
                    >
                      {t(`builds.status.${record.status}`)}
                    </StatusBadge>
                  </TableCell>
                  <TableCell className="whitespace-nowrap">
                    {formatStart(record.startedAt, lang)}
                  </TableCell>
                  <TableCell className="sbx-mono whitespace-nowrap">
                    {formatDuration(record.durationSec, { lang })}
                  </TableCell>
                  <TableCell className="sbx-mono whitespace-nowrap">
                    {t('builds.steps', {
                      completed: formatNumber(record.stepsCompleted, { lang }),
                      total: formatNumber(record.stepsTotal, { lang }),
                      cached: formatNumber(record.stepsCached, { lang }),
                    })}
                  </TableCell>
                  <TableCell>
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={() => {
                        setSelectedRef(record.ref)
                      }}
                    >
                      {t('builds.open')}
                    </Button>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}

      {selectedRef !== null ? (
        <BuildRecordDialog
          key={selectedRef}
          recordRef={selectedRef}
          onClose={() => setSelectedRef(null)}
        />
      ) : null}
    </section>
  )
}
