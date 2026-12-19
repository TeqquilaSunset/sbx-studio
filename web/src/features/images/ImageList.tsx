// Список образов (T-2.2.2, FR-IMG-01, FR-GEN-07): название, версия, агент,
// инструменты, шаблон, тар, последние проверки, валидность и песочницы;
// поиск по названию, идентификатору и инструментам, фильтры по шаблону и
// проваленным проверкам. Открытие строки — редактор. При недоступном
// источнике (нет sbx, демон не отвечает) колонки состояния показывают
// «неизвестно» с подсказкой, список остаётся на экране.

import { useMemo, useState } from 'react'
import { Link } from '@tanstack/react-router'
import { useTranslation } from 'react-i18next'
import { useQuery, useQueryClient } from '@tanstack/react-query'

import { EmptyState, ErrorState, LoadingState } from '@/features/shell/states'
import { useEnvironment } from '@/features/shell/use-environment'
import { formatDateTime, formatNumber } from '@/shared/lib/format'
import { Button } from '@/shared/ui/button'
import { Checkbox } from '@/shared/ui/checkbox'
import { Input } from '@/shared/ui/input'
import { Radio } from '@/shared/ui/radio'
import { StatusBadge } from '@/shared/ui/status-badge'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/shared/ui/table'

import {
  DeleteImageDialog,
  DuplicateImageDialog,
  RenameImageDialog,
} from './ImageActions'
import {
  imageListInfoKey,
  loadImageListInfo,
  lastValidateResult,
  type ImageListInfo,
} from './image-list-info'
import { useImageStates } from './use-image-states'

type TemplateFilter = 'all' | 'has' | 'none'

function UnknownCell({ hint }: { hint: string }) {
  const { t } = useTranslation('images')
  return (
    <span
      className="text-fg-muted"
      title={hint}
      aria-label={`${t('list.unknown')}: ${hint}`}
    >
      {t('list.unknown')}
    </span>
  )
}

function formatBuiltAt(builtAt: string, lang: string): string {
  const date = new Date(builtAt)
  return Number.isNaN(date.getTime()) ? builtAt : formatDateTime(date, { lang })
}

export interface ImageListProps {
  onOpen: (id: string) => void
  onCreate: () => void
}

