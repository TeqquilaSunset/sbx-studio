// Список образов (T-2.2.2, T-3.12.21/37/15/22, FR-IMG-01, FR-GEN-07,
// SC-08): колонки «Образ», «Шаблон sbx», «Тар», «В хранилищах», «Состояние»
// и закреплённые действия строки; поиск по названию, идентификатору и
// инструментам, две независимые группы фильтров — «Состояние» (в адресе) и
// «Положение» — комбинируются. Состояние берётся из /images/states и итога
// последних проверок (imageListState). При недоступном источнике колонки
// показывают «неизвестно» с подсказкой, список остаётся на экране.

import { useMemo, useState } from 'react'
import { Link, useNavigate, useSearch } from '@tanstack/react-router'
import { useTranslation } from 'react-i18next'
import { useQuery, useQueryClient } from '@tanstack/react-query'

import { EmptyState, ErrorState, LoadingState } from '@/features/shell/states'
import { useEnvironment } from '@/features/shell/use-environment'
import { formatNumber } from '@/shared/lib/format'
import { ActionMenu, type ActionMenuItem } from '@/shared/ui/action-menu'
import { Button } from '@/shared/ui/button'
import { Input } from '@/shared/ui/input'
import { StatusBadge, type StatusTone } from '@/shared/ui/status-badge'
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
  lastValidateResult,
  loadImageListInfo,
  type ImageListInfo,
} from './image-list-info'
import { imageListState, type ImageListState } from './image-list-state'
import { useImageStates } from './use-image-states'

type StateFilter = 'all' | 'notBuilt' | 'outdated' | 'ready'
type PlacementFilter = 'all' | 'local' | 'stored'

const STATE_FILTERS: readonly StateFilter[] = [
  'all',
  'notBuilt',
  'outdated',
  'ready',
]
const PLACEMENT_FILTERS: readonly PlacementFilter[] = ['all', 'local', 'stored']

function parseStateFilter(value: unknown): StateFilter {
  return typeof value === 'string' &&
    (STATE_FILTERS as readonly string[]).includes(value)
    ? (value as StateFilter)
    : 'all'
}

function parsePlacementFilter(value: unknown): PlacementFilter {
  return typeof value === 'string' &&
    (PLACEMENT_FILTERS as readonly string[]).includes(value)
    ? (value as PlacementFilter)
    : 'all'
}

const STICKY_ACTIONS = 'sticky right-0 z-10 bg-surface'
const STICKY_ACTIONS_CELL =
  'sticky right-0 z-10 bg-surface focus-within:z-30 group-hover:bg-surface-2'

const STATE_TONES: Record<ImageListState, StatusTone> = {
  notBuilt: 'neutral',
  ready: 'success',
  outdated: 'warning',
  smokeFailed: 'danger',
  unknown: 'neutral',
}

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

export interface ImageListProps {
  onOpen: (id: string) => void
  onCreate: () => void
}

