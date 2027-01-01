// Панель здоровья окружения обзора (T-2.1.14, SC-01, FR-DASH-01, FR-GEN-12):
// сводная строка, строки не в норме с действиями и ссылка на все проверки
// в «Докторе»; предупреждение о версии sbx вне проверенного диапазона
// с перечнем скрытых функций.

import { useId, useState } from 'react'
import { Link, useNavigate } from '@tanstack/react-router'
import { useTranslation } from 'react-i18next'
import type { i18n as I18nInstance } from 'i18next'
import { TriangleAlert } from 'lucide-react'

import { toErrorBody } from '@/shared/api'
import { useUpdateSettings } from '@/shared/api/queries'
import { ApiErrorCard } from '@/features/network/ApiErrorCard'
import type {
  DaemonAction,
  EnvironmentHealth,
  HealthCheck,
} from '@/shared/api/domains/diagnostics'
import { useHealth, useRefreshHealth } from '@/features/diagnostics/use-health'
import { healthActionTarget } from '@/features/diagnostics/health-actions'
import { DaemonOperationView } from '@/features/diagnostics/DaemonOperationView'
import { useDaemonAction } from '@/features/diagnostics/use-daemon'
import { useVerifiedVersion } from '@/features/shell/version-features'
import {
  hiddenInSimpleMode,
  useSimpleInterface,
} from '@/features/shell/interface-mode'
import { SaveErrorCard } from '@/features/settings/SaveErrorCard'
import { formatSize } from '@/shared/lib/format'
import { useLocale } from '@/shared/lib/language'
import { Banner } from '@/shared/ui/banner'
import { Button } from '@/shared/ui/button'
import { StatusBadge, type StatusTone } from '@/shared/ui/status-badge'
import { EnvironmentNotice } from '@/features/shell/EnvironmentNotice'
import { ErrorCard, LoadingState } from '@/features/shell/states'

const PANEL_CHECK_IDS = [
  'sbx-version',
  'daemon',
  'auth',
  'virtualization',
  'policy',
  'telemetry',
  'disk',
  'approvals',
] as const

const ABNORMAL_STATUSES: ReadonlySet<HealthCheck['status']> = new Set([
  'warn',
  'fail',
  'unknown',
])

const STATUS_TONES: Record<HealthCheck['status'], StatusTone> = {
  ok: 'success',
  warn: 'warning',
  fail: 'danger',
  unknown: 'neutral',
  skipped: 'neutral',
}

const STATUS_LABEL_KEYS: Record<HealthCheck['status'], string> = {
  ok: 'statusOk',
  warn: 'statusWarn',
  fail: 'statusFail',
  unknown: 'statusUnknown',
  skipped: 'statusSkipped',
}

/** Текст сообщения ядра по коду: diagnostics, operations, common */
function healthText(
  i18next: I18nInstance,
  message: { code: string; params?: Record<string, unknown> },
  overrideParams?: Record<string, string | number>,
): string {
  const params = { ...message.params, ...overrideParams }
  for (const ns of ['diagnostics', 'operations', 'common'] as const) {
    const options = { ns, keySeparator: false as const, ...params }
    if (i18next.exists(message.code, options)) {
      return i18next.t(message.code, options)
    }
  }
  return i18next.t('message.unknown', {
    ns: 'operations',
    keySeparator: false,
    code: message.code,
  })
}

function isDiskCode(code: string): boolean {
  return (
    code.startsWith('health.detail.disk') ||
    code.startsWith('health.problem.disk')
  )
}

function displayParams(
  check: HealthCheck,
  lang: string,
): Record<string, string | number> | undefined {
  const free = check.detail.params?.['free'] ?? check.problem?.params?.['free']
  if (free !== undefined && (isDiskCode(check.detail.code) || check.problem)) {
    return {
      free: formatSize(Number(free), { lang }),
    }
  }
  return undefined
}