export function ImageList({ onOpen, onCreate }: ImageListProps) {
  const { t, i18n } = useTranslation('images')
  const queryClient = useQueryClient()
  const environment = useEnvironment()
  const list = useQuery({
    queryKey: imageListInfoKey,
    queryFn: loadImageListInfo,
  })
  const states = useImageStates()

  const [search, setSearch] = useState('')
  const [templateFilter, setTemplateFilter] = useState<TemplateFilter>('all')
  const [failedOnly, setFailedOnly] = useState(false)
  const [actionDialog, setActionDialog] = useState<{
    kind: 'duplicate' | 'rename' | 'delete'
    id: string
    title: string
  } | null>(null)

  const stateOf = (id: string) =>
    states.data?.find((state) => state.id === id) ?? null

  const lang = i18n.language
  const rows = useMemo(() => list.data ?? [], [list.data])
  // Без sbx и при остановленном демоне шаблоны и песочницы неизвестны,
  // даже если заглушка или кеш отдали прежние записи.
  const sbxUnavailable =
    environment.kind === 'no_sbx' || environment.kind === 'daemon_down'

  const templateKnown = (row: ImageListInfo): boolean =>
    row.templateKnown && !sbxUnavailable
  const sandboxesKnown = (row: ImageListInfo): boolean =>
    row.sandboxesKnown && !sbxUnavailable

  const filtered = useMemo(() => {
    const needle = search.trim().toLowerCase()
    return rows.filter((row) => {
      if (needle !== '') {
        const haystack = [row.title, row.id, ...row.tools]
          .join(' ')
          .toLowerCase()
        if (!haystack.includes(needle)) return false
      }
      const known = row.templateKnown && !sbxUnavailable
      if (templateFilter === 'has') {
        if (!known || row.template === null) return false
      }
      if (templateFilter === 'none') {
        if (!known || row.template !== null) return false
      }
      if (
        failedOnly &&
        !(row.checksKnown && row.checks !== null && row.checks.failed > 0)
      ) {
        return false
      }
      return true
    })
  }, [rows, search, templateFilter, failedOnly, sbxUnavailable])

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

  const resetFilters = () => {
    setSearch('')
    setTemplateFilter('all')
    setFailedOnly(false)
  }

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-x-6 gap-y-3">
        <Input
          type="search"
          className="max-w-[18rem]"
          aria-label={t('list.searchLabel')}
          placeholder={t('list.searchPlaceholder')}
          value={search}
          onChange={(event) => setSearch(event.target.value)}
        />
        <div
          className="flex flex-wrap items-center gap-3"
          role="group"
          aria-label={t('list.filterTemplateLabel')}
        >
          <Radio
            name="image-template-filter"
            label={t('list.filterAll')}
            inputProps={{
              value: 'all',
              checked: templateFilter === 'all',
              onChange: () => setTemplateFilter('all'),
            }}
          />
          <Radio
            name="image-template-filter"
            label={t('list.filterHasTemplate')}
            inputProps={{
              value: 'has',
              checked: templateFilter === 'has',
              onChange: () => setTemplateFilter('has'),
            }}
          />
          <Radio
            name="image-template-filter"
            label={t('list.filterNoTemplate')}
            inputProps={{
              value: 'none',
              checked: templateFilter === 'none',
              onChange: () => setTemplateFilter('none'),
            }}
          />
        </div>
        <Checkbox
          label={t('list.filterFailed')}
          inputProps={{
            checked: failedOnly,
            onChange: (event) => setFailedOnly(event.target.checked),
          }}
        />
      </div>

      {filtered.length === 0 ? (
        <EmptyState
          title={t('list.filterEmpty')}
          hint={t('list.filterEmptyHint')}
          action={
            <Button variant="secondary" onClick={resetFilters}>
              {t('list.clearFilters')}
            </Button>
          }
        />
      ) : (
        <div className="overflow-x-auto">
          <Table aria-label={t('title')}>
            <TableHeader>
              <TableRow>
                <TableHead scope="col">{t('list.columnName')}</TableHead>
                <TableHead scope="col">{t('list.columnVersion')}</TableHead>
                <TableHead scope="col">{t('list.columnAgent')}</TableHead>
                <TableHead scope="col">{t('list.columnTools')}</TableHead>
                <TableHead scope="col">{t('list.columnTemplate')}</TableHead>
                <TableHead scope="col">{t('list.columnTar')}</TableHead>
                <TableHead scope="col">{t('list.columnChecks')}</TableHead>
                <TableHead scope="col">{t('list.columnValidity')}</TableHead>
                <TableHead scope="col">{t('list.columnSandboxes')}</TableHead>
                <TableHead scope="col">
                  <span className="sr-only">{t('list.columnActions')}</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {filtered.map((row) => {
                const validate = lastValidateResult(queryClient, row.id)
                const hasTemplate = templateKnown(row)
                const hasSandboxes = sandboxesKnown(row)
                const imageState = stateOf(row.id)
                return (
                  <TableRow
                    key={row.id}
                    data-image-id={row.id}
                    className="cursor-pointer"
                    onClick={(event) => {
                      const target = event.target as HTMLElement
                      if (target.closest('a,button,input,label')) return
                      onOpen(row.id)
                    }}
                  >
                    <TableCell>
                      <span className="font-medium">{row.title}</span>
                      <span className="sbx-mono sbx-muted ml-2 text-base">
                        {row.id}
                      </span>
                      {imageState?.outdated ? (
                        <span
                          className="ml-2 inline-flex align-middle"
                          title={
                            imageState.changedInputs.length > 0
                              ? t('list.outdatedHint', {
                                  inputs: imageState.changedInputs.join(', '),
                                })
                              : t('list.outdatedHintEmpty')
                          }
                        >
                          <StatusBadge tone="warning" variant="pill">
                            {t('list.outdated')}
                          </StatusBadge>
                        </span>
                      ) : null}
                      {row.publication !== null ? (
                        <span
                          className="ml-2 inline-flex align-middle"
                          title={
                            row.publication.stale
                              ? t('list.publicationStaleHint', {
                                  stores: row.publication.stores.join(', '),
                                })
                              : t('list.publicationPublishedHint', {
                                  stores: row.publication.stores.join(', '),
                                })
                          }
                        >
                          {row.publication.stale ? (
                            <StatusBadge tone="warning" variant="pill">
                              {t('list.publicationStale')}
                            </StatusBadge>
                          ) : (
                            <StatusBadge tone="success" variant="pill">
                              {t('list.publicationPublished')}
                            </StatusBadge>
                          )}
                        </span>
                      ) : null}
                    </TableCell>
                    <TableCell className="sbx-mono whitespace-nowrap">
                      {row.version}
                    </TableCell>
                    <TableCell className="whitespace-nowrap">
                      {row.agent}
                    </TableCell>
                    <TableCell>
                      {row.tools.length === 0 ? (
                        '—'
                      ) : (
                        <span>
                          <span className="sbx-mono">
                            {formatNumber(row.tools.length, { lang })}
                          </span>{' '}
                          {row.tools.join(', ')}
                        </span>
                      )}
                    </TableCell>
                    <TableCell>
                      {!hasTemplate ? (
                        <UnknownCell hint={t('list.unknownTemplateHint')} />
                      ) : row.template !== null ? (
                        <div className="flex flex-col gap-0.5">
                          <div className="flex items-center gap-2">
                            <StatusBadge tone="success" variant="pill">
                              {t('list.templatePresent')}
                            </StatusBadge>
                            <Link
                              to="/distribution/tars"
                              className="text-sm underline underline-offset-2 hover:text-fg-muted"
                            >
                              {t('list.distributionLink')}
                            </Link>
                          </div>
                          <span className="sbx-mono sbx-muted text-base">
                            {row.template}
                          </span>
                        </div>
                      ) : (
                        <div className="flex items-center gap-2">
                          <StatusBadge tone="neutral" variant="pill">
                            {t('list.templateAbsent')}
                          </StatusBadge>
                          <Link
                            to="/distribution/tars"
                            className="text-sm underline underline-offset-2 hover:text-fg-muted"
                          >
                            {t('list.distributionLink')}
                          </Link>
                        </div>
                      )}
                    </TableCell>
                    <TableCell>
                      {!row.tarKnown ? (
                        <UnknownCell hint={t('list.unknownTarHint')} />
                      ) : row.tar !== null ? (
                        <div className="flex flex-col gap-0.5">
                          <StatusBadge tone="success" variant="pill">
                            {t('list.tarPresent')}
                          </StatusBadge>
                          <span className="sbx-mono sbx-muted text-base">
                            {row.tar}
                          </span>
                        </div>
                      ) : (
                        <StatusBadge tone="neutral" variant="pill">
                          {t('list.tarAbsent')}
                        </StatusBadge>
                      )}
                    </TableCell>
                    <TableCell>
                      {!row.checksKnown ? (
                        <UnknownCell hint={t('list.unknownChecksHint')} />
                      ) : row.checks === null ? (
                        <span className="text-fg-muted">
                          {t('list.checksNever')}
                        </span>
                      ) : (
                        <div className="flex flex-col gap-0.5 whitespace-nowrap">
                          <span
                            className={
                              row.checks.failed > 0 ? 'text-danger' : undefined
                            }
                          >
                            {t('list.checksSummary', {
                              passed: row.checks.passed,
                              failed: row.checks.failed,
                            })}
                          </span>
                          <span className="sbx-muted text-sm">
                            {formatBuiltAt(row.checks.builtAt, lang)}
                          </span>
                        </div>
                      )}
                    </TableCell>
                    <TableCell>
                      {validate === null ? (
                        <span className="text-fg-muted">
                          {t('list.notChecked')}
                        </span>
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
                      {!hasSandboxes ? (
                        <UnknownCell hint={t('list.unknownSandboxesHint')} />
                      ) : (
                        formatNumber(row.sandboxes, { lang })
                      )}
                    </TableCell>
                    <TableCell>
                      <div className="flex flex-wrap items-center gap-1">
                        <Button
                          variant="secondary"
                          size="sm"
                          onClick={() => onOpen(row.id)}
                        >
                          {t('list.open')}
                        </Button>
                        <Button
                          variant="secondary"
                          size="sm"
                          onClick={() =>
                            setActionDialog({
                              kind: 'duplicate',
                              id: row.id,
                              title: row.title,
                            })
                          }
                        >
                          {t('actions.duplicate.button')}
                        </Button>
                        <Button
                          variant="secondary"
                          size="sm"
                          onClick={() =>
                            setActionDialog({
                              kind: 'rename',
                              id: row.id,
                              title: row.title,
                            })
                          }
                        >
                          {t('actions.rename.button')}
                        </Button>
                        <Button
                          variant="destructive"
                          size="sm"
                          onClick={() =>
                            setActionDialog({
                              kind: 'delete',
                              id: row.id,
                              title: row.title,
                            })
                          }
                        >
                          {t('actions.delete.button')}
                        </Button>
                      </div>
                    </TableCell>
                  </TableRow>
                )
              })}
            </TableBody>
          </Table>
        </div>
      )}
      {actionDialog?.kind === 'duplicate' ? (
        <DuplicateImageDialog
          open
          onClose={() => setActionDialog(null)}
          imageId={actionDialog.id}
          initialTitle={actionDialog.title}
        />
      ) : null}
      {actionDialog?.kind === 'rename' ? (
        <RenameImageDialog
          open
          onClose={() => setActionDialog(null)}
          imageId={actionDialog.id}
        />
      ) : null}
      {actionDialog?.kind === 'delete' ? (
        <DeleteImageDialog
          open
          onClose={() => setActionDialog(null)}
          imageId={actionDialog.id}
          state={stateOf(actionDialog.id) ?? undefined}
        />
      ) : null}
    </div>
  )
}
