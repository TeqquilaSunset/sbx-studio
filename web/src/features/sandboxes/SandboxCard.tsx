// Карточка песочницы (SC-06, T-2.5.6, FR-SBX-06): шапка с именем,
// состоянием, временем работы, агентом, ресурсами и папками, действиями
// карточки и вкладками. Каждая вкладка грузит свои данные независимо при
// открытии: «Обзор» читает карточку и шаблоны, «Порты» — публикации,
// «Сеть» - правила песочницы, «Провайдер» - активный провайдер и смена
// операцией без пересборки, «Переменные» и «Сертификаты» - свои вкладки,
// «Файлы» - содержимое папки, «Журнал» - хвост журнала сервера агента,
// «Состояние» - все сведения из inspect, «Терминал» - внешнее окно терминала.
// Для агента shell разделы сервера агента скрыты с пояснением (FR-AGT-02).

import { useState, type ReactNode } from 'react'
import { Link, useNavigate, useSearch } from '@tanstack/react-router'
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'

import { ApiError } from '@/shared/api'
import type { SandboxInfo } from '@/shared/api/contracts'
import { SandboxCertificatesTab } from '@/features/certificates/SandboxCertificatesTab'
import { useTemplates } from '@/features/distribution/use-distribution'
import { SandboxEnvView } from '@/features/environment/SandboxEnvView'
import { SandboxProviderTab } from '@/features/providers/SandboxProviderTab'
import { SandboxRulesPanel } from '@/features/network/SandboxRulesPanel'
import { EnvironmentNotice } from '@/features/shell/EnvironmentNotice'
import { EmptyState, ErrorCard, LoadingState } from '@/features/shell/states'
import { useEnvironment } from '@/features/shell/use-environment'
import { formatDateTime, formatNumber } from '@/shared/lib/format'
import { useLocale } from '@/shared/lib/language'
import { Button } from '@/shared/ui/button'
import { StatusBadge } from '@/shared/ui/status-badge'
import { Tabs } from '@/shared/ui/tabs'

import { sandboxErrorBody } from './error-body'
import { matchSandboxTemplate, memoryDisplay } from './model'
import { SandboxActions } from './SandboxActions'
import { SandboxFilesTab } from './SandboxFilesTab'
import { SandboxJournalTab } from './SandboxJournalTab'
import { SandboxPortsTab } from './SandboxPortsTab'
import { SandboxStateTab } from './SandboxStateTab'
import { SandboxTerminalTab } from './SandboxTerminalTab'
import { useSandbox } from './use-sandboxes'

type TabId =
  | 'overview'
  | 'ports'
  | 'network'
  | 'env'
  | 'provider'
  | 'certificates'
  | 'files'
  | 'journal'
  | 'state'
  | 'terminal'

const ALL_TABS: readonly TabId[] = [
  'overview',
  'ports',
  'network',
  'env',
  'provider',
  'certificates',
  'files',
  'journal',
  'state',
  'terminal',
]

function tabFromSearch(value: unknown): TabId | null {
  return typeof value === 'string' &&
    (ALL_TABS as readonly string[]).includes(value)
    ? (value as TabId)
    : null
}

function resourcesText(
  cpus: number | null,
  memory: string | null,
  lang: string,
  t: TFunction<'sandboxes'>,
): string {
  const parts: string[] = []
  if (cpus != null) {
    parts.push(t('list.cpus', { value: formatNumber(cpus, { lang }) }))
  }
  if (memory != null && memory !== '') parts.push(memoryDisplay(memory, lang))
  return parts.length > 0 ? parts.join(' · ') : '—'
}

function infoWorkspaces(info: SandboxInfo): string[] {
  const list: string[] = []
  if (info.workspace) list.push(info.workspace)
  for (const mount of info.additionalWorkspaces) list.push(mount.dir)
  for (const mount of info.hostMounts) list.push(mount.hostPath)
  return list
}

function overviewDate(stamp: string, lang: string): string {
  if (!stamp) return '—'
  const date = new Date(stamp)
  if (Number.isNaN(date.getTime())) return '—'
  return formatDateTime(date, { lang })
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <>
      <dt className="sbx-muted">{label}</dt>
      <dd className="m-0 min-w-0 break-words">{children}</dd>
    </>
  )
}

