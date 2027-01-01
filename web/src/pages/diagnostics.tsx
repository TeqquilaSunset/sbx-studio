// Экран «Доктор» (SC-18, T-2.1.10, FR-DIA-01..03): строка на проверку —
// значок статуса, название, значение или пояснение, при отклонении — что не
// в норме и кнопка действия; кнопка «Проверить снова»; сводка счётчиков.
// Блок «Демон sbx» (T-3.6.1, FR-DIA-07) показывает состояние демона и
// действия над ним; действие строки демона запускает операцию на месте.
// Ниже — сворачиваемый «Отчёт sbx diagnose»: тексты sbx показываются как есть.
// Состояния по 6.7: загрузка — скелет, ошибка — карточка, без sbx отчёт всё
// равно открывается (строка «sbx в PATH» показывает проблему). Уровень
// журнала демона с T-3.11.11 меняется не здесь, а в «Настройках sbx» (SC-22).

import { useState } from 'react'
import { useNavigate } from '@tanstack/react-router'
import { useTranslation } from 'react-i18next'
import {
  CheckCircle2,
  ChevronDown,
  CircleSlash,
  CircleAlert,
  CircleHelp,
  RefreshCw,
  XCircle,
} from 'lucide-react'
import type { LucideIcon } from 'lucide-react'

import {
  useDiagnoseReport,
  useHealth,
  useRefreshHealth,
} from '@/features/diagnostics/use-health'
import {
  diagnosticsText,
  healthMessageText,
} from '@/features/diagnostics/diagnostics-text'
import {
  healthActionTarget,
  type HealthActionTarget,
} from '@/features/diagnostics/health-actions'
import { checksBySeverity } from '@/features/diagnostics/health-order'
import { DaemonCard } from '@/features/diagnostics/DaemonCard'
import { DaemonOperationView } from '@/features/diagnostics/DaemonOperationView'
import { useDaemonAction } from '@/features/diagnostics/use-daemon'
import { CompanyOperationView } from '@/features/company/CompanyOperationView'
import { useApplyCompanyProfile } from '@/features/company/use-company-profile'
import { RegistryPathCheck } from '@/features/sbx-settings/RegistryPathCheck'
// --- пакет 3.6: обслуживание ---
import { MaintenanceSection } from '@/features/diagnostics/maintenance/MaintenanceSection'
// --- пакет 3.6: место, скорость, архив ---
import { ArchiveSection } from '@/features/diagnostics/archive-section'
import { DiskSection } from '@/features/diagnostics/disk-section'
import { SpeedSection } from '@/features/diagnostics/speed-section'
import type {
  DaemonAction,
  DiagnoseReport,
  EnvironmentHealth,
  HealthCheck,
} from '@/shared/api/domains/diagnostics'
import { toErrorBody } from '@/shared/api'
import { ApiErrorCard } from '@/features/network/ApiErrorCard'
import { formatDateTime, formatNumber, formatSize } from '@/shared/lib/format'
import { useLocale } from '@/shared/lib/language'
import { Button } from '@/shared/ui/button'
import { StatusBadge, type StatusTone } from '@/shared/ui/status-badge'
import { ErrorState, LoadingState } from '@/features/shell/states'

/** Ключи списка по id с номером повтора: id в ответе может повториться */
function uniqueKeys<T extends { id: string }>(
  items: readonly T[],
): Array<{ item: T; key: string }> {
  const seen = new Map<string, number>()
  return items.map((item) => {
    const count = (seen.get(item.id) ?? 0) + 1
    seen.set(item.id, count)
    return { item, key: `${item.id}#${count}` }
  })
}

/** Значок и тон строки проверки */
function statusView(status: HealthCheck['status']): {
  icon: LucideIcon
  tone: StatusTone
  labelKey: string
} {
  switch (status) {
    case 'ok':
      return { icon: CheckCircle2, tone: 'success', labelKey: 'statusOk' }
    case 'warn':
      return { icon: CircleAlert, tone: 'warning', labelKey: 'statusWarn' }
    case 'fail':
      return { icon: XCircle, tone: 'danger', labelKey: 'statusFail' }
    case 'skipped':
      return { icon: CircleSlash, tone: 'neutral', labelKey: 'statusSkipped' }
    default:
      return { icon: CircleHelp, tone: 'neutral', labelKey: 'statusUnknown' }
  }
}

