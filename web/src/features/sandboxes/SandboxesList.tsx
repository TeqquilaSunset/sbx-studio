// Список песочниц (SC-05, T-2.5.2, T-2.5.9, FR-SBX-01, FR-SBX-11, FR-GEN-07):
// колонки имени, агента, состояния, образа или шаблона (сопоставление с
// библиотекой по шаблонам), портов, числа рабочих папок, ресурсов, дат
// создания и использования и закреплённых действий (T-3.12.22); фильтры
// состояния, агента и поиск по имени. Строка открывает карточку; действия —
// по классам опасности (SandboxActions). Выбор строк (T-3.12.17) — только у
// остановленных не системных песочниц без рабочих папок; «Удалить выбранные»
// спрашивает одно подтверждение и удаляет по одной. Список песочниц живёт по
// событиям sandbox.updated; в демо действия и выбор скрыты с пояснением над
// таблицей.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { MouseEvent as ReactMouseEvent, ReactNode } from 'react'
import { Link, useNavigate } from '@tanstack/react-router'
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'

import type { SandboxSummary } from '@/shared/api/domains/sandboxes'
import type { ErrorBody, Operation } from '@/shared/api/contracts'
import { useSystemStatus } from '@/shared/api/queries'
import { useTemplates } from '@/features/distribution/use-distribution'
import { StatusChip } from '@/features/operations/status'
import { messageText } from '@/features/shell/message-text'
import { EnvironmentNotice } from '@/features/shell/EnvironmentNotice'
import {
  EmptyState,
  ErrorCard,
  LoadingState,
  Skeleton,
} from '@/features/shell/states'
import { useEnvironment } from '@/features/shell/use-environment'
import { cn } from '@/shared/lib/cn'
import {
  formatDate,
  formatDateTime,
  formatNumber,
  formatSize,
} from '@/shared/lib/format'
import { useLocale } from '@/shared/lib/language'
import { Button } from '@/shared/ui/button'
import { ConfirmDialog } from '@/shared/ui/confirm-dialog'
import { Field } from '@/shared/ui/field'
import { Input } from '@/shared/ui/input'
import { Notification } from '@/shared/ui/notification'
import {
  SelectionBar,
  SelectionCell,
  SelectionCheckbox,
  useRowSelection,
  type RowSelection,
  type SelectionCellProps,
} from '@/shared/ui/row-selection'
import { Select } from '@/shared/ui/select'
import { StatusBadge } from '@/shared/ui/status-badge'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/shared/ui/table'

import { CleanupDialog } from './CleanupDialog'
import { api, waitForOperation } from '@/shared/api'

import { sandboxErrorBody } from './error-body'
import { isSystemSandbox, matchSandboxTemplate, memoryDisplay } from './model'
import { SandboxActions } from './SandboxActions'
import { useListVirtualization } from './use-list-virtualization'
import { useSandboxPorts, useSandboxes } from './use-sandboxes'
import { useSandboxAction, useSandboxOperation } from './use-sandboxes-actions'

// Одна и та же сетка колонок у заголовка и строк виртуального списка;
// первая колонка — флажок выбора строки (в демо её нет)
const DATA_COLUMNS =
  'minmax(7.5rem, 1.5fr) 5rem 5.5rem minmax(7.5rem, 1fr) 3.5rem 5.5rem 6.5rem 8.5rem minmax(10rem, 11.5rem)'
const GRID_TEMPLATE_COLUMNS = `2.5rem ${DATA_COLUMNS}`

// Строка таблицы доступна для выбора и удаления классом 2: остановленная,
// не системная, без рабочих папок
function isRemovableSandbox(sandbox: SandboxSummary): boolean {
  return (
    sandbox.status === 'stopped' &&
    !isSystemSandbox(sandbox.name, sandbox.agent) &&
    sandbox.workspaces.length === 0 &&
    sandbox.mounts.length === 0
  )
}