function OverviewTab({ info }: { info: SandboxInfo }) {
  const { t, i18n } = useTranslation('sandboxes')
  const locale = useLocale()
  const templates = useTemplates()
  const lang = i18n.language
  const matched =
    templates.data === undefined
      ? null
      : matchSandboxTemplate(templates.data, {
          name: info.name,
          image: info.image,
        })
  const workspaces = infoWorkspaces(info)

  return (
    <dl className="m-0 grid max-w-3xl grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-sm">
      <Row label={t('card.overview.image')}>
        <span className="sbx-mono">{info.image || '—'}</span>
      </Row>
      <Row label={t('card.overview.digest')}>
        <span className="sbx-mono break-all">{info.imageDigest || '—'}</span>
      </Row>
      <Row label={t('card.overview.template')}>
        {templates.isPending ? (
          <span className="sbx-muted">
            {t('card.overview.templateReading')}
          </span>
        ) : templates.isError ? (
          '—'
        ) : matched ? (
          <span className="sbx-mono">{matched.reference}</span>
        ) : (
          <span className="sbx-muted">{t('card.overview.templateNone')}</span>
        )}
      </Row>
      <Row label={t('card.overview.kits')}>
        {info.kits.length === 0 ? (
          <span className="sbx-muted">{t('card.overview.kitsNone')}</span>
        ) : (
          <ul className="m-0 flex list-none flex-col gap-0.5 p-0">
            {info.kits.map((kit) => (
              <li key={kit} className="sbx-mono break-all">
                {kit}
              </li>
            ))}
          </ul>
        )}
      </Row>
      <Row label={t('card.overview.workspaces')}>
        {workspaces.length === 0 ? (
          <span className="sbx-muted">{t('card.overview.workspacesNone')}</span>
        ) : (
          <ul className="m-0 flex list-none flex-col gap-0.5 p-0">
            {info.workspace ? (
              <li className="sbx-mono break-all">{info.workspace}</li>
            ) : null}
            {info.additionalWorkspaces.map((mount) => (
              <li key={`${mount.dir}:${mount.target}`} className="sbx-mono">
                {mount.dir}
                {mount.target ? ` → ${mount.target}` : ''}
                {mount.readOnly ? (
                  <span className="sbx-muted">
                    {' '}
                    ({t('card.overview.readOnly')})
                  </span>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </Row>
      <Row label={t('card.overview.mounts')}>
        {info.hostMounts.length === 0 ? (
          <span className="sbx-muted">{t('card.overview.mountsNone')}</span>
        ) : (
          <ul className="m-0 flex list-none flex-col gap-0.5 p-0">
            {info.hostMounts.map((mount) => (
              <li
                key={`${mount.hostPath}:${mount.containerTarget}`}
                className="sbx-mono break-all"
              >
                {mount.hostPath} → {mount.containerTarget}
                {mount.readOnly ? (
                  <span className="sbx-muted">
                    {' '}
                    ({t('card.overview.readOnly')})
                  </span>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </Row>
      <Row label={t('card.overview.createdAt')}>
        {overviewDate(info.createdAt, lang)}
      </Row>
      <Row label={t('card.overview.daemonVersion')}>
        <span className="sbx-mono">{info.daemonVersion || '—'}</span>
      </Row>
      <Row label={t('card.overview.createdVersion')}>
        <span className="sbx-mono">{info.createdVersion || '—'}</span>
      </Row>
      <Row label={t('card.overview.agent')}>
        <span className="sbx-mono">{info.agent || '—'}</span>
      </Row>
      <Row label={t('card.overview.resources')}>
        {resourcesText(info.cpus, info.memory, locale, t)}
      </Row>
      <Row label={t('card.overview.network')}>
        <span className="sbx-mono">{info.network || '—'}</span>
      </Row>
      {info.workingDir ? (
        <Row label={t('card.overview.workingDir')}>
          <span className="sbx-mono">{info.workingDir}</span>
        </Row>
      ) : null}
      {info.sessions != null ? (
        <Row label={t('card.overview.sessions')}>
          {formatNumber(info.sessions, { lang: locale })}
        </Row>
      ) : null}
    </dl>
  )
}

export interface SandboxCardProps {
  name: string
  /** Удаление успешно — пора перейти к списку */
  onRemoved?: () => void
}

export function SandboxCard({ name, onRemoved }: SandboxCardProps) {
  const { t, i18n } = useTranslation('sandboxes')
  const navigate = useNavigate()
  const environment = useEnvironment()
  const info = useSandbox(name)
  const templates = useTemplates()
  const search = useSearch({ strict: false }) as { tab?: unknown }
  const requestedTab = tabFromSearch(search.tab)
  const [tabState, setTabState] = useState<{
    tab: TabId
    searchTab: TabId | null
  }>({ tab: requestedTab ?? 'overview', searchTab: requestedTab })
  // Вкладка из адреса важнее локальной, пока пользователь не выбрал другую.
  const activeTab =
    requestedTab !== null && requestedTab !== tabState.searchTab
      ? requestedTab
      : tabState.tab
  const selectTab = (id: string) => {
    setTabState({ tab: id as TabId, searchTab: requestedTab })
  }

  const backLink = (
    <Link
      to="/sandboxes"
      className="self-start text-sm underline underline-offset-2 hover:text-fg-muted"
    >
      {t('card.back')}
    </Link>
  )

  if (environment.kind === 'loading') {
    return <LoadingState label={t('card.loading')} />
  }
  if (environment.kind !== 'ok') {
    return (
      <div className="flex flex-col gap-3">
        {backLink}
        <EnvironmentNotice kind={environment.kind} />
      </div>
    )
  }
  if (info.isPending) {
    return (
      <div className="flex flex-col gap-3">
        {backLink}
        <LoadingState label={t('card.loading')} />
      </div>
    )
  }
  if (info.isError) {
    const notFound =
      info.error instanceof ApiError &&
      (info.error.status === 404 ||
        info.error.body.code === 'sandbox.not_found')
    if (notFound) {
      return (
        <div className="flex flex-col gap-3">
          {backLink}
          <EmptyState
            title={t('card.notFound')}
            hint={t('card.notFoundHint', { name })}
            action={
              <Button
                variant="secondary"
                onClick={() => void navigate({ to: '/sandboxes' })}
              >
                {t('card.toList')}
              </Button>
            }
          />
        </div>
      )
    }
    return (
      <div className="flex flex-col gap-3">
        {backLink}
        <ErrorCard error={sandboxErrorBody(info.error)} />
        <Button
          variant="secondary"
          size="sm"
          onClick={() => void info.refetch()}
        >
          {t('list.retry')}
        </Button>
      </div>
    )
  }

  const data = info.data
  const running = data.state === 'running'
  const statusLabel = running
    ? t('card.statusRunning')
    : data.state === 'stopped'
      ? t('card.statusStopped')
      : data.state || '—'
  const workspaces = infoWorkspaces(data)
  const hasWorkspaces = workspaces.length > 0
  const workspaceCount = Math.max(
    (data.workspace ? 1 : 0) + data.additionalWorkspaces.length,
    data.hostMounts.length,
  )
  const foldersSummary =
    workspaces.length > 0
      ? workspaces.slice(0, 2).join(', ')
      : t('card.noFolders')
  const isShell = data.agent === 'shell'
  const tabIds: TabId[] = [
    'overview',
    'ports',
    'network',
    'env',
    ...(isShell ? [] : (['provider'] as TabId[])),
    'certificates',
    'files',
    'journal',
    'state',
    'terminal',
  ]
  const tabItems = tabIds.map((id) => ({
    id,
    label: t(`card.tabs.${id}`),
  }))
  const matchedTemplate =
    templates.data === undefined
      ? null
      : matchSandboxTemplate(templates.data, {
          name: data.name,
          image: data.image,
        })
  const libraryImageId = matchedTemplate?.images[0] ?? null

  return (
    <article
      aria-label={t('card.title', { name })}
      className="flex flex-col gap-4"
    >
      {backLink}
      <header className="flex flex-col gap-2">
        <div className="flex flex-wrap items-center gap-3">
          <h1 className="m-0 flex-1 text-xl font-medium tracking-[-0.01em]">
            {t('card.title', { name })}
          </h1>
          <StatusBadge tone={running ? 'success' : 'neutral'}>
            {statusLabel}
          </StatusBadge>
          {data.uptime ? (
            <span className="sbx-mono text-sm text-fg-muted">
              {t('card.uptime', { uptime: data.uptime })}
            </span>
          ) : null}
        </div>
        <p className="sbx-muted m-0 flex flex-wrap gap-x-3 text-sm">
          <span>{t('card.agent', { agent: data.agent || '—' })}</span>
          <span>
            {t('card.resources', {
              resources: resourcesText(
                data.cpus,
                data.memory,
                i18n.language,
                t,
              ),
            })}
          </span>
          <span>{t('card.folders', { folders: foldersSummary })}</span>
        </p>
        <SandboxActions
          name={data.name}
          agent={data.agent}
          status={data.state}
          hasWorkspaces={hasWorkspaces}
          workspaceCount={workspaceCount}
          onRemoved={onRemoved}
        />
        {isShell ? (
          <p role="status" className="sbx-muted m-0 max-w-[70ch] text-sm">
            {t('card.shellNote')}
          </p>
        ) : null}
      </header>

      <Tabs
        items={tabItems}
        value={activeTab}
        onChange={selectTab}
        ariaLabel={t('card.tabs.aria')}
      >
        {activeTab === 'overview' ? <OverviewTab info={data} /> : null}
        {activeTab === 'ports' ? <SandboxPortsTab name={name} /> : null}
        {activeTab === 'network' ? <SandboxRulesPanel sandbox={name} /> : null}
        {activeTab === 'env' ? (
          <SandboxEnvView name={data.name} state={data.state} />
        ) : null}
        {activeTab === 'provider' ? (
          <SandboxProviderTab sandbox={data.name} state={data.state} />
        ) : null}
        {activeTab === 'certificates' ? (
          <SandboxCertificatesTab
            sandbox={data.name}
            state={data.state}
            imageId={libraryImageId}
          />
        ) : null}
        {activeTab === 'files' ? (
          <SandboxFilesTab name={name} info={data} />
        ) : null}
        {activeTab === 'journal' ? (
          <SandboxJournalTab name={name} info={data} />
        ) : null}
        {activeTab === 'state' ? <SandboxStateTab info={data} /> : null}
        {activeTab === 'terminal' ? (
          <SandboxTerminalTab name={name} info={data} />
        ) : null}
      </Tabs>
    </article>
  )
}