/** Строка проверки: значок, название, значение или пояснение, действие */
function CheckRow({
  check,
  onAction,
}: {
  check: HealthCheck
  onAction: (target: HealthActionTarget) => void
}) {
  const { t, i18n } = useTranslation('diagnostics')
  const locale = useLocale()
  const view = statusView(check.status)
  const Icon = view.icon

  // Параметры сообщений: размер — через Intl (число байтов приходит из ядра)
  const code = check.detail.code
  const params =
    code === 'health.detail.disk_ok' || code === 'health.detail.disk_low'
      ? {
          free: formatSize(Number(check.detail.params?.['free'] ?? 0), {
            lang: locale,
          }),
        }
      : undefined

  const action = check.action
  const target = action
    ? healthActionTarget(action.code, action.params, check.id)
    : null
  // Пробу пути к реестру строка показывает сама — переход в настройки не нужен;
  // действие профиля компании без storeId в параметрах не показывается
  const hideAction =
    (check.id === 'registry' &&
      action?.code === 'health.action.open_sbx_settings') ||
    (target?.kind === 'company' && target.storeId === '')

  return (
    <li
      className="flex flex-wrap items-start gap-x-3 gap-y-1 border-b border-line px-1 py-2.5 last:border-b-0"
      data-check-id={check.id}
    >
      <span
        className="mt-0.5 flex-none"
        role="img"
        aria-label={t(view.labelKey)}
      >
        <Icon
          aria-hidden
          className={
            view.tone === 'success'
              ? 'text-success'
              : view.tone === 'warning'
                ? 'text-warning'
                : view.tone === 'danger'
                  ? 'text-danger'
                  : 'text-fg-muted'
          }
          size={18}
        />
      </span>
      <div className="min-w-0 flex-1">
        <p className="m-0 text-md leading-snug">{t(`checks.${check.id}`)}</p>
        {/* Строка состояния и пояснение не повторяют друг друга (6.1 п. 9):
            при проблеме показывается она, иначе — обычное пояснение */}
        {check.problem ? (
          <p
            className="m-0 text-sm leading-snug text-warning"
            data-testid="check-problem"
          >
            {healthMessageText(i18n, check.problem, params)}
          </p>
        ) : (
          <p className="sbx-muted m-0 text-sm leading-snug">
            {healthMessageText(i18n, check.detail, params)}
          </p>
        )}
      </div>
      {action && target && !hideAction ? (
        <Button
          variant="secondary"
          size="sm"
          onClick={() => {
            // Действие демона и «Проверить снова» обрабатывает экран;
            // остальные цели — переходы по маршрутам
            onAction(target)
          }}
        >
          {diagnosticsText(i18n, { code: action.code, params: action.params })}
        </Button>
      ) : null}
      {check.id === 'registry' ? (
        <div className="w-full pt-2">
          <RegistryPathCheck />
        </div>
      ) : null}
    </li>
  )
}

/** Сводка счётчиков по статусам (SC-18) */
function Summary({ health }: { health: EnvironmentHealth }) {
  const { t } = useTranslation('diagnostics')
  const summary = health.summary
  return (
    <div
      className="flex flex-wrap items-center gap-x-4 gap-y-1"
      data-testid="health-summary"
    >
      <StatusBadge tone="success" variant="pill" count={summary.ok}>
        {t('summaryOk')}
      </StatusBadge>
      <StatusBadge tone="warning" variant="pill" count={summary.warn}>
        {t('summaryWarn')}
      </StatusBadge>
      <StatusBadge tone="danger" variant="pill" count={summary.fail}>
        {t('summaryFail')}
      </StatusBadge>
      <StatusBadge tone="neutral" variant="pill" count={summary.unknown}>
        {t('summaryUnknown')}
      </StatusBadge>
      <StatusBadge tone="neutral" variant="pill" count={summary.skipped}>
        {t('summarySkipped')}
      </StatusBadge>
    </div>
  )
}

/** Сворачиваемый отчёт `sbx diagnose`: тексты CLI как есть (FR-DIA-02) */
function DiagnoseSection() {
  const { t } = useTranslation('diagnostics')
  const report = useDiagnoseReport()

  return (
    <details
      className="sbx-surface mt-6 rounded-lg"
      data-testid="diagnose-report"
    >
      <summary className="flex cursor-pointer list-none items-center gap-2 p-4 text-md font-medium">
        <ChevronDown aria-hidden size={18} />
        {t('reportTitle')}
        {report.data ? (
          <span className="sbx-muted ml-auto font-mono text-sm">
            {t('reportCounts', {
              pass: report.data.summary.pass,
              warn: report.data.summary.warn,
              fail: report.data.summary.fail,
              skip: report.data.summary.skip,
            })}
          </span>
        ) : null}
      </summary>
      {report.isPending ? <LoadingState label={t('slowLoading')} /> : null}
      {report.isError ? (
        <ErrorState error={report.error} retry={() => void report.refetch()} />
      ) : null}
      {report.data ? <DiagnoseTable report={report.data} /> : null}
    </details>
  )
}