function CheckRow({
  check,
  onAction,
}: {
  check: HealthCheck
  onAction: (check: HealthCheck) => void
}) {
  const { t, i18n } = useTranslation(['overview', 'diagnostics'])
  const locale = useLocale()
  const params = displayParams(check, locale)
  const action = check.action
  const target = action ? healthActionTarget(action.code, action.params) : null
  const tone = STATUS_TONES[check.status]
  const labelKey = STATUS_LABEL_KEYS[check.status]

  return (
    <li
      className="flex flex-wrap items-start gap-x-3 gap-y-1 border-b border-line px-1 py-2.5 last:border-b-0"
      data-check-id={check.id}
    >
      <StatusBadge tone={tone} variant="pill" className="mt-0.5 flex-none">
        {t(labelKey, { ns: 'diagnostics' })}
      </StatusBadge>
      <div className="min-w-0 flex-1">
        <p className="m-0 text-md leading-snug">
          {t(`checks.${check.id}`, { ns: 'diagnostics' })}
        </p>
        {check.problem ? (
          <p
            className="m-0 text-sm leading-snug text-warning"
            data-testid="check-problem"
          >
            {healthText(i18n, check.problem, params)}
          </p>
        ) : (
          <p className="sbx-muted m-0 text-sm leading-snug">
            {healthText(i18n, check.detail, params)}
          </p>
        )}
      </div>
      {action && target ? (
        <Button variant="secondary" size="sm" onClick={() => onAction(check)}>
          {healthText(i18n, { code: action.code, params: action.params })}
        </Button>
      ) : null}
    </li>
  )
}

function PanelChecks({ health }: { health: EnvironmentHealth }) {
  const { t } = useTranslation('overview')
  const navigate = useNavigate()
  const refresh = useRefreshHealth()
  const daemonSubmit = useDaemonAction()
  const simple = useSimpleInterface()
  const updateSettings = useUpdateSettings()
  // Действие демона из строки: ход операции с журналом — под списком
  const [daemonOp, setDaemonOp] = useState<{
    action: DaemonAction
    id: string | null
  } | null>(null)
  const byId = new Map(health.checks.map((check) => [check.id, check]))
  const checks = PANEL_CHECK_IDS.map((id) => byId.get(id)).filter(
    (check): check is HealthCheck => check !== undefined,
  )
  const abnormal = checks.filter((check) => ABNORMAL_STATUSES.has(check.status))
  const hiddenInSimple = (check: HealthCheck) => {
    const target = healthActionTarget(
      check.action?.code ?? '',
      check.action?.params,
    )
    return target.kind === 'navigate' && hiddenInSimpleMode(target.to)
  }
  const visibleAbnormal = simple
    ? abnormal.filter((check) => !hiddenInSimple(check))
    : abnormal
  const hiddenCount = abnormal.length - visibleAbnormal.length
  const locale = useLocale()

  const runAction = (check: HealthCheck) => {
    const action = check.action
    if (!action) return
    const target = healthActionTarget(action.code, action.params)
    if (target.kind === 'refresh') {
      refresh.mutate()
    } else if (target.kind === 'daemon') {
      setDaemonOp({ action: target.action, id: null })
      daemonSubmit.mutate(target.action, {
        onSuccess: (op) => setDaemonOp({ action: target.action, id: op.id }),
      })
    } else if (target.kind === 'company') {
      // «Применить заново» профиля компании живёт на «Докторе»
      void navigate({ to: '/diagnostics' })
    } else {
      // Якорь раздела на странице-приёмнике («Освободить место» — блок места)
      void navigate({
        to: target.to,
        ...(target.search ? { search: target.search } : {}),
        ...(target.hash ? { hash: target.hash } : {}),
      })
    }
  }

  const sbxCheck = byId.get('sbx-version')
  const rawVersion =
    sbxCheck?.detail.params?.['version'] ?? health.sbx?.clientVersion ?? '—'
  const version = String(rawVersion).replace(/^v/, '')
  const statusOf = (id: string) => byId.get(id)?.status ?? 'unknown'
  const ok = (id: string) => statusOf(id) === 'ok'
  const disk = byId.get('disk')
  const diskFree = formatSize(Number(disk?.detail.params?.['free'] ?? 0), {
    lang: locale,
  })
  const summaryParts = [
    t('summary.sbx', { version }),
    ok('virtualization')
      ? t('summary.virtualizationOk')
      : t('summary.virtualizationBad'),
    ...(simple
      ? []
      : [
          ok('policy') ? t('summary.policyOk') : t('summary.policyBad'),
          ok('telemetry')
            ? t('summary.telemetryOk')
            : t('summary.telemetryBad'),
        ]),
    disk === undefined || disk.status === 'unknown' || disk.status === 'skipped'
      ? t('summary.diskUnknown')
      : t(disk.status === 'ok' ? 'summary.diskOk' : 'summary.diskBad', {
          free: diskFree,
        }),
  ]

  return (
    <>
      <p className="m-0 text-md" data-testid="health-summary">
        {summaryParts.join(' · ')}
      </p>
      {refresh.error ? (
        <ApiErrorCard
          title={t('healthRefreshFailed')}
          error={toErrorBody(refresh.error)}
          namespaces={['diagnostics', 'operations', 'common']}
          onRetry={() => refresh.mutate()}
        />
      ) : null}
      {visibleAbnormal.length > 0 ? (
        <ul
          className="sbx-surface m-0 list-none rounded-lg p-3"
          data-testid="health-problems"
        >
          {visibleAbnormal.map((check) => (
            <CheckRow key={check.id} check={check} onAction={runAction} />
          ))}
        </ul>
      ) : null}
      {hiddenCount > 0 ? (
        <>
          <p
            role="status"
            className="m-0 text-sm"
            data-testid="health-hidden-in-simple"
          >
            {t('hiddenInSimple', { count: hiddenCount })}{' '}
            <Button
              variant="ghost"
              size="sm"
              loading={updateSettings.isPending}
              onClick={() => updateSettings.mutate({ simpleInterface: false })}
            >
              {t('shell:simpleMode.switchToFull', { ns: 'shell' })}
            </Button>
          </p>
          {updateSettings.error ? (
            <SaveErrorCard error={updateSettings.error} />
          ) : null}
        </>
      ) : null}
      {daemonOp ? (
        <DaemonOperationView
          operationId={daemonOp.id}
          action={daemonOp.action}
          submitError={daemonSubmit.error}
        />
      ) : null}
      <p className="m-0 text-sm">
        <Link
          to="/diagnostics"
          className="underline underline-offset-2 hover:text-fg-muted"
        >
          {t('allChecksLink')}
        </Link>
      </p>
    </>
  )
}