function selectDisabledReason(
  sandbox: SandboxSummary,
  t: TFunction<'sandboxes'>,
): string {
  if (isSystemSandbox(sandbox.name, sandbox.agent)) {
    return t('list.selectDisabled.system')
  }
  if (sandbox.status !== 'stopped') {
    return t('list.selectDisabled.running')
  }
  return t('list.selectDisabled.workspaces')
}

// Закреплённая колонка действий: непрозрачный фон перекрывает прокрученные
// ячейки, при наведении на строку — фон строки; открытое меню поднимает
// ячейку над соседними строками
const STICKY_ACTIONS = 'sticky right-0 z-10 bg-surface'
const STICKY_ACTIONS_CELL =
  'sticky right-0 z-10 bg-surface focus-within:z-30 group-hover:bg-surface-2'

type StateFilter = 'all' | 'running' | 'stopped'

function dateText(stamp: string, lang: string): string {
  if (!stamp) return '—'
  const date = new Date(stamp)
  if (Number.isNaN(date.getTime())) return '—'
  return formatDateTime(date, { lang })
}

/** Только дата — для ячейки из двух строк; время с минутами — в подсказке */
function dateOnlyText(stamp: string, lang: string): string {
  if (!stamp) return '—'
  const date = new Date(stamp)
  if (Number.isNaN(date.getTime())) return '—'
  return formatDate(date, { lang })
}

function resourcesText(
  sandbox: SandboxSummary,
  lang: string,
  t: TFunction<'sandboxes'>,
): string {
  const parts: string[] = []
  if (sandbox.cpus != null) {
    parts.push(t('list.cpus', { value: formatNumber(sandbox.cpus, { lang }) }))
  }
  if (sandbox.memoryMib != null) {
    parts.push(formatSize(sandbox.memoryMib * 1024 * 1024, { lang }))
  } else if (sandbox.memory != null && sandbox.memory !== '') {
    parts.push(memoryDisplay(sandbox.memory, lang))
  }
  return parts.length > 0 ? parts.join(' · ') : '—'
}

function PortsCell({ name }: { name: string }) {
  const { t } = useTranslation('sandboxes')
  const locale = useLocale()
  const ports = useSandboxPorts(name)
  if (ports.isPending) return <Skeleton width="2rem" />
  if (ports.isError || !ports.data) {
    return (
      <span className="text-fg-muted" title={t('list.unknownTemplate')}>
        —<span className="sr-only"> {t('list.unknownTemplate')}</span>
      </span>
    )
  }
  return (
    <span className="sbx-mono">
      {formatNumber(ports.data.length, { lang: locale })}
    </span>
  )
}

function TemplateCell({ sandbox }: { sandbox: SandboxSummary }) {
  const { t } = useTranslation('sandboxes')
  const templates = useTemplates()
  if (templates.isPending) return <Skeleton width="8rem" />
  if (templates.isError || !templates.data) {
    return <span className="text-fg-muted">{t('list.unknownTemplate')}</span>
  }
  const match = matchSandboxTemplate(templates.data, { name: sandbox.name })
  if (!match) {
    return <span className="sbx-muted">{t('list.outside')}</span>
  }
  if (match.images.length > 0) {
    return (
      <span className="flex flex-col gap-0.5">
        {match.images.map((image) => (
          <Link
            key={image}
            to="/images"
            search={{ image }}
            aria-label={t('list.imageLink', { image })}
            className="font-mono break-all underline underline-offset-2 hover:text-fg-muted"
          >
            {image}
          </Link>
        ))}
      </span>
    )
  }
  // Префикс реестра по умолчанию скрыт, полная ссылка — в подсказке: длинная
  // ссылка не растягивает колонку за край области содержания
  return (
    <span className="sbx-mono text-sm break-all" title={match.reference}>
      <span aria-hidden="true">{shortTemplateRef(match.reference)}</span>
      <span className="sr-only">{match.reference}</span>
    </span>
  )
}