function DiagnoseTable({ report }: { report: DiagnoseReport }) {
  const { t } = useTranslation('diagnostics')
  return (
    <div className="overflow-x-auto px-4 pb-4">
      <table
        className="w-full border-collapse text-sm"
        data-testid="diagnose-table"
      >
        <thead>
          <tr className="text-left sbx-muted">
            <th
              scope="col"
              className="border-b border-line py-2 pr-3 font-medium"
            >
              {t('reportColumnStatus')}
            </th>
            <th
              scope="col"
              className="border-b border-line py-2 pr-3 font-medium"
            >
              {t('reportColumnName')}
            </th>
            <th
              scope="col"
              className="border-b border-line py-2 pr-3 font-medium"
            >
              {t('reportColumnMessage')}
            </th>
            <th
              scope="col"
              className="border-b border-line py-2 pr-3 font-medium"
            >
              {t('reportColumnDetail')}
            </th>
            <th scope="col" className="border-b border-line py-2 font-medium">
              {t('reportColumnHint')}
            </th>
          </tr>
        </thead>
        <tbody>
          {uniqueKeys(report.checks).map(({ item: check, key }) => (
            <tr key={key} className="align-top">
              <td className="border-b border-line py-2 pr-3 font-mono">
                {t(`reportStatus.${check.status}`, {
                  defaultValue: check.status,
                })}
              </td>
              <td className="border-b border-line py-2 pr-3">{check.name}</td>
              <td className="border-b border-line py-2 pr-3">
                {check.message}
              </td>
              <td className="sbx-muted border-b border-line py-2 pr-3">
                {check.detail}
              </td>
              <td className="sbx-muted border-b border-line py-2">
                {check.hint}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

/** Группы проверок: проблемы открыты, «не проверялось» и «в норме» свёрнуты */
function HealthCheckGroups({
  checks,
  onAction,
}: {
  checks: HealthCheck[]
  onAction: (target: HealthActionTarget) => void
}) {
  const { t } = useTranslation('diagnostics')
  const locale = useLocale()
  const ordered = checksBySeverity(checks)
  const open = ordered.filter(
    (check) => check.status !== 'skipped' && check.status !== 'ok',
  )
  const skipped = ordered.filter((check) => check.status === 'skipped')
  const ok = ordered.filter((check) => check.status === 'ok')
  const count = (value: number) =>
    formatNumber(value, { lang: locale, grouping: true })
  return (
    <>
      <ul
        className="sbx-surface m-0 list-none rounded-lg p-3"
        data-testid="health-checks"
      >
        {uniqueKeys(open).map(({ item: check, key }) => (
          <CheckRow key={key} check={check} onAction={onAction} />
        ))}
      </ul>
      {skipped.length > 0 ? (
        <details
          className="sbx-surface rounded-lg p-3"
          data-testid="health-skipped"
        >
          <summary className="cursor-pointer text-md font-medium">
            {t('skippedSummary', { count: count(skipped.length) })}
          </summary>
          <ul className="m-0 list-none p-0">
            {uniqueKeys(skipped).map(({ item: check, key }) => (
              <CheckRow key={key} check={check} onAction={onAction} />
            ))}
          </ul>
        </details>
      ) : null}
      {ok.length > 0 ? (
        <details className="sbx-surface rounded-lg p-3" data-testid="health-ok">
          <summary className="cursor-pointer text-md font-medium">
            {t('okSummary', { count: count(ok.length) })}
          </summary>
          <ul className="m-0 list-none p-0">
            {uniqueKeys(ok).map(({ item: check, key }) => (
              <CheckRow key={key} check={check} onAction={onAction} />
            ))}
          </ul>
        </details>
      ) : null}
    </>
  )
}

export function DiagnosticsPage() {
  const { t } = useTranslation(['diagnostics', 'common'])
  const locale = useLocale()
  const health = useHealth()
  const refresh = useRefreshHealth()
  const navigate = useNavigate()
  const daemonSubmit = useDaemonAction()
  // Действие демона из строки проверки: операция с ходом под списком
  const [daemonRowOp, setDaemonRowOp] = useState<{
    action: DaemonAction
    id: string | null
  } | null>(null)
  const companySubmit = useApplyCompanyProfile()
  // «Применить заново» профиля компании (FR-REG-14): операция company.apply
  // с ходом под списком; по завершении здоровье перечитывается
  const [companyOp, setCompanyOp] = useState<{
    storeId: string
    id: string | null
  } | null>(null)

  // Полная проверка, включая сетевые пробы; кеш запроса обновит мутация
  const recheck = () => {
    refresh.mutate()
  }
  const refreshError = refresh.isError ? toErrorBody(refresh.error) : null
  const checked = health.data ? new Date(health.data.checkedAt) : null
  const checkedText =
    health.data === undefined
      ? ''
      : t('checkedAt', {
          date:
            checked !== null && !Number.isNaN(checked.getTime())
              ? formatDateTime(checked, { lang: locale })
              : health.data.checkedAt,
        })

  const runAction = (target: HealthActionTarget) => {
    if (target.kind === 'refresh') {
      // «Проверить снова» — обновление состояния окружения
      recheck()
    } else if (target.kind === 'daemon') {
      setDaemonRowOp({ action: target.action, id: null })
      daemonSubmit.mutate(target.action, {
        onSuccess: (op) => setDaemonRowOp({ action: target.action, id: op.id }),
      })
    } else if (target.kind === 'company') {
      if (target.storeId === '') return
      const storeId = target.storeId
      setCompanyOp({ storeId, id: null })
      companySubmit.mutate(storeId, {
        onSuccess: (op) => setCompanyOp({ storeId, id: op.id }),
      })
    } else if (target.search || target.hash) {
      void navigate({
        to: target.to,
        ...(target.search ? { search: target.search } : {}),
        ...(target.hash ? { hash: target.hash } : {}),
      })
    } else {
      void navigate({ to: target.to })
    }
  }

  return (
    <section aria-label={t('title')} className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <h1 className="m-0 text-xl font-medium tracking-[-0.01em]">
          {t('title')}
        </h1>
        {health.data ? (
          <div
            className="flex flex-wrap items-center gap-2 text-sm"
            data-testid="health-meta"
          >
            <span className="sbx-muted">{checkedText}</span>
            {health.data.cached ? (
              <span className="sbx-chip" data-tone="warning">
                {t('cached')}
              </span>
            ) : null}
          </div>
        ) : null}
        <Button
          variant="secondary"
          size="sm"
          className="ml-auto"
          onClick={recheck}
          disabled={refresh.isPending}
          title={t('refreshAria')}
        >
          <RefreshCw
            aria-hidden
            className={refresh.isPending ? 'animate-spin' : undefined}
          />
          {refresh.isPending ? t('refreshing') : t('refresh')}
        </Button>
      </div>

      {refreshError !== null ? (
        <div
          className="flex flex-col items-start gap-2"
          data-testid="refresh-error"
        >
          <ApiErrorCard
            title={t('refreshFailedTitle')}
            error={refreshError}
            namespaces={['diagnostics', 'operations', 'common']}
          />
          <Button variant="secondary" size="sm" onClick={recheck}>
            {t('common:actions.retry')}
          </Button>
        </div>
      ) : null}

      {health.isPending ? <LoadingState label={t('slowLoading')} /> : null}
      {health.isError ? (
        <ErrorState error={health.error} retry={() => void health.refetch()} />
      ) : null}

      {health.data ? (
        <>
          <DaemonCard health={health.data} />
          <Summary health={health.data} />
          <HealthCheckGroups checks={health.data.checks} onAction={runAction} />
          {daemonRowOp ? (
            <DaemonOperationView
              operationId={daemonRowOp.id}
              action={daemonRowOp.action}
              submitError={daemonSubmit.error}
            />
          ) : null}
          {companyOp ? (
            <CompanyOperationView
              operationId={companyOp.id}
              storeId={companyOp.storeId}
              pending={companySubmit.isPending}
              submitError={companySubmit.error}
            />
          ) : null}
        </>
      ) : null}

      {/* --- пакет 3.6: место, скорость, архив --- */}
      <DiskSection />
      <SpeedSection />
      <ArchiveSection />

      {/* --- пакет 3.6: обслуживание --- (выход, обновление, сброс): опасные
          действия — в конце экрана, после блоков места, скорости и архива */}
      {health.data ? <MaintenanceSection health={health.data} /> : null}

      {/* Отчёт sbx diagnose открывается и без sbx: ядро отвечает кодом ошибки */}
      <DiagnoseSection />
    </section>
  )
}