function VersionWarning({
  version,
  range,
  features,
}: {
  version: string
  range: string
  features: ReadonlyArray<{ id: string; labelKey: string }>
}) {
  const { t } = useTranslation('overview')
  const [open, setOpen] = useState(false)
  return (
    <Banner
      icon={TriangleAlert}
      title={t('versionWarningTitle')}
      description={t('versionWarningText', { version, range })}
      action={
        <div className="flex flex-col items-start gap-2">
          <button
            type="button"
            className="cursor-pointer text-sm underline underline-offset-2 hover:text-fg-muted"
            aria-expanded={open}
            onClick={() => setOpen((value) => !value)}
            data-testid="hidden-features-link"
          >
            {t('hiddenFeatures')}
          </button>
          {open ? (
            <ul
              className="m-0 list-disc pl-5 text-sm"
              data-testid="hidden-features-list"
            >
              {features.map((feature) => (
                <li key={feature.id}>{t(feature.labelKey, { ns: 'shell' })}</li>
              ))}
            </ul>
          ) : null}
        </div>
      }
    />
  )
}

export function HealthPanel() {
  const { t } = useTranslation('overview')
  const titleId = useId()
  const health = useHealth()
  const verifiedVersion = useVerifiedVersion()
  const data = health.data

  return (
    <section aria-labelledby={titleId} className="flex flex-col gap-3">
      <h2 id={titleId} className="m-0 text-lg font-medium">
        {t('environment')}
      </h2>
      {health.isPending ? <LoadingState label={t('healthLoading')} /> : null}
      {health.isError ? (
        <div className="flex flex-col items-start gap-2">
          <p className="m-0 text-md font-medium">{t('healthError')}</p>
          <ErrorCard error={toErrorBody(health.error, 'internal.error')} />
          <Button
            variant="secondary"
            size="sm"
            onClick={() => void health.refetch()}
          >
            {t('healthRetry')}
          </Button>
        </div>
      ) : null}
      {data ? (
        <>
          {data.sbx === null ? <EnvironmentNotice kind="no_sbx" /> : null}
          {data.sbx?.verified === false ? (
            <VersionWarning
              version={data.sbx.clientVersion ?? '—'}
              range={data.sbx.verifiedRange ?? '—'}
              features={verifiedVersion.hiddenFeatures}
            />
          ) : null}
          <PanelChecks health={data} />
        </>
      ) : null}
    </section>
  )
}
