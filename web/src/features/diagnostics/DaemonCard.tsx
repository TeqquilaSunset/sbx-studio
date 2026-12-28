// Блок «Демон sbx» на экране «Доктор» (T-3.6.1, FR-DIA-07): состояние
// (запущен/остановлен, время работы) и действия — запуск без подтверждения,
// перезапуск и остановка с подтверждением второго класса (NFR-SEC-09):
// работающие песочницы будут остановлены, число — если список известен.

import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'

import { api, queryKeys } from '@/shared/api'
import type {
  DaemonAction,
  EnvironmentHealth,
} from '@/shared/api/domains/diagnostics'
import { DaemonOperationView } from './DaemonOperationView'
import { useDaemonAction, useDaemonOperation } from './use-daemon'
import { Button } from '@/shared/ui/button'
import { ConfirmDialog } from '@/shared/ui/confirm-dialog'

/** Состояние демона из проверки «Доктора» и сведений sbx */
function daemonViewOf(health: EnvironmentHealth): {
  running: boolean
  stopped: boolean
  uptime: string | null
} {
  const check = health.checks.find((item) => item.id === 'daemon')
  const rawUptime = check?.detail.params?.['uptime']
  const uptime =
    typeof rawUptime === 'string' && rawUptime !== '' ? rawUptime : null
  if (check === undefined) {
    return { running: false, stopped: false, uptime }
  }
  const running =
    check.status === 'ok' && check.detail.code !== 'health.detail.daemon_down'
  const stopped =
    check.status === 'fail' || check.detail.code === 'health.detail.daemon_down'
  return { running, stopped, uptime }
}

const ACTIVE_STATUSES = ['queued', 'running', 'cancelling']

export function DaemonCard({ health }: { health: EnvironmentHealth }) {
  const { t } = useTranslation('diagnostics')
  const [confirm, setConfirm] = useState<'restart' | 'stop' | null>(null)
  const [pending, setPending] = useState<{
    action: DaemonAction
    id: string | null
  } | null>(null)
  const submit = useDaemonAction()

  // Состояние и ход операции демонCard следит тем же запросом, что и
  // представление ниже: кеш общий, лишних обращений к ядру нет
  const operation = useDaemonOperation(pending?.id ?? null)
  const status = operation.data?.status
  const busy =
    submit.isPending ||
    (status !== undefined && ACTIVE_STATUSES.includes(status))

  // Число работающих песочниц — из общего запроса списка (кеш делится
  // с разделом песочниц); пока демон не отвечает, запрос не запускается
  const view = daemonViewOf(health)
  const sandboxes = useQuery({
    queryKey: queryKeys.sandboxes,
    queryFn: () => api.listSandboxes(),
    enabled: view.running,
    retry: 0,
  })
  const runningCount = sandboxes.data?.filter(
    (item) => item.status === 'running',
  ).length

  if (health.sbx === null) {
    // Без sbx демона нет: строка проверки объясняет, что установить sbx
    return null
  }

  const run = (action: DaemonAction) => {
    setConfirm(null)
    setPending({ action, id: null })
    submit.mutate(action, {
      onSuccess: (op) => setPending({ action, id: op.id }),
    })
  }

  const tone = view.running
    ? 'text-success'
    : view.stopped
      ? 'text-danger'
      : 'text-fg-muted'

  // Неизвестное число — список не прочитался (демон не отвечал); ноль —
  // известное «0 песочниц», а не «неизвестно»
  const sandboxesWarning =
    runningCount === undefined
      ? t('daemon.confirmSandboxesUnknown')
      : runningCount === 0
        ? t('daemon.confirmSandboxesZero')
        : t('daemon.confirmSandboxes', { count: runningCount })

  return (
    <section
      aria-label={t('daemon.title')}
      className="sbx-surface rounded-lg p-4"
      data-testid="daemon-card"
    >
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <h2 className="m-0 text-lg font-medium">{t('daemon.title')}</h2>
        <span
          className={`text-md font-medium ${tone}`}
          data-testid="daemon-state"
        >
          {view.running
            ? t('daemon.stateRunning')
            : view.stopped
              ? t('daemon.stateStopped')
              : t('daemon.stateUnknown')}
        </span>
        {view.running && view.uptime ? (
          <span className="sbx-muted text-sm">
            {t('daemon.uptime', { uptime: view.uptime })}
          </span>
        ) : null}
        <div className="ml-auto flex flex-wrap items-center gap-2">
          {view.running ? (
            <>
              <Button
                variant="secondary"
                size="sm"
                disabled={busy}
                onClick={() => setConfirm('restart')}
              >
                {t('daemon.restart')}
              </Button>
              <Button
                variant="secondary"
                size="sm"
                disabled={busy}
                onClick={() => setConfirm('stop')}
              >
                {t('daemon.stop')}
              </Button>
            </>
          ) : (
            <Button
              variant="primary"
              size="sm"
              disabled={busy}
              onClick={() => run('start')}
            >
              {t('daemon.start')}
            </Button>
          )}
        </div>
      </div>

      {pending ? (
        <div className="mt-3">
          <DaemonOperationView
            operationId={pending.id}
            action={pending.action}
            submitError={submit.error}
          />
        </div>
      ) : null}

      <ConfirmDialog
        open={confirm === 'restart'}
        onClose={() => setConfirm(null)}
        onConfirm={() => run('restart')}
        title={t('daemon.restartConfirmTitle')}
        description={t('daemon.restartConfirmText')}
        consequences={[sandboxesWarning]}
        confirmLabel={t('daemon.restart')}
      />
      <ConfirmDialog
        open={confirm === 'stop'}
        onClose={() => setConfirm(null)}
        onConfirm={() => run('stop')}
        destructive
        title={t('daemon.stopConfirmTitle')}
        description={t('daemon.stopConfirmText')}
        consequences={[sandboxesWarning]}
        confirmLabel={t('daemon.stop')}
      />
    </section>
  )
}
