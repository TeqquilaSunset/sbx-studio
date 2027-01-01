// Карточка песочницы (SC-06, T-2.5.6, FR-SBX-06): шапка с именем,
// состоянием, временем работы, агентом, ресурсами и папками, действиями
// карточки и вкладками. Каждая вкладка грузит свои данные независимо при
// открытии: «Обзор» читает карточку и шаблоны, «Порты» — публикации,
// «Сеть» - правила песочницы, «Провайдер» - активный провайдер и смена
// операцией без пересборки, «Переменные» и «Сертификаты» - свои вкладки,
// «Файлы» - содержимое папки, «Журнал» - хвост журнала сервера агента,
// «Терминал» - внешнее окно терминала. Вкладки сервера агента видны только
// у работающей песочницы; для агента shell «Провайдер» скрыт (FR-AGT-02).
// Технические сведения inspect — в свёрнутом блоке «Подробности» на «Обзоре».

import { useState, type ReactNode } from 'react'
import { useNavigate, useSearch } from '@tanstack/react-router'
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
import { BackLink } from '@/features/shell/BackLink'
import { useBackAction } from '@/features/shell/use-back-action'
import { ErrorCard, LoadingState, NotFoundState } from '@/features/shell/states'
import { useEnvironment } from '@/features/shell/use-environment'
import { formatDateTime, formatNumber } from '@/shared/lib/format'
import { Button } from '@/shared/ui/button'
import { StatusBadge } from '@/shared/ui/status-badge'
import { Tabs } from '@/shared/ui/tabs'

import { sandboxErrorBody } from './error-body'
import { folderEntries, matchSandboxTemplate, memoryDisplay } from './model'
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
  'terminal',
]

function tabFromSearch(value: unknown): TabId | null {
  // Старые ссылки на вкладку «Состояние» открывают «Обзор» с «Подробностями»
  if (value === 'state') return 'overview'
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

function OverviewTab({
  info,
  openDetails = false,
}: {
  info: SandboxInfo
  openDetails?: boolean
}) {
  const { t, i18n } = useTranslation('sandboxes')
  const templates = useTemplates()
  const lang = i18n.language
  const [detailsOpen, setDetailsOpen] = useState(openDetails)
  const matched =
    templates.data === undefined
      ? null
      : matchSandboxTemplate(templates.data, {
          name: info.name,
          image: info.image,
        })
  const folders = folderEntries(info)
  return (
    <>
      <dl className="m-0 grid max-w-3xl grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-sm">
        <Row label={t('card.overview.image')}>
          <span className="sbx-mono">{info.image || '—'}</span>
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
        <Row label={t('card.overview.workspaces')}>
          {folders.length === 0 ? (
            <span className="sbx-muted">
              {t('card.overview.workspacesNone')}
            </span>
          ) : (
            <ul className="m-0 flex list-none flex-col gap-0.5 p-0">
              {folders.map((folder) => (
                <li key={folder.host} className="sbx-mono break-all">
                  {folder.host}
                  {folder.targets.length > 0
                    ? ` → ${folder.targets.join(', ')}`
                    : ''}
                  {folder.readOnly ? (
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
        <Row label={t('card.overview.network')}>
          <span className="sbx-mono">{info.network || '—'}</span>
        </Row>
      </dl>
      <details
        className="mt-4 rounded-sm border border-border bg-surface p-3"
        data-testid="sandbox-details"
        open={detailsOpen}
        onToggle={(event) => setDetailsOpen(event.currentTarget.open)}
      >
        <summary className="cursor-pointer font-medium">
          {t('card.overview.details')}
        </summary>
        <SandboxStateTab info={info} />
      </details>
    </>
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
  const selectedTab =
    requestedTab !== null && requestedTab !== tabState.searchTab
      ? requestedTab
      : tabState.tab
  const selectTab = (id: string) => {
    setTabState({ tab: id as TabId, searchTab: requestedTab })
    // Вкладка — в адресе заменой записи (FR-NAV-04): в историю не пишется,
    // возврат по истории открывает ту же вкладку
    void navigate({
      to: '/sandboxes/$name',
      params: { name },
      search: { tab: id },
      replace: true,
    })
  }
  const backAction = useBackAction({
    to: '/sandboxes',
    label: t('card.toList'),
  })

  const backLink = <BackLink to="/sandboxes" label={t('card.back')} />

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
        <NotFoundState
          title={t('card.notFound')}
          hint={t('card.notFoundHint', { name })}
          action={
            <Button variant="secondary" onClick={backAction.go}>
              {backAction.label}
            </Button>
          }
        />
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
  const folders = folderEntries(data)
  const hasWorkspaces = folders.length > 0
  const workspaceCount = folders.length
  const isShell = data.agent === 'shell'
  const tabIds: TabId[] = [
    'overview',
    'ports',
    'network',
    ...(running
      ? (['env', 'certificates', 'files', 'journal'] as TabId[])
      : []),
    ...(isShell ? [] : (['provider'] as TabId[])),
    'terminal',
  ]
  const tabItems = tabIds.map((id) => ({
    id,
    label: t(`card.tabs.${id}`),
  }))
  // Вкладка, которой сейчас нет (например «Файлы» у остановленной), — «Обзор»
  const activeTab = tabIds.includes(selectedTab) ? selectedTab : 'overview'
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
          <span
            title={
              folders.length > 0
                ? folders.map((folder) => folder.host).join('\n')
                : undefined
            }
          >
            {folders.length > 0
              ? t('card.foldersCount', { count: folders.length })
              : t('card.noFolders')}
            {folders.length > 0 ? (
              <span className="sr-only">
                {' '}
                {folders.map((folder) => folder.host).join(', ')}
              </span>
            ) : null}
          </span>
        </p>
        <SandboxActions
          name={data.name}
          agent={data.agent}
          status={data.state}
          hasWorkspaces={hasWorkspaces}
          workspaceCount={workspaceCount}
          onRemoved={onRemoved}
        />
      </header>

      <Tabs
        items={tabItems}
        value={activeTab}
        onChange={selectTab}
        ariaLabel={t('card.tabs.aria')}
      >
        {activeTab === 'overview' ? (
          // Старые ссылки ?tab=state открывают «Подробности» раскрытыми
          <OverviewTab info={data} openDetails={search.tab === 'state'} />
        ) : null}
        {activeTab === 'ports' ? (
          <SandboxPortsTab name={name} state={data.state} />
        ) : null}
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
        {activeTab === 'terminal' ? (
          <SandboxTerminalTab name={name} info={data} />
        ) : null}
      </Tabs>
    </article>
  )
}
