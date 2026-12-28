// Список сетевых групп (T-1.8.2): название, число хостов, пометка
// «используется образами», время изменения. Открытие строки — редактор.

import { useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import { useQuery } from '@tanstack/react-query'

import { LibraryBrokenWarning } from '@/features/library/LibraryBrokenWarning'
import { EmptyState, ErrorState, LoadingState } from '@/features/shell/states'
import { formatDate, formatNumber } from '@/shared/lib/format'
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

import { loadGroupListInfo } from './api'

export interface GroupListProps {
  onOpen: (id: string) => void
  onCreate: () => void
}

export function GroupList({ onOpen, onCreate }: GroupListProps) {
  const { t, i18n } = useTranslation('network')
  const list = useQuery({
    queryKey: ['library', 'network', 'list'],
    queryFn: loadGroupListInfo,
  })

  const lang = i18n.language
  const rows = useMemo(() => list.data ?? [], [list.data])

  if (list.isPending) {
    return <LoadingState label={t('list.loading')} />
  }
  if (list.isError) {
    return <ErrorState error={list.error} retry={() => void list.refetch()} />
  }
  if (rows.length === 0) {
    return (
      <>
        <LibraryBrokenWarning />
        <EmptyState
          title={t('list.empty')}
          hint={t('list.emptyHint')}
          action={
            <Button variant="secondary" onClick={onCreate}>
              {t('list.create')}
            </Button>
          }
        />
      </>
    )
  }

  return (
    <>
      <LibraryBrokenWarning />
      <Table aria-label={t('title')}>
        <TableHeader>
          <TableRow>
            <TableHead scope="col">{t('list.columnName')}</TableHead>
            <TableHead scope="col">{t('list.columnHosts')}</TableHead>
            <TableHead scope="col">{t('list.columnUsage')}</TableHead>
            <TableHead scope="col">{t('list.columnModified')}</TableHead>
            <TableHead scope="col">
              <span className="sr-only">{t('list.columnActions')}</span>
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((row) => (
            <TableRow key={row.summary.id}>
              <TableCell>
                <span className="font-medium">{row.summary.title}</span>
                <span className="sbx-mono sbx-muted ml-2 text-base">
                  {row.summary.id}
                </span>
              </TableCell>
              <TableCell>
                {formatNumber(row.hostCount, { lang, grouping: false })}
              </TableCell>
              <TableCell>
                {row.usedByImages.length > 0 ? (
                  <StatusBadge tone="success" variant="pill">
                    {t('list.usedByImages', {
                      count: row.usedByImages.length,
                      images: row.usedByImages.join(', '),
                    })}
                  </StatusBadge>
                ) : (
                  <StatusBadge tone="neutral" variant="pill">
                    {t('list.notUsed')}
                  </StatusBadge>
                )}
              </TableCell>
              <TableCell className="whitespace-nowrap">
                {formatDate(new Date(row.summary.modifiedAt), { lang })}
              </TableCell>
              <TableCell>
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => onOpen(row.summary.id)}
                >
                  {t('list.open')}
                </Button>
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </>
  )
}