export function ImageList({ onOpen, onCreate }: ImageListProps) {
  const { t, i18n } = useTranslation('images')
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  const routeSearch = useSearch({ strict: false }) as Record<string, unknown>
  const stateFilter = parseStateFilter(routeSearch.state)
  const placementFilter = parsePlacementFilter(routeSearch.placement)
  const environment = useEnvironment()
  const list = useQuery({
    queryKey: imageListInfoKey,
    queryFn: loadImageListInfo,
  })
  const states = useImageStates()

  const [search, setSearch] = useState('')
  const [actionDialog, setActionDialog] = useState<{
    kind: 'duplicate' | 'rename' | 'delete'
    id: string
    title: string
  } | null>(null)

  const setFilters = (
    nextState: StateFilter,
    nextPlacement: PlacementFilter,
  ) => {
    const next: Record<string, unknown> = { ...routeSearch }
    if (nextState === 'all') delete next.state
    else next.state = nextState
    if (nextPlacement === 'all') delete next.placement
    else next.placement = nextPlacement
    void navigate({
      to: '/images',
      search: next as {
        image?: string
        build?: string
        tab?: string
        state?: string
        placement?: string
      },
      replace: true,
    })
  }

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
      if (stateFilter !== 'all') {
        const state = states.data?.find((item) => item.id === row.id) ?? null
        if (imageListState(row, state) !== stateFilter) return false
      }
      if (placementFilter === 'local') {
        const hasTemplate =
          row.templateKnown && !sbxUnavailable && row.template !== null
        const hasTar = row.tarKnown && row.tar !== null
        if (!hasTemplate && !hasTar) return false
      }
      if (placementFilter === 'stored' && (row.publication?.count ?? 0) <= 0) {
        return false
      }
      return true
    })
  }, [rows, search, stateFilter, placementFilter, sbxUnavailable, states.data])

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
    setFilters('all', 'all')
  }

  const stateLabels: Record<ImageListState, string> = {
    notBuilt: t('list.state.notBuilt'),
    ready: t('list.state.ready'),
    outdated: t('list.state.outdated'),
    smokeFailed: t('list.state.smokeFailed'),
    unknown: t('list.state.unknown'),
  }

  const stateOptions: { value: StateFilter; label: string }[] = [
    { value: 'all', label: t('list.filter.all') },
    { value: 'notBuilt', label: t('list.filter.notBuilt') },
    { value: 'outdated', label: t('list.filter.outdated') },
    { value: 'ready', label: t('list.filter.ready') },
  ]
  const placementOptions: { value: PlacementFilter; label: string }[] = [
    { value: 'all', label: t('list.filter.all') },
    { value: 'local', label: t('list.filter.local') },
    { value: 'stored', label: t('list.filter.stored') },
  ]

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-start gap-x-6 gap-y-3">
        <Input
          type="search"
          className="max-w-[18rem]"
          aria-label={t('list.searchLabel')}
          placeholder={t('list.searchPlaceholder')}
          value={search}
          onChange={(event) => setSearch(event.target.value)}
        />
        <div className="flex flex-col gap-1">
          <span className="text-sm text-fg-muted">
            {t('list.filter.stateLabel')}
          </span>
          <div
            className="flex flex-wrap items-center gap-1.5"
            role="group"
            aria-label={t('list.filter.stateLabel')}
          >
            {stateOptions.map((option) => {
              const unavailable = option.value !== 'all' && states.isError
              const active = stateFilter === option.value
              return (
                <Button
                  key={option.value}
                  variant={active ? 'primary' : 'secondary'}
                  size="sm"
                  aria-pressed={active}
                  disabled={unavailable}
                  title={
                    unavailable ? t('list.filter.statesUnknown') : undefined
                  }
                  aria-description={
                    unavailable ? t('list.filter.statesUnknown') : undefined
                  }
                  onClick={() => setFilters(option.value, placementFilter)}
                >
                  {option.label}
                </Button>
              )
            })}
          </div>
        </div>
        <div className="flex flex-col gap-1">
          <span className="text-sm text-fg-muted">
            {t('list.filter.placementLabel')}
          </span>
          <div
            className="flex flex-wrap items-center gap-1.5"
            role="group"
            aria-label={t('list.filter.placementLabel')}
          >
            {placementOptions.map((option) => {
              const active = placementFilter === option.value
              return (
                <Button
                  key={option.value}
                  variant={active ? 'primary' : 'secondary'}
                  size="sm"
                  aria-pressed={active}
                  onClick={() => setFilters(stateFilter, option.value)}
                >
                  {option.label}
                </Button>
              )
            })}
          </div>
        </div>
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
                <TableHead scope="col">{t('list.columnTemplate')}</TableHead>
                <TableHead scope="col">{t('list.columnTar')}</TableHead>
                <TableHead scope="col">{t('list.columnStores')}</TableHead>
                <TableHead scope="col">{t('list.columnState')}</TableHead>
                <TableHead scope="col" className={STICKY_ACTIONS}>
                  <span className="sr-only">{t('list.columnActions')}</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {filtered.map((row) => {
                const imageState = stateOf(row.id)
                const status = imageListState(row, imageState)
                const hasTemplate = templateKnown(row)
                const templatePresent = hasTemplate && row.template !== null
                const tarPresent = row.tarKnown && row.tar !== null
                const hasSandboxes = sandboxesKnown(row)
                const stores = row.publication?.stores.join(', ') ?? ''
                const validation = lastValidateResult(queryClient, row.id)
                const validationFailed = validation !== null && !validation.ok
                const actionItems: ActionMenuItem[] = [
                  {
                    id: 'duplicate',
                    label: t('actions.duplicate.menu'),
                    onSelect: () =>
                      setActionDialog({
                        kind: 'duplicate',
                        id: row.id,
                        title: row.title,
                      }),
                  },
                  {
                    id: 'rename',
                    label: t('actions.rename.menu'),
                    onSelect: () =>
                      setActionDialog({
                        kind: 'rename',
                        id: row.id,
                        title: row.title,
                      }),
                  },
                  {
                    id: 'delete',
                    label: t('actions.delete.menu'),
                    destructive: true,
                    onSelect: () =>
                      setActionDialog({
                        kind: 'delete',
                        id: row.id,
                        title: row.title,
                      }),
                  },
                ]
                const stateBadge = (
                  <StatusBadge tone={STATE_TONES[status]} variant="pill">
                    {stateLabels[status]}
                  </StatusBadge>
                )
                const outdatedTitle =
                  status === 'outdated'
                    ? imageState !== null && imageState.changedInputs.length > 0
                      ? t('list.outdatedHint', {
                          inputs: imageState.changedInputs.join(', '),
                        })
                      : t('list.outdatedHintEmpty')
                    : null
                return (
                  <TableRow
                    key={row.id}
                    data-image-id={row.id}
                    className="group cursor-pointer"
                    onClick={(event) => {
                      const target = event.target as HTMLElement
                      if (target.closest('a,button,input,label')) return
                      onOpen(row.id)
                    }}
                  >
                    <TableCell>
                      <div className="flex max-w-[13rem] flex-col gap-0.5">
                        <span
                          className="truncate font-medium"
                          title={row.title}
                        >
                          {row.title}
                        </span>
                        <span className="flex flex-wrap items-center gap-x-1 text-sm text-fg-muted">
                          <span
                            className="sbx-mono"
                            title={`${row.id}:${row.version}`}
                          >
                            {row.id}:{row.version}
                          </span>
                          <span aria-hidden="true">·</span>
                          <span>{row.agent}</span>
                          <span aria-hidden="true">·</span>
                          <span>
                            {t('list.toolsCount', {
                              count: formatNumber(row.tools.length, { lang }),
                            })}
                          </span>
                        </span>
                      </div>
                    </TableCell>
                    <TableCell>
                      {!hasTemplate ? (
                        <UnknownCell hint={t('list.unknownTemplateHint')} />
                      ) : (
                        <div className="flex flex-col items-start gap-1">
                          {templatePresent ? (
                            <StatusBadge tone="success" variant="pill">
                              {t('list.templatePresent')}
                            </StatusBadge>
                          ) : (
                            <StatusBadge tone="neutral" variant="pill">
                              {t('list.templateAbsent')}
                            </StatusBadge>
                          )}
                          <Link
                            to="/images"
                            search={{ image: row.id, tab: 'templateTar' }}
                            className="whitespace-nowrap text-sm underline underline-offset-2 hover:text-fg-muted"
                          >
                            {t('list.distributionLink')}
                          </Link>
                        </div>
                      )}
                    </TableCell>
                    <TableCell>
                      {!row.tarKnown ? (
                        <UnknownCell hint={t('list.unknownTarHint')} />
                      ) : (
                        <div className="flex flex-col items-start gap-1">
                          {tarPresent ? (
                            <StatusBadge tone="success" variant="pill">
                              {t('list.tarPresent')}
                            </StatusBadge>
                          ) : (
                            <StatusBadge tone="neutral" variant="pill">
                              {t('list.tarAbsent')}
                            </StatusBadge>
                          )}
                          <Link
                            to="/images"
                            search={{ image: row.id, tab: 'templateTar' }}
                            className="whitespace-nowrap text-sm underline underline-offset-2 hover:text-fg-muted"
                          >
                            {t('list.distributionLink')}
                          </Link>
                        </div>
                      )}
                    </TableCell>
                    <TableCell>
                      {row.publication === null ? (
                        <span className="text-fg-muted">—</span>
                      ) : (
                        <div className="flex max-w-[9rem] flex-col items-start gap-1">
                          <span
                            className="min-w-0 max-w-full truncate"
                            title={t('list.publicationPublishedHint', {
                              stores,
                            })}
                          >
                            <span aria-hidden="true">{stores}</span>
                            <span className="sr-only">
                              {t('list.publicationPublishedHint', { stores })}
                            </span>
                          </span>
                          {row.publication.stale ? (
                            <span
                              className="inline-flex"
                              title={t('list.publicationStaleHint', {
                                stores,
                              })}
                            >
                              <StatusBadge tone="warning" variant="pill">
                                {t('list.publicationStale')}
                              </StatusBadge>
                              <span className="sr-only">
                                {t('list.publicationStaleHint', { stores })}
                              </span>
                            </span>
                          ) : null}
                        </div>
                      )}
                    </TableCell>
                    <TableCell>
                      <div className="flex flex-col items-start gap-0.5">
                        {outdatedTitle !== null ? (
                          <span className="inline-flex" title={outdatedTitle}>
                            {stateBadge}
                            <span className="sr-only">{outdatedTitle}</span>
                          </span>
                        ) : (
                          stateBadge
                        )}
                        <span className="flex flex-wrap items-center gap-x-1 text-sm text-fg-muted">
                          {validationFailed ? (
                            <>
                              <span className="font-medium text-danger">
                                {t('list.validationFailed')}
                              </span>
                              <span aria-hidden="true">·</span>
                            </>
                          ) : null}
                          {row.checksKnown ? (
                            row.checks === null ? (
                              <span>{t('list.checksNever')}</span>
                            ) : (
                              <span>
                                {t('list.checksSummary', {
                                  passed: formatNumber(row.checks.passed, {
                                    lang,
                                  }),
                                  total: formatNumber(
                                    row.checks.passed +
                                      row.checks.failed +
                                      row.checks.skipped,
                                    { lang },
                                  ),
                                })}
                              </span>
                            )
                          ) : (
                            <span title={t('list.unknownChecksHint')}>
                              {t('list.unknown')}
                              <span className="sr-only">
                                {' '}
                                {t('list.unknownChecksHint')}
                              </span>
                            </span>
                          )}
                          <span aria-hidden="true">·</span>
                          {hasSandboxes ? (
                            <span>
                              {t('list.sandboxesCount', {
                                count: row.sandboxes,
                              })}
                            </span>
                          ) : (
                            <span title={t('list.unknownSandboxesHint')}>
                              {t('list.unknown')}
                              <span className="sr-only">
                                {' '}
                                {t('list.unknownSandboxesHint')}
                              </span>
                            </span>
                          )}
                        </span>
                      </div>
                    </TableCell>
                    <TableCell className={STICKY_ACTIONS_CELL}>
                      <div className="flex items-center gap-1">
                        <Button
                          variant="secondary"
                          size="sm"
                          onClick={() => onOpen(row.id)}
                        >
                          {t('list.open')}
                        </Button>
                        {status === 'notBuilt' || status === 'outdated' ? (
                          <Button variant="secondary" size="sm" asChild>
                            <Link
                              to="/images"
                              search={{ image: row.id, build: '1' }}
                            >
                              {t('list.build')}
                            </Link>
                          </Button>
                        ) : null}
                        <ActionMenu
                          compact
                          label={t('list.actionsAria', { title: row.title })}
                          items={actionItems}
                          align="end"
                        />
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
