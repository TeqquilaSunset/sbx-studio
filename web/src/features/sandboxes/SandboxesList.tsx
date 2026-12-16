// Список песочниц (SC-05, T-2.5.2, T-2.5.9, FR-SBX-01, FR-SBX-11, FR-GEN-07):
// колонки имени, агента, состояния, образа или шаблона (сопоставление с
// библиотекой по шаблонам), портов, рабочих папок, ресурсов и дат; фильтры
// состояния, агента и поиск по имени. Строка открывает карточку; действия —
// по классам опасности (SandboxActions). Список песочниц живёт по событиям
// sandbox.updated; в демо действия скрыты с пояснением.

import { useMemo, useState } from 'react'
import { Link, useNavigate } from '@tanstack/react-router'
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'

import type { SandboxSummary } from '@/shared/api/domains/sandboxes'
import { useTemplates } from '@/features/distribution/use-distribution'
import { EnvironmentNotice } from '@/features/shell/EnvironmentNotice'
import {
  EmptyState,
  ErrorCard,
  LoadingState,
  Skeleton,
} from '@/features/shell/states'
import { useEnvironment } from '@/features/shell/use-environment'
import { formatDateTime, formatNumber, formatSize } from '@/shared/lib/format'
import { useLocale } from '@/shared/lib/language'
import { Button } from '@/shared/ui/button'
import { Field } from '@/shared/ui/field'
import { Input } from '@/shared/ui/input'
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

import { sandboxErrorBody } from './error-body'
import { matchSandboxTemplate, memoryDisplay } from './model'
import { SandboxActions } from './SandboxActions'
import { useSandboxPorts, useSandboxes } from './use-sandboxes'

type StateFilter = 'all' | 'running' | 'stopped'

function dateText(stamp: string, lang: string): string {
  if (!stamp) return '—'
  const date = new Date(stamp)
  if (Number.isNaN(date.getTime())) return '—'
  return formatDateTime(date, { lang })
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
        —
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
            className="font-mono underline underline-offset-2 hover:text-fg-muted"
          >
            {image}
          </Link>
        ))}
      </span>
    )
  }
  return <span className="sbx-mono text-sm">{match.reference}</span>
}

function WorkspacesCell({ sandbox }: { sandbox: SandboxSummary }) {
  const { t } = useTranslation('sandboxes')
  const list = sandbox.workspaces
  if (list.length === 0) {
    return <span className="text-fg-muted">{t('list.workspacesNone')}</span>
  }
  const shown = list.slice(0, 2)
  return (
    <span className="flex max-w-[18rem] flex-col gap-0.5">
      {shown.map((path) => (
        <span key={path} className="sbx-mono truncate text-sm" title={path}>
          {path}
        </span>
      ))}
      {list.length > shown.length ? (
        <span className="sbx-muted text-sm">
          {t('list.share', { count: list.length - shown.length })}
        </span>
      ) : null}
    </span>
  )
}

function SandboxRow({ sandbox }: { sandbox: SandboxSummary }) {
  const { t, i18n } = useTranslation('sandboxes')
  const navigate = useNavigate()
  const locale = useLocale()
  const running = sandbox.status === 'running'
  const statusLabel = running
    ? t('list.statusRunning')
    : sandbox.status === 'stopped'
      ? t('list.statusStopped')
      : sandbox.status || '—'

  return (
    <TableRow
      data-sandbox-name={sandbox.name}
      className="cursor-pointer"
      onClick={(event) => {
        const target = event.target as HTMLElement
        if (
          target.closest(
            'a,button,input,label,select,[role="dialog"],[role="status"]',
          )
        ) {
          return
        }
        void navigate({
          to: '/sandboxes/$name',
          params: { name: sandbox.name },
        })
      }}
    >
      <TableCell>
        <Link
          to="/sandboxes/$name"
          params={{ name: sandbox.name }}
          className="font-mono font-medium underline-offset-2 hover:underline"
        >
          {sandbox.name}
        </Link>
        {sandbox.name === 'sbx-kit-builder' ? (
          <span className="sbx-muted ml-2 text-sm">{t('list.system')}</span>
        ) : null}
      </TableCell>
      <TableCell className="font-mono">{sandbox.agent || '—'}</TableCell>
      <TableCell>
        <StatusBadge tone={running ? 'success' : 'neutral'}>
          {statusLabel}
        </StatusBadge>
      </TableCell>
      <TableCell>
        <TemplateCell sandbox={sandbox} />
      </TableCell>
      <TableCell>
        <PortsCell name={sandbox.name} />
      </TableCell>
      <TableCell>
        <WorkspacesCell sandbox={sandbox} />
      </TableCell>
      <TableCell className="whitespace-nowrap">
        {resourcesText(sandbox, locale, t)}
      </TableCell>
      <TableCell className="whitespace-nowrap">
        {dateText(sandbox.createdAt, i18n.language)}
      </TableCell>
      <TableCell className="whitespace-nowrap">
        {dateText(sandbox.lastUsedAt, i18n.language)}
      </TableCell>
      <TableCell>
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
        />
      </TableCell>
    </TableRow>
  )
}

export function SandboxesList() {
  const { t } = useTranslation('sandboxes')
  const navigate = useNavigate()
  const environment = useEnvironment()
  const sandboxes = useSandboxes()

  const [search, setSearch] = useState('')
  const [stateFilter, setStateFilter] = useState<StateFilter>('all')
  const [agentFilter, setAgentFilter] = useState('all')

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
              void navigate({ to: '/sandboxes/new' })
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
          <Table aria-label={t('title')} data-testid="sandboxes-list">
            <TableHeader>
              <TableRow>
                <TableHead scope="col">{t('list.columnName')}</TableHead>
                <TableHead scope="col">{t('list.columnAgent')}</TableHead>
                <TableHead scope="col">{t('list.columnState')}</TableHead>
                <TableHead scope="col">{t('list.columnImage')}</TableHead>
                <TableHead scope="col">{t('list.columnPorts')}</TableHead>
                <TableHead scope="col">{t('list.columnWorkspaces')}</TableHead>
                <TableHead scope="col">{t('list.columnResources')}</TableHead>
                <TableHead scope="col">{t('list.columnCreated')}</TableHead>
                <TableHead scope="col">{t('list.columnLastUsed')}</TableHead>
                <TableHead scope="col">{t('list.columnActions')}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {filtered.map((sandbox) => (
                <SandboxRow key={sandbox.name} sandbox={sandbox} />
              ))}
            </TableBody>
          </Table>
        </div>
      )}
    </section>
  )
}
