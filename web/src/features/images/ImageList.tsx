// Список образов (T-1.8.3, FR-IMG-01): название, версия, агент, инструменты
// и состояние последней проверки (в рамках сеанса). Открытие строки — редактор.

import { useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import { useQuery, useQueryClient } from '@tanstack/react-query'

import { EmptyState, ErrorState, LoadingState } from '@/features/shell/states'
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

import { loadImageListInfo, lastValidateResult } from './image-list-info'

export interface ImageListProps {
  onOpen: (id: string) => void
  onCreate: () => void
}

export function ImageList({ onOpen, onCreate }: ImageListProps) {
  const { t } = useTranslation('images')
  const queryClient = useQueryClient()
  const list = useQuery({
    queryKey: ['library', 'images', 'list'],
    queryFn: loadImageListInfo,
  })

  const rows = useMemo(() => list.data ?? [], [list.data])

  if (list.isPending) {
    return <LoadingState label={t('list.loading')} />
  }
  if (list.isError) {
    return <ErrorState error={list.error} retry={() => void list.refetch()} />
  }
  if (rows.length === 0) {
    return (
      <EmptyState
        title={t('list.empty')}
        hint={t('list.emptyHint')}
        action={
          <Button variant="secondary" onClick={onCreate}>
            {t('list.create')}
          </Button>
        }
      />
    )
  }

  return (
    <Table aria-label={t('title')}>
      <TableHeader>
        <TableRow>
          <TableHead scope="col">{t('list.columnName')}</TableHead>
          <TableHead scope="col">{t('list.columnVersion')}</TableHead>
          <TableHead scope="col">{t('list.columnAgent')}</TableHead>
          <TableHead scope="col">{t('list.columnTools')}</TableHead>
          <TableHead scope="col">{t('list.columnChecks')}</TableHead>
          <TableHead scope="col">
            <span className="sr-only">{t('list.columnActions')}</span>
          </TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map((row) => {
          const validate = lastValidateResult(queryClient, row.id)
          return (
            <TableRow key={row.id}>
              <TableCell>
                <span className="font-medium">{row.title}</span>
                <span className="sbx-mono sbx-muted ml-2 text-base">
                  {row.id}
                </span>
              </TableCell>
              <TableCell className="sbx-mono whitespace-nowrap">
                {row.version}
              </TableCell>
              <TableCell className="whitespace-nowrap">{row.agent}</TableCell>
              <TableCell>{row.tools.join(', ')}</TableCell>
              <TableCell>
                {validate === null ? (
                  <span className="text-fg-muted">—</span>
                ) : validate.ok ? (
                  <StatusBadge tone="success" variant="pill">
                    {t('list.checked')}
                  </StatusBadge>
                ) : (
                  <StatusBadge tone="danger" variant="pill">
                    {t('list.checkFailed')}
                  </StatusBadge>
                )}
              </TableCell>
              <TableCell>
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => onOpen(row.id)}
                >
                  {t('list.open')}
                </Button>
              </TableCell>
            </TableRow>
          )
        })}
      </TableBody>
    </Table>
  )
}