/** Короткое имя шаблона: без `docker.io/library/` (реестр по умолчанию) */
function shortTemplateRef(reference: string): string {
  return reference.replace(/^docker\.io\/(library\/)?/, '')
}

function FoldersCell({ sandbox }: { sandbox: SandboxSummary }) {
  const { t } = useTranslation('sandboxes')
  const folders = sandbox.workspaces
  if (folders.length === 0) {
    return <span className="text-fg-muted">{t('list.workspacesNone')}</span>
  }
  return (
    <span>
      {t('list.foldersCount', { count: folders.length })}
      <span className="sr-only"> {folders.join(', ')}</span>
    </span>
  )
}

function SandboxCell({
  table,
  className,
  title,
  children,
}: {
  table: boolean
  className?: string
  title?: string
  children: ReactNode
}) {
  if (table) {
    return (
      <TableCell className={className} title={title}>
        {children}
      </TableCell>
    )
  }
  return (
    <div
      title={title}
      className={
        className === undefined
          ? 'min-w-0 px-3 py-1.5'
          : `min-w-0 px-3 py-1.5 ${className}`
      }
    >
      {children}
    </div>
  )
}

// В виртуальной сетке строки — div, поэтому td из SelectionCell недопустим:
// тот же флажок элементом сетки
function GridSelectionCell({
  checked,
  disabled = false,
  disabledReason,
  label,
  onToggle,
  className,
}: SelectionCellProps) {
  return (
    <div className={cn('sbx-select-cell flex items-center', className)}>
      <SelectionCheckbox
        checked={checked}
        disabled={disabled}
        disabledReason={disabledReason}
        label={label}
        onToggle={onToggle}
      />
    </div>
  )
}

