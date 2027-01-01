// Экран «Сеть» (T-1.8.2, T-2.6, T-3.12.29): шапка с режимом глобальной
// политики (FR-NET-10), вкладки «Группы» (сетевые группы и профили
// управления, FR-NET-11), «Доступ» (входящие разрешения FR-NET-08 и проверка
// «что если» FR-NET-09) и «Журнал» (отсечённые хосты FR-NET-05…07). Вкладка
// хранится в адресе: ?tab=groups|access|log. Правила одной песочницы
// (FR-NET-04) живут только в её карточке на вкладке «Сеть».

import { useState } from 'react'
import { useNavigate, useSearch } from '@tanstack/react-router'
import { useTranslation } from 'react-i18next'

import { Banner } from '@/shared/ui/banner'
import { Button } from '@/shared/ui/button'
import { StatusBadge } from '@/shared/ui/status-badge'
import { Tabs } from '@/shared/ui/tabs'
import { ApprovalsPanel } from '@/features/network/ApprovalsPanel'
import { ApiErrorCard, errorBodyOf } from '@/features/network/ApiErrorCard'
import { BlockedLogPanel } from '@/features/network/BlockedLogPanel'
import { GroupEditor } from '@/features/network/GroupEditor'
import { GroupList } from '@/features/network/GroupList'
import { NewGroupDialog } from '@/features/network/NewGroupDialog'
import { PolicyModeActions } from '@/features/network/PolicyModeActions'
import { PolicyProfilesSection } from '@/features/network/PolicyProfilesSection'
import { WhatIfCheck } from '@/features/network/WhatIfCheck'
import { useGlobalPolicy } from '@/features/network/use-network'
import { EnvironmentNotice } from '@/features/shell/EnvironmentNotice'
import { useSimpleInterface } from '@/features/shell/interface-mode'
import { LoadingState, Skeleton } from '@/features/shell/states'
import { useEnvironment } from '@/features/shell/use-environment'
import { useDraftScope } from '@/features/shell/use-draft-form'
import { removeDraft, useDraftKeys } from '@/shared/lib/draft-store'

// Полный режим — три вкладки; режим сотрудника — «Доступ» (по умолчанию) и
// «Журнал», вкладка «Группы» скрыта (FR-APP-11, 13.11.2)
const FULL_TAB_IDS = ['groups', 'access', 'log'] as const
const SIMPLE_TAB_IDS = ['access', 'log'] as const
type TabId = (typeof FULL_TAB_IDS)[number]

const TAB_LABELS: Readonly<Record<TabId, string>> = {
  groups: 'tabs.groups',
  access: 'tabs.access',
  log: 'tabs.log',
}

const GROUP_DRAFT_PREFIX = 'network-group:'

function validTab(value: unknown): TabId | null {
  return typeof value === 'string' &&
    (FULL_TAB_IDS as readonly string[]).includes(value)
    ? (value as TabId)
    : null
}

function GlobalPolicy() {
  const { t } = useTranslation('network')
  const policy = useGlobalPolicy()
  if (policy.isPending) {
    return <p className="sbx-muted m-0 text-md">{t('policy.loading')}</p>
  }
  if (policy.isError) {
    return (
      <ApiErrorCard
        title={t('policy.unavailable')}
        error={errorBodyOf(policy.error)}
        namespaces={['network', 'diagnostics']}
        onRetry={() => void policy.refetch()}
        showDiagnostics
      />
    )
  }
  if (!policy.data) {
    return (
      <p className="sbx-muted m-0 text-md" role="status">
        {t('policy.unavailable')}
      </p>
    )
  }
  const mode = policy.data.mode
  const modeLabel =
    mode === 'deny-all'
      ? t('policy.modeDenyAll')
      : mode === 'allow-all'
        ? t('policy.modeAllowAll')
        : mode === 'balanced'
          ? t('policy.modeBalanced')
          : mode === 'not_initialized'
            ? t('policy.modeNotInitialized')
            : t('policy.modeUnknown')
  // Без политики сеть песочниц открыта: состояние опаснее режима «разрешено всё».
  const tone =
    mode === 'deny-all'
      ? 'success'
      : mode === 'allow-all' || mode === 'not_initialized'
        ? 'danger'
        : 'neutral'
  return (
    <p className="m-0 flex items-center gap-2 text-md" role="status">
      <span>{t('policy.label')}:</span>
      <StatusBadge tone={tone} variant="pill">
        {modeLabel}
      </StatusBadge>
    </p>
  )
}

