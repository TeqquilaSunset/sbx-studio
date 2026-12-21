// Экран «Сеть» (T-1.8.2, T-2.6): шапка с режимом глобальной политики
// (FR-NET-10), список и редактор сетевых групп, журнал отсечённых
// с действиями (FR-NET-05…07) и разделы пакета 3.2: проверка «что если»
// (FR-NET-09) и профили управления (FR-NET-11); у бейджа режима — смена
// режима и немедленное применение (FR-NET-10). Правила одной песочницы
// (FR-NET-04) с 21.12.2026 (T-3.10.9) живут в карточке песочницы — на
// «Сети» осталась строка перехода к ним (SandboxRulesLink).

import { useState } from 'react'
import { useTranslation } from 'react-i18next'

import { Button } from '@/shared/ui/button'
import { StatusBadge } from '@/shared/ui/status-badge'
import { ApprovalsPanel } from '@/features/network/ApprovalsPanel'
import { BlockedLogPanel } from '@/features/network/BlockedLogPanel'
import { GroupEditor } from '@/features/network/GroupEditor'
import { GroupList } from '@/features/network/GroupList'
import { NewGroupDialog } from '@/features/network/NewGroupDialog'
import { PolicyModeActions } from '@/features/network/PolicyModeActions'
import { PolicyProfilesSection } from '@/features/network/PolicyProfilesSection'
import { SandboxRulesLink } from '@/features/network/SandboxRulesLink'
import { WhatIfCheck } from '@/features/network/WhatIfCheck'
import { useGlobalPolicy } from '@/features/network/use-network'
import { EnvironmentNotice } from '@/features/shell/EnvironmentNotice'
import { LoadingState, Skeleton } from '@/features/shell/states'
import { useEnvironment } from '@/features/shell/use-environment'

function GlobalPolicy() {
  const { t } = useTranslation('network')
  const policy = useGlobalPolicy()
  if (policy.isPending) {
    return <p className="sbx-muted m-0 text-md">{t('policy.loading')}</p>
  }
  if (policy.isError || !policy.data) {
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
  const environment = useEnvironment()
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [isNew, setIsNew] = useState(false)
  const [creating, setCreating] = useState(false)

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
        <p className="sbx-muted m-0 max-w-[65ch] text-md">
          {t('groups.subtitle')}
        </p>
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

      {environment.kind === 'ok' ? (
        <>
          {/* Входящие разрешения (T-3.2.1, FR-NET-08, SC-14): первые —
              требуют ответа; раздел обновляется событием approval.updated */}
          <section
            aria-labelledby="network-approvals-heading"
            className="flex flex-col gap-3"
          >
            <h2
              id="network-approvals-heading"
              className="m-0 text-lg font-medium"
            >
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

          {/* Правила песочницы с 21.12.2026 — только в карточке (T-3.10.9):
              здесь строка перехода к правилам выбранной песочницы */}
          <section
            aria-labelledby="sandbox-rules-heading"
            className="flex flex-col gap-3"
          >
            <h2 id="sandbox-rules-heading" className="m-0 text-lg font-medium">
              {t('rules.title')}
            </h2>
            <p className="sbx-muted m-0 max-w-[70ch] text-md">
              {t('rules.subtitle')}
            </p>
            <SandboxRulesLink />
          </section>

          <section
            aria-labelledby="blocked-log-heading"
            className="flex flex-col gap-3"
          >
            <h2 id="blocked-log-heading" className="m-0 text-lg font-medium">
              {t('log.title')}
            </h2>
            <p className="sbx-muted m-0 max-w-[70ch] text-md">
              {t('log.subtitle')}
            </p>
            <BlockedLogPanel />
          </section>

          <section
            aria-labelledby="policy-profiles-heading"
            className="flex flex-col gap-3"
          >
            <h2
              id="policy-profiles-heading"
              className="m-0 text-lg font-medium"
            >
              {t('profiles.title')}
            </h2>
            <p className="sbx-muted m-0 max-w-[70ch] text-md">
              {t('profiles.subtitle')}
            </p>
            <PolicyProfilesSection />
          </section>
        </>
      ) : null}
    </section>
  )
}