// Содержимое девяти ячеек строки в порядке колонок — общее для таблицы и
// виртуального списка (ячейка — td или div сетки); при выборе первой идёт
// ячейка флажка
function SandboxCells({
  sandbox,
  table,
  selection,
}: {
  sandbox: SandboxSummary
  table: boolean
  /** Выбор строк; null в демо — колонки флажков нет */
  selection: RowSelection | null
}) {
  const { t, i18n } = useTranslation('sandboxes')
  const locale = useLocale()
  const running = sandbox.status === 'running'
  const statusLabel = running
    ? t('list.statusRunning')
    : sandbox.status === 'stopped'
      ? t('list.statusStopped')
      : sandbox.status || '—'
  const folders = sandbox.workspaces
  const removable = isRemovableSandbox(sandbox)
  const selectionCell: SelectionCellProps = {
    checked: selection?.isSelected(sandbox.name) ?? false,
    disabled: !removable,
    disabledReason: removable ? undefined : selectDisabledReason(sandbox, t),
    label: t('list.selectName', { name: sandbox.name }),
    onToggle: (modifiers) => {
      selection?.toggle(sandbox.name, modifiers)
    },
    className:
      'group-hover:[&_input]:opacity-100 focus-within:[&_input]:opacity-100',
  }

  return (
    <>
      {selection ? (
        table ? (
          <SelectionCell {...selectionCell} />
        ) : (
          <GridSelectionCell {...selectionCell} />
        )
      ) : null}
      <SandboxCell
        table={table}
        className="whitespace-nowrap"
        title={sandbox.name}
      >
        <span className="flex min-w-0 items-center gap-2">
          <Link
            to="/sandboxes/$name"
            params={{ name: sandbox.name }}
            // Предел ширины держит минимальную ширину таблицы в области
            // содержания: длинное имя обрезается, полное — в подсказке ячейки
            className="max-w-[10rem] min-w-0 truncate font-mono font-medium underline-offset-2 hover:underline"
          >
            {sandbox.name}
          </Link>
          {sandbox.name === 'sbx-kit-builder' ? (
            <span className="sbx-muted shrink-0 text-sm">
              {t('list.system')}
            </span>
          ) : null}
        </span>
      </SandboxCell>
      <SandboxCell
        table={table}
        className="font-mono"
        title={sandbox.agent || undefined}
      >
        <span className="block min-w-0 break-all whitespace-normal">
          {sandbox.agent || '—'}
        </span>
      </SandboxCell>
      <SandboxCell table={table}>
        <StatusBadge tone={running ? 'success' : 'neutral'}>
          {statusLabel}
        </StatusBadge>
      </SandboxCell>
      <SandboxCell table={table}>
        <TemplateCell sandbox={sandbox} />
      </SandboxCell>
      <SandboxCell table={table}>
        <PortsCell name={sandbox.name} />
      </SandboxCell>
      <SandboxCell
        table={table}
        className="whitespace-nowrap"
        title={folders.length > 0 ? folders.join('\n') : undefined}
      >
        <FoldersCell sandbox={sandbox} />
      </SandboxCell>
      <SandboxCell table={table} className="whitespace-nowrap">
        {resourcesText(sandbox, locale, t)}
      </SandboxCell>
      <SandboxCell
        table={table}
        className="whitespace-nowrap"
        title={`${t('list.createdTitle', {
          date: dateText(sandbox.createdAt, i18n.language),
        })}\n${t('list.usedTitle', {
          date: dateText(sandbox.lastUsedAt, i18n.language),
        })}`}
      >
        <span className="flex flex-col">
          <span>
            <span className="sr-only">
              {t('list.createdTitle', {
                date: dateText(sandbox.createdAt, i18n.language),
              })}
            </span>
            <span aria-hidden="true">
              {dateOnlyText(sandbox.createdAt, i18n.language)}
            </span>
          </span>
          <span>
            <span className="sr-only">
              {t('list.usedTitle', {
                date: dateText(sandbox.lastUsedAt, i18n.language),
              })}
            </span>
            <span aria-hidden="true" className="text-fg-muted">
              {dateOnlyText(sandbox.lastUsedAt, i18n.language)}
            </span>
          </span>
        </span>
      </SandboxCell>
      <SandboxCell table={table} className={STICKY_ACTIONS_CELL}>
        <SandboxActions
          name={sandbox.name}
          agent={sandbox.agent}
          status={sandbox.status}
          hasWorkspaces={
            sandbox.workspaces.length > 0 || sandbox.mounts.length > 0
          }
          workspaceCount={Math.max(
            sandbox.workspaces.length,
            sandbox.mounts.length,
          )}
          inRow
        />
      </SandboxCell>
    </>
  )
}

function isRowActionTarget(event: ReactMouseEvent<HTMLElement>): boolean {
  const target = event.target as HTMLElement
  return (
    target.closest(
      'a,button,input,label,select,[role="dialog"],[role="menu"],[role="status"]',
    ) !== null
  )
}

function SandboxRow({
  sandbox,
  selection,
  onOpen,
}: {
  sandbox: SandboxSummary
  selection: RowSelection | null
  onOpen: (event: ReactMouseEvent<HTMLElement>, name: string) => void
}) {
  return (
    <TableRow
      data-sandbox-name={sandbox.name}
      className="group cursor-pointer"
      onClick={(event) => onOpen(event, sandbox.name)}
    >
      <SandboxCells sandbox={sandbox} table selection={selection} />
    </TableRow>
  )
}

