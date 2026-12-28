// Эффективный список разрешённых хостов образа (T-2.6.1, FR-NET-01):
// сворачиваемый блок на вкладке «Сеть» редактора образа. Хост и источник
// каждой строки, поиск по хосту и ссылке источника.

import { ChevronDown, ChevronRight } from 'lucide-react'
import { useId, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { formatNumber } from '@/shared/lib/format'
import { useLocale } from '@/shared/lib/language'
import { Input } from '@/shared/ui/input'
import { StatusBadge } from '@/shared/ui/status-badge'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/shared/ui/table'

import type { HostEntry, HostSource } from '@/shared/api/domains/network-rules'
import { ApiErrorCard, errorBodyOf } from './ApiErrorCard'
import { useImageHosts } from './use-network'

export interface EffectiveHostsProps {
  /** Имя файла образа; у нового образа запроса нет */
  imageId?: string
}

function sourceTone(source: HostSource) {
  if (source === 'group') return 'success' as const
  if (source === 'hostService') return 'warning' as const
  return 'neutral' as const
}

export function EffectiveHosts({ imageId }: EffectiveHostsProps) {
  const { t } = useTranslation('network')
  const locale = useLocale()
  const [open, setOpen] = useState(false)
  const [search, setSearch] = useState('')
  const panelId = useId()
  const hosts = useImageHosts(imageId, open)

  const entries = useMemo(() => hosts.data ?? [], [hosts.data])
  const filtered = useMemo(() => {
    const needle = search.trim().toLowerCase()
    if (needle === '') return entries
    return entries.filter(
      (entry) =>
        entry.host.toLowerCase().includes(needle) ||
        entry.ref.toLowerCase().includes(needle) ||
        entry.source.toLowerCase().includes(needle) ||
        t(`effective.source.${entry.source}`).toLowerCase().includes(needle),
    )
  }, [entries, search, t])

  const sourceLabel = (entry: HostEntry) =>
    t(`effective.source.${entry.source}`)

  const count = formatNumber(entries.length, { lang: locale, grouping: false })

  return (
    <section className="flex flex-col gap-2 rounded-sm border border-border px-3 py-2">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => setOpen((value) => !value)}
        className="inline-flex cursor-pointer items-center gap-1.5 self-start border-0 bg-transparent p-0 text-left font-medium text-fg"
      >
        {open ? (
          <ChevronDown aria-hidden className="size-4" />
        ) : (
          <ChevronRight aria-hidden className="size-4" />
        )}
        <span>{t('effective.title')}</span>
        {hosts.isSuccess ? (
          <span className="sbx-muted text-sm">({count})</span>
        ) : null}
      </button>
      {open ? (
        <div id={panelId} className="flex flex-col gap-3">
          {imageId === undefined ? (
            <p className="sbx-muted m-0 text-md">
              {t('effective.newImageHint')}
            </p>
          ) : (
            <>
              <Input
                aria-label={t('effective.searchLabel')}
                placeholder={t('effective.searchPlaceholder')}
                value={search}
                onChange={(event) => setSearch(event.target.value)}
              />
              {hosts.isPending ? (
                <p className="sbx-muted m-0 text-md">
                  {t('effective.loading')}
                </p>
              ) : null}
              {hosts.isError ? (
                <ApiErrorCard
                  title={t('effective.loadFailed')}
                  error={errorBodyOf(hosts.error)}
                  namespaces={['network']}
                  onRetry={() => void hosts.refetch()}
                  showDiagnostics
                />
              ) : null}
              {hosts.isSuccess && entries.length === 0 ? (
                <p className="sbx-muted m-0 text-md">{t('effective.empty')}</p>
              ) : null}
              {hosts.isSuccess &&
              entries.length > 0 &&
              filtered.length === 0 ? (
                <p className="sbx-muted m-0 text-md">
                  {t('effective.noMatches')}
                </p>
              ) : null}
              {filtered.length > 0 ? (
                <Table aria-label={t('effective.title')} dense>
                  <TableHeader>
                    <TableRow>
                      <TableHead scope="col">
                        {t('effective.columnHost')}
                      </TableHead>
                      <TableHead scope="col">
                        {t('effective.columnSource')}
                      </TableHead>
                      <TableHead scope="col">
                        {t('effective.columnRef')}
                      </TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {filtered.map((entry) => (
                      <TableRow
                        key={`${entry.host}-${entry.source}-${entry.ref}`}
                      >
                        <TableCell className="font-mono">
                          {entry.host}
                        </TableCell>
                        <TableCell>
                          <StatusBadge
                            tone={sourceTone(entry.source)}
                            variant="pill"
                          >
                            {sourceLabel(entry)}
                          </StatusBadge>
                        </TableCell>
                        <TableCell className="sbx-mono sbx-muted text-sm">
                          {entry.ref}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              ) : null}
            </>
          )}
        </div>
      ) : null}
    </section>
  )
}
