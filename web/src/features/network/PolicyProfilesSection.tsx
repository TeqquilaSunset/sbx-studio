// Профили управления (T-3.2.5, FR-NET-11): список профилей удалённого
// управления с пометкой источника (origin/layer), выбранный профиль
// и его входящие политики. Без удалённого управления — пустое состояние.

import { useTranslation } from 'react-i18next'

import type {
  PolicyProfileView,
  ProfilePolicyView,
} from '@/shared/api/domains/network-inspect'
import { EmptyState, ErrorState, LoadingState } from '@/features/shell/states'
import { StatusBadge } from '@/shared/ui/status-badge'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/shared/ui/table'

import { usePolicyProfiles } from './use-network'

function PolicyRow({ policy }: { policy: ProfilePolicyView }) {
  const { t } = useTranslation('network')
  // Источник политики: откуда пришёл профиль и в каком он слое (10.57)
  const origin = [policy.origin, policy.layer]
    .filter((part) => part !== null && part !== undefined && part !== '')
    .join(' · ')
  return (
    <li className="flex flex-wrap items-baseline gap-2 text-md">
      {policy.decision !== null && policy.decision !== undefined ? (
        <StatusBadge
          tone={policy.decision === 'allow' ? 'success' : 'danger'}
          variant="pill"
        >
          {policy.decision === 'allow'
            ? t('rules.decisionAllow')
            : t('rules.decisionDeny')}
        </StatusBadge>
      ) : null}
      <span className="font-mono">{policy.name}</span>
      {policy.resourceType !== null && policy.resourceType !== undefined ? (
        <span className="text-fg-muted">{policy.resourceType}</span>
      ) : null}
      {origin !== '' ? <span className="text-fg-muted">({origin})</span> : null}
    </li>
  )
}

function ProfileRow({ profile }: { profile: PolicyProfileView }) {
  const { t } = useTranslation('network')
  const policies = profile.policies ?? []
  return (
    <TableRow>
      <TableCell>
        <span className="flex flex-wrap items-center gap-2">
          <span className="font-mono font-medium">{profile.name}</span>
          {profile.selected ? (
            <StatusBadge tone="success" variant="pill">
              {t('profiles.selected')}
            </StatusBadge>
          ) : null}
          <StatusBadge
            tone={profile.editable ? 'neutral' : 'warning'}
            variant="pill"
          >
            {profile.editable ? t('profiles.editable') : t('profiles.readOnly')}
          </StatusBadge>
        </span>
      </TableCell>
      <TableCell>
        {policies.length === 0 ? (
          <span className="text-fg-muted">{t('profiles.policiesNone')}</span>
        ) : (
          <ul className="m-0 flex list-none flex-col gap-1 p-0">
            {policies.map((policy, index) => (
              <PolicyRow key={index} policy={policy} />
            ))}
          </ul>
        )}
      </TableCell>
    </TableRow>
  )
}

export function PolicyProfilesSection() {
  const { t } = useTranslation('network')
  const profiles = usePolicyProfiles()

  if (profiles.isPending) {
    return <LoadingState label={t('profiles.loading')} />
  }
  if (profiles.isError) {
    return (
      <ErrorState
        error={profiles.error}
        retry={() => void profiles.refetch()}
      />
    )
  }

  const items = profiles.data.profiles ?? []

  if (items.length === 0) {
    return (
      <EmptyState title={t('profiles.empty')} hint={t('profiles.emptyHint')} />
    )
  }

  return (
    <div className="flex flex-col gap-3">
      <p className="sbx-muted m-0 max-w-[70ch] text-md">
        {t('profiles.subtitle')}
      </p>
      {profiles.data.rulesUnavailable ? (
        <p role="status" className="sbx-muted m-0 text-md">
          {t('profiles.rulesUnavailable')}
        </p>
      ) : null}
      <Table aria-label={t('profiles.title')}>
        <TableHeader>
          <TableRow>
            <TableHead scope="col">{t('profiles.title')}</TableHead>
            <TableHead scope="col">{t('ruleDetails.fieldPolicy')}</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {items.map((profile) => (
            <ProfileRow key={profile.name} profile={profile} />
          ))}
        </TableBody>
      </Table>
    </div>
  )
}