export function NetworkPage() {
  const { t } = useTranslation('network')
  const { t: tShell } = useTranslation('shell')
  const navigate = useNavigate()
  const search = useSearch({ strict: false }) as { tab?: unknown }
  const simple = useSimpleInterface()
  const tabIds: readonly TabId[] = simple ? SIMPLE_TAB_IDS : FULL_TAB_IDS
  // Вкладка из адреса, недопустимая в текущем режиме, заменяется первой
  // доступной (в режиме сотрудника — «Доступ»)
  const requestedTab = validTab(search.tab)
  const tab =
    requestedTab !== null && tabIds.includes(requestedTab)
      ? requestedTab
      : (tabIds[0] ?? 'access')
  const environment = useEnvironment()
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [isNew, setIsNew] = useState(false)
  const [creating, setCreating] = useState(false)
  const draftScope = useDraftScope()
  const groupDraftKeys = useDraftKeys(draftScope).filter((key) =>
    key.startsWith(GROUP_DRAFT_PREFIX),
  )

  if (selectedId !== null) {
    return (
      <section aria-label={t('title')}>
        <GroupEditor
          id={selectedId}
          isNew={isNew}
          onBack={() => {
            setSelectedId(null)
            setIsNew(false)
          }}
        />
      </section>
    )
  }

  const selectTab = (id: string) => {
    void navigate({ to: '/network', search: { tab: id }, replace: true })
  }

  /** Продолжить незаконченную правку: первый черновик группы или новая группа */
  const continueGroupDraft = () => {
    const key = groupDraftKeys[0]
    if (key === undefined) return
    const draftKey = key.slice(GROUP_DRAFT_PREFIX.length)
    if (draftKey === 'new') {
      setCreating(true)
      return
    }
    setIsNew(false)
    setSelectedId(draftKey)
  }

  const discardGroupDrafts = () => {
    for (const key of groupDraftKeys) removeDraft(draftScope, key)
  }

  const groupsSection = (
    <section
      aria-labelledby="network-groups-heading"
      className="flex flex-col gap-3"
    >
      <div className="flex flex-wrap items-center gap-3">
        <h2
          id="network-groups-heading"
          className="m-0 flex-1 text-lg font-medium"
        >
          {t('groups.title')}
        </h2>
        <Button variant="secondary" onClick={() => setCreating(true)}>
          {t('list.create')}
        </Button>
      </div>
      {groupDraftKeys.length > 0 ? (
        <Banner
          title={t('groups.draftTitle')}
          description={t('groups.draftText')}
          action={
            <div className="flex flex-wrap items-center gap-2">
              <Button variant="primary" size="sm" onClick={continueGroupDraft}>
                {t('groups.draftContinue')}
              </Button>
              <Button
                variant="secondary"
                size="sm"
                onClick={discardGroupDrafts}
              >
                {t('groups.draftDiscard')}
              </Button>
            </div>
          }
        />
      ) : null}
      <GroupList
        onOpen={(id) => setSelectedId(id)}
        onCreate={() => setCreating(true)}
      />
      <NewGroupDialog
        open={creating}
        onClose={() => setCreating(false)}
        onCreated={(id) => {
          setCreating(false)
          setSelectedId(id)
          setIsNew(true)
        }}
      />
    </section>
  )

  const groupsTab = (
    <div className="flex flex-col gap-8">
      {groupsSection}
      <section
        aria-labelledby="policy-profiles-heading"
        className="flex flex-col gap-3"
      >
        <h2 id="policy-profiles-heading" className="m-0 text-lg font-medium">
          {t('profiles.title')}
        </h2>
        <PolicyProfilesSection />
      </section>
    </div>
  )

  const accessTab = (
    <div className="flex flex-col gap-8">
      {/* Входящие разрешения (T-3.2.1, FR-NET-08, SC-14): первые —
          требуют ответа; раздел обновляется событием approval.updated */}
      <section
        aria-labelledby="network-approvals-heading"
        className="flex flex-col gap-3"
      >
        <h2 id="network-approvals-heading" className="m-0 text-lg font-medium">
          {t('approvals.title')}
        </h2>
        <p className="sbx-muted m-0 max-w-[70ch] text-md">
          {t('approvals.subtitle')}
        </p>
        <ApprovalsPanel />
      </section>

      <section
        aria-labelledby="what-if-heading"
        className="flex flex-col gap-3"
      >
        <h2 id="what-if-heading" className="m-0 text-lg font-medium">
          {t('check.title')}
        </h2>
        <p className="sbx-muted m-0 max-w-[70ch] text-md">
          {t('check.subtitle')}
        </p>
        <WhatIfCheck />
      </section>
    </div>
  )

  const logTab = (
    <section
      aria-labelledby="blocked-log-heading"
      className="flex flex-col gap-3"
    >
      <h2 id="blocked-log-heading" className="m-0 text-lg font-medium">
        {t('log.title')}
      </h2>
      <p className="sbx-muted m-0 max-w-[70ch] text-md">{t('log.subtitle')}</p>
      <BlockedLogPanel />
    </section>
  )

  return (
    <section aria-label={t('title')} className="flex flex-col gap-8">
      <div className="flex flex-col gap-2">
        <div className="flex flex-wrap items-center gap-3">
          <h1 className="m-0 flex-1 text-xl font-medium tracking-[-0.01em]">
            {t('title')}
          </h1>
          {environment.kind === 'loading' ? (
            <Skeleton width="12rem" />
          ) : environment.kind === 'ok' ? (
            <>
              <GlobalPolicy />
              <PolicyModeActions />
            </>
          ) : null}
        </div>
        <p className="sbx-muted m-0 max-w-[65ch] text-md">{t('subtitle')}</p>
      </div>

      {environment.kind === 'loading' ? (
        <LoadingState label={tShell('environment.loading')} />
      ) : environment.kind !== 'ok' ? (
        <EnvironmentNotice kind={environment.kind} />
      ) : null}

      {environment.kind === 'ok' ? (
        <Tabs
          items={tabIds.map((id) => ({ id, label: t(TAB_LABELS[id]) }))}
          value={tab}
          onChange={selectTab}
          ariaLabel={t('tabs.label')}
        >
          {tab === 'groups' && !simple ? groupsTab : null}
          {tab === 'access' ? accessTab : null}
          {tab === 'log' ? logTab : null}
        </Tabs>
      ) : simple ? null : (
        groupsSection
      )}
    </section>
  )
}