export function SandboxesList() {
  const { t, i18n } = useTranslation('sandboxes')
  const locale = useLocale()
  const navigate = useNavigate()
  const environment = useEnvironment()
  const sandboxes = useSandboxes()
  const status = useSystemStatus()
  const demo = status.data?.demo === true

  const [search, setSearch] = useState('')
  const [stateFilter, setStateFilter] = useState<StateFilter>('all')
  const [agentFilter, setAgentFilter] = useState('all')
  const [cleanupOpen, setCleanupOpen] = useState(false)
  const [cleanupOperation, setCleanupOperation] = useState<Operation | null>(
    null,
  )
  const cleanupTracked = useSandboxOperation(cleanupOperation)

  const rows = useMemo(() => sandboxes.data ?? [], [sandboxes.data])
  const agents = useMemo(
    () =>
      [
        ...new Set(
          rows.map((row) => row.agent).filter((agent) => agent !== ''),
        ),
      ].sort((left, right) => left.localeCompare(right)),
    [rows],
  )
  const filtered = useMemo(() => {
    const needle = search.trim().toLowerCase()
    return rows.filter((row) => {
      if (stateFilter === 'running' && row.status !== 'running') return false
      if (stateFilter === 'stopped' && row.status !== 'stopped') return false
      if (agentFilter !== 'all' && row.agent !== agentFilter) return false
      if (needle !== '' && !row.name.toLowerCase().includes(needle)) {
        return false
      }
      return true
    })
  }, [rows, search, stateFilter, agentFilter])

  const [confirmOpen, setConfirmOpen] = useState(false)
  const [deleting, setDeleting] = useState<string | null>(null)
  const [bulkResult, setBulkResult] = useState<{
    deleted: number
    failures: { name: string; reason: string }[]
  } | null>(null)
  const removeAction = useSandboxAction()
  const selectAllRef = useRef<HTMLInputElement>(null)

  // Выбор строк — только для остановленных не системных песочниц без папок
  const removableIds = useMemo(
    () => filtered.filter(isRemovableSandbox).map((sandbox) => sandbox.name),
    [filtered],
  )
  const removableSet = useMemo(() => new Set(removableIds), [removableIds])
  const isRemovalDisabled = useCallback(
    (name: string) => !removableSet.has(name),
    [removableSet],
  )
  const selection = useRowSelection({
    ids: removableIds,
    isDisabled: isRemovalDisabled,
  })

  useEffect(() => {
    if (selectAllRef.current) {
      selectAllRef.current.indeterminate = selection.someSelected
    }
  }, [selection.someSelected])

  const runBulkDelete = async () => {
    setConfirmOpen(false)
    if (deleting !== null || selection.selected.length === 0) return
    const names = [...selection.selected]
    setBulkResult(null)
    const failures: { name: string; reason: string }[] = []
    let deleted = 0
    for (const name of names) {
      setDeleting(name)
      try {
        // Перед каждой подачей состояние сверяется заново: песочница могла
        // запуститься или исчезнуть, пока шло предыдущее удаление
        const fresh = await api.listSandboxes()
        const current = fresh.find((item) => item.name === name)
        if (current === undefined) {
          failures.push({ name, reason: t('bulk.skippedMissing') })
          continue
        }
        if (!isRemovableSandbox(current)) {
          failures.push({
            name,
            reason:
              current.status !== 'stopped'
                ? t('bulk.skippedRunning')
                : t('bulk.skippedChanged'),
          })
          continue
        }
        // Удаление засчитывается только по терминальному статусу операции:
        // поданная операция ещё может выполниться с ошибкой
        const submitted = await removeAction.mutateAsync({
          kind: 'remove',
          name,
        })
        const operation = await waitForOperation(submitted)
        if (
          operation.status === 'failed' ||
          operation.status === 'interrupted'
        ) {
          const error: ErrorBody | null = operation.error ?? null
          failures.push({
            name,
            reason: error
              ? messageText(i18n, {
                  code: error.code,
                  ...(error.params ? { params: error.params } : {}),
                })
              : t('actions.operationFailed'),
          })
        } else {
          deleted += 1
        }
      } catch (error) {
        const body = sandboxErrorBody(error)
        failures.push({
          name,
          reason: messageText(i18n, {
            code: body.code,
            ...(body.params ? { params: body.params } : {}),
          }),
        })
      }
    }
    setDeleting(null)
    selection.clear()
    setBulkResult({ deleted, failures })
  }

  const headers: { key: string; label: string; className?: string }[] = [
    { key: 'name', label: t('list.columnName') },
    { key: 'agent', label: t('list.columnAgent') },
    { key: 'state', label: t('list.columnState') },
    // Длинные подписи переносятся: ширина колонок — по данным, таблица
    // помещается в область содержания 1000 px
    {
      key: 'image',
      label: t('list.columnImage'),
      className: 'whitespace-normal',
    },
    { key: 'ports', label: t('list.columnPorts') },
    {
      key: 'folders',
      label: t('card.overview.workspaces'),
      className: 'whitespace-normal',
    },
    { key: 'resources', label: t('list.columnResources') },
    {
      key: 'dates',
      label: t('list.columnDates'),
      className: 'whitespace-normal',
    },
    {
      key: 'actions',
      label: t('list.columnActions'),
      className: STICKY_ACTIONS,
    },
  ]

  const { virtualize, virtualizer, scrollRef } = useListVirtualization(
    filtered.length,
    (index) => filtered[index]?.name ?? index,
  )

  const openSandbox = (event: ReactMouseEvent<HTMLElement>, name: string) => {
    if (isRowActionTarget(event)) return
    void navigate({
      to: '/sandboxes/$name',
      params: { name },
    })
  }

  if (environment.kind === 'loading') {
    return <LoadingState label={t('list.loading')} />
  }
  if (environment.kind !== 'ok') {
    return <EnvironmentNotice kind={environment.kind} />
  }
  if (sandboxes.isPending) {
    return <LoadingState label={t('list.loading')} />
  }
  if (sandboxes.isError) {
    return (
      <div className="flex flex-col items-start gap-2">
        <p className="m-0 text-md font-medium">{t('list.loadFailed')}</p>
        <ErrorCard error={sandboxErrorBody(sandboxes.error)} />
        <Button
          variant="secondary"
          size="sm"
          onClick={() => void sandboxes.refetch()}
        >
          {t('list.retry')}
        </Button>
      </div>
    )
  }
  if (rows.length === 0) {
    return (
      <EmptyState
        title={t('list.empty')}
        hint={t('list.emptyHint')}
        action={
          <Button
            variant="secondary"
            onClick={() => {
              // Число, а не строка: маршрутизатор кодирует строку как «"1"» в адресе
              void navigate({ to: '/runs/new', search: { launch: 1 } })
            }}
          >
            {t('list.create')}
          </Button>
        }
      />
    )
  }

  const resetFilters = () => {
    setSearch('')
    setStateFilter('all')
    setAgentFilter('all')
  }

  return (
    <section aria-label={t('title')} className="flex flex-col gap-3">
      <div className="flex flex-wrap items-end gap-x-6 gap-y-3">
        <Field label={t('list.searchLabel')} className="max-w-[18rem]">
          <Input
            type="search"
            placeholder={t('list.searchPlaceholder')}
            value={search}
            onChange={(event) => setSearch(event.target.value)}
          />
        </Field>
        <Field label={t('list.filterStateLabel')} className="max-w-[12rem]">
          <Select
            value={stateFilter}
            onChange={(event) => {
              setStateFilter(event.target.value as StateFilter)
            }}
          >
            <option value="all">{t('list.stateAll')}</option>
            <option value="running">{t('list.stateRunning')}</option>
            <option value="stopped">{t('list.stateStopped')}</option>
          </Select>
        </Field>
        <Field label={t('list.filterAgentLabel')} className="max-w-[12rem]">
          <Select
            value={agentFilter}
            onChange={(event) => setAgentFilter(event.target.value)}
          >
            <option value="all">{t('list.agentAll')}</option>
            {agents.map((agent) => (
              <option key={agent} value={agent}>
                {agent}
              </option>
            ))}
          </Select>
        </Field>
        {!demo ? (
          <Button
            variant="secondary"
            className="ml-auto"
            onClick={() => setCleanupOpen(true)}
          >
            {t('cleanup.open')}
          </Button>
        ) : null}
      </div>

      {cleanupOperation ? (
        <div
          role="status"
          data-testid="sandbox-cleanup-status"
          className="flex flex-col gap-1 rounded-sm border border-border bg-surface-2 px-3 py-2 text-md"
        >
          <div className="flex flex-wrap items-center gap-2">
            <Link
              to="/operations/$id"
              params={{ id: cleanupOperation.id }}
              className="underline underline-offset-2 hover:text-fg-muted"
            >
              {messageText(
                i18n,
                cleanupTracked.current?.title ?? cleanupOperation.title,
              )}
            </Link>
            <StatusChip
              status={cleanupTracked.current?.status ?? cleanupOperation.status}
            />
            <Link
              to="/operations/$id"
              params={{ id: cleanupOperation.id }}
              className="text-sm underline underline-offset-2 hover:text-fg-muted"
            >
              {t('cleanup.openLog')}
            </Link>
          </div>
          {cleanupTracked.error ? (
            <ErrorCard error={cleanupTracked.error} />
          ) : null}
        </div>
      ) : null}

      {/* Одно пояснение на демо-режим: и про действия строки, и про очистку */}
      {demo ? (
        <p role="status" className="sbx-muted m-0 max-w-[70ch] text-md">
          {t('demoActions')}
        </p>
      ) : null}

      {!demo ? (
        <>
          <SelectionBar
            count={selection.selected.length}
            onClear={selection.clear}
          >
            <Button
              variant="destructive"
              size="sm"
              disabled={deleting !== null}
              onClick={() => setConfirmOpen(true)}
            >
              {t('list.removeSelected')}
            </Button>
          </SelectionBar>
          {deleting !== null ? (
            <p role="status" className="m-0 text-md">
              {t('bulk.progress', { name: deleting })}
            </p>
          ) : null}
          {bulkResult ? (
            <Notification
              tone={bulkResult.failures.length === 0 ? 'success' : 'warning'}
              title={t('bulk.done', {
                count: formatNumber(bulkResult.deleted, { lang: locale }),
              })}
              description={
                bulkResult.failures.length > 0 ? (
                  <span className="flex flex-col gap-0.5">
                    {bulkResult.failures.map((failure) => (
                      <span key={failure.name}>
                        {t('bulk.failedItem', {
                          name: failure.name,
                          reason: failure.reason,
                        })}
                      </span>
                    ))}
                  </span>
                ) : undefined
              }
              onDismiss={() => setBulkResult(null)}
            />
          ) : null}
        </>
      ) : null}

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
      ) : virtualize ? (
        <div
          ref={scrollRef}
          role="table"
          aria-label={t('title')}
          aria-rowcount={filtered.length + 1}
          className="overflow-x-auto overflow-y-auto rounded-sm border border-border-subtle"
          style={{ maxHeight: '70vh' }}
          data-testid="sandboxes-list-virtual"
          data-row-selection={
            selection.selected.length > 0 ? 'active' : undefined
          }
          onKeyDown={selection.onKeyDown}
        >
          <div
            role="row"
            className="sticky top-0 z-10 grid items-center border-b border-border bg-surface-2"
            style={{
              gridTemplateColumns: demo ? DATA_COLUMNS : GRID_TEMPLATE_COLUMNS,
            }}
          >
            {demo ? null : (
              <div
                role="columnheader"
                className="flex items-center px-3 py-1.5"
              >
                {/* Прозрачная зона 24×24 вокруг флажка 16×16 (T-3.13.116) */}
                <label className="flex size-6 cursor-pointer items-center justify-center">
                  <input
                    ref={selectAllRef}
                    type="checkbox"
                    className="size-4 cursor-pointer accent-accent-solid"
                    aria-label={t('ui:selection.selectAll', { ns: 'ui' })}
                    checked={selection.allSelected}
                    onChange={(event) => {
                      if (event.target.checked) selection.selectAll()
                      else selection.clear()
                    }}
                  />
                </label>
              </div>
            )}
            {headers.map((header) => (
              <div
                key={header.key}
                role="columnheader"
                className={cn(
                  'px-3 py-1.5 text-left text-caps whitespace-nowrap text-fg-muted',
                  header.className,
                )}
              >
                {header.label}
              </div>
            ))}
          </div>
          <div
            role="rowgroup"
            style={{
              height: virtualizer.getTotalSize(),
              position: 'relative',
            }}
          >
            {virtualizer.getVirtualItems().map((virtualItem) => {
              const sandbox = filtered[virtualItem.index]
              if (!sandbox) return null
              return (
                <div
                  key={sandbox.name}
                  ref={virtualizer.measureElement}
                  data-index={virtualItem.index}
                  data-sandbox-name={sandbox.name}
                  role="row"
                  className="group absolute top-0 left-0 grid w-full cursor-pointer items-center border-b border-border-subtle transition-colors duration-120 last:border-b-0 hover:bg-surface-2 focus-within:z-20"
                  style={{
                    gridTemplateColumns: demo
                      ? DATA_COLUMNS
                      : GRID_TEMPLATE_COLUMNS,
                    transform: `translateY(${virtualItem.start}px)`,
                  }}
                  onClick={(event) => openSandbox(event, sandbox.name)}
                >
                  <SandboxCells
                    sandbox={sandbox}
                    table={false}
                    selection={demo ? null : selection}
                  />
                </div>
              )
            })}
          </div>
        </div>
      ) : (
        <div className="overflow-x-auto">
          <Table
            aria-label={t('title')}
            data-testid="sandboxes-list"
            data-row-selection={
              selection.selected.length > 0 ? 'active' : undefined
            }
            onKeyDown={selection.onKeyDown}
          >
            <TableHeader>
              <TableRow>
                {demo ? null : (
                  <TableHead scope="col" className="w-10">
                    {/* Прозрачная зона 24×24 вокруг флажка 16×16 (T-3.13.116) */}
                    <label className="flex size-6 cursor-pointer items-center justify-center">
                      <input
                        ref={selectAllRef}
                        type="checkbox"
                        className="size-4 cursor-pointer accent-accent-solid"
                        aria-label={t('ui:selection.selectAll', { ns: 'ui' })}
                        checked={selection.allSelected}
                        onChange={(event) => {
                          if (event.target.checked) selection.selectAll()
                          else selection.clear()
                        }}
                      />
                    </label>
                  </TableHead>
                )}
                {headers.map((header) => (
                  <TableHead
                    key={header.key}
                    scope="col"
                    className={header.className}
                  >
                    {header.label}
                  </TableHead>
                ))}
              </TableRow>
            </TableHeader>
            <TableBody>
              {filtered.map((sandbox) => (
                <SandboxRow
                  key={sandbox.name}
                  sandbox={sandbox}
                  selection={demo ? null : selection}
                  onOpen={openSandbox}
                />
              ))}
            </TableBody>
          </Table>
        </div>
      )}

      {cleanupOpen ? (
        <CleanupDialog
          open={cleanupOpen}
          onClose={() => setCleanupOpen(false)}
          onSubmitted={(operation) => {
            setCleanupOperation(operation)
          }}
        />
      ) : null}

      <ConfirmDialog
        open={confirmOpen}
        onClose={() => setConfirmOpen(false)}
        onConfirm={() => void runBulkDelete()}
        destructive
        title={t('bulk.title', {
          count: formatNumber(selection.selected.length, { lang: locale }),
        })}
        description={t('bulk.description')}
        consequences={selection.selected}
        keeps={[t('bulk.keeps')]}
        confirmLabel={t('bulk.confirm')}
      />
    </section>
  )
}
