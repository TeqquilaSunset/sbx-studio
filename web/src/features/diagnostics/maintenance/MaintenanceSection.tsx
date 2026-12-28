// Блок «Обслуживание sbx» на «Докторе» (пакет 3.6): выход из Docker
// (T-3.6.5, FR-DIA-12), обновление (T-3.6.8, FR-DIA-10) и сброс
// (T-3.6.6, FR-DIA-08). Выход и обновление — подтверждение второго класса
// с числом работающих песочниц (как в блоке демона); сброс — мастер с
// двойным подтверждением. Ход операции показывается на месте, после
// успеха сброс ведёт на мастер первого запуска. В демо-режиме действия
// скрыты с пояснением.

import { useEffect, useRef, useState } from 'react'
import { useNavigate, useRouter } from '@tanstack/react-router'
import { useQuery } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'

import { api, queryKeys } from '@/shared/api'
import type { EnvironmentHealth } from '@/shared/api/domains/diagnostics'
import { useSystemStatus } from '@/shared/api/queries'
import { Button } from '@/shared/ui/button'
import { ConfirmDialog } from '@/shared/ui/confirm-dialog'

import { MaintenanceOperationView } from './MaintenanceOperationView'
import { ResetWizard } from './ResetWizard'
import {
  daemonRunning,
  useMaintenanceAction,
  useMaintenanceOperation,
  useRefreshAfterMaintenanceOperation,
  type MaintenanceAction,
} from './use-maintenance'

const ACTIVE_STATUSES = ['queued', 'running', 'cancelling']

export function MaintenanceSection({ health }: { health: EnvironmentHealth }) {
  const { t } = useTranslation('diagnostics')
  const navigate = useNavigate()
  const router = useRouter()
  const demo = useSystemStatus().data?.demo === true
  const [confirm, setConfirm] = useState<'logout' | 'update' | null>(null)
  const [resetOpen, setResetOpen] = useState(false)
  const [pending, setPending] = useState<{
    action: MaintenanceAction
    id: string | null
  } | null>(null)
  const submit = useMaintenanceAction()

  // Число работающих песочниц — из общего запроса списка (кеш делится
  // с разделом песочниц); пока демон не отвечает, запрос не запускается
  const daemonUp = daemonRunning(health)
  const sandboxes = useQuery({
    queryKey: queryKeys.sandboxes,
    queryFn: () => api.listSandboxes(),
    enabled: daemonUp,
    retry: 0,
  })
  const runningCount = sandboxes.data?.filter(
    (item) => item.status === 'running',
  ).length
  const stoppedCount = sandboxes.data?.filter(
    (item) => item.status === 'stopped',
  ).length

  // Ход операции следит тот же запрос, что и представление ниже
  const operation = useMaintenanceOperation(pending?.id ?? null)
  useRefreshAfterMaintenanceOperation(operation.data)

  // Якорь #maintenance из строки «sbx-version» («Обновить sbx»): блок в поле
  // зрения при входе и при повторном действии на самом «Докторе»
  useEffect(() => {
    const scroll = () =>
      document.getElementById('maintenance')?.scrollIntoView({ block: 'start' })
    let timer: number | undefined
    const scrollToMaintenance = () => {
      if (router.state.location.hash !== 'maintenance') return
      scroll()
      window.clearTimeout(timer)
      timer = window.setTimeout(scroll, 800)
    }
    scrollToMaintenance()
    const unsubscribe = router.subscribe('onResolved', scrollToMaintenance)
    return () => {
      unsubscribe()
      window.clearTimeout(timer)
    }
  }, [router])

  // После успешного сброса — на мастер первого запуска: он доведёт
  // окружение до готовности (вход, политика, телеметрия, SSH)
  const navigated = useRef(false)
  useEffect(() => {
    const data = operation.data
    if (data?.type !== 'system.reset') {
      navigated.current = false
      return
    }
    if (data.status === 'succeeded' && !navigated.current) {
      navigated.current = true
      void navigate({ to: '/onboarding' })
    }
  }, [operation.data, navigate])

  if (health.sbx === null) {
    // Без sbx обслуживать нечего: строка проверки объясняет ограниченный режим
    return null
  }

  const status = operation.data?.status
  const busy =
    submit.isPending ||
    (status !== undefined && ACTIVE_STATUSES.includes(status))

  const run = (
    action: MaintenanceAction,
    body?: { preserveSecrets: boolean },
  ) => {
    setConfirm(null)
    setResetOpen(false)
    setPending({ action, id: null })
    submit.mutate(
      { action, body },
      {
        onSuccess: (op) => setPending({ action, id: op.id }),
      },
    )
  }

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
      id="maintenance"
      aria-label={t('maintenance.title')}
      className="sbx-surface rounded-lg p-4"
      data-testid="maintenance-card"
    >
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <h2 className="m-0 text-lg font-medium">{t('maintenance.title')}</h2>
      </div>
      <p className="sbx-muted m-0 mt-1 max-w-[70ch] text-md">
        {t('maintenance.description')}
      </p>

      {demo ? (
        <p role="status" className="sbx-muted m-0 mt-2 text-md">
          {t('maintenance.demo')}
        </p>
      ) : (
        <>
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <Button
              variant="secondary"
              size="sm"
              disabled={busy}
              onClick={() => setConfirm('logout')}
            >
              {t('maintenance.logout.action')}
            </Button>
            <Button
              variant="secondary"
              size="sm"
              disabled={busy}
              onClick={() => setConfirm('update')}
            >
              {t('maintenance.update.action')}
            </Button>
            <Button
              variant="destructive"
              size="sm"
              disabled={busy}
              onClick={() => setResetOpen(true)}
            >
              {t('maintenance.reset.action')}
            </Button>
          </div>

          {pending ? (
            <div className="mt-3" data-testid="maintenance-operation">
              <MaintenanceOperationView
                operationId={pending.id}
                action={pending.action}
                submitError={submit.error}
              />
            </div>
          ) : null}
        </>
      )}

      <ConfirmDialog
        open={confirm === 'logout'}
        onClose={() => setConfirm(null)}
        onConfirm={() => run('logout')}
        destructive
        title={t('maintenance.logout.confirmTitle')}
        description={t('maintenance.logout.confirmText')}
        consequences={[
          sandboxesWarning,
          t('maintenance.logout.consequenceSignIn'),
        ]}
        confirmLabel={t('maintenance.logout.action')}
      />
      <ConfirmDialog
        open={confirm === 'update'}
        onClose={() => setConfirm(null)}
        onConfirm={() => run('update')}
        destructive
        title={t('maintenance.update.confirmTitle')}
        description={t('maintenance.update.confirmText')}
        consequences={[
          sandboxesWarning,
          t('maintenance.update.consequenceDaemon'),
        ]}
        confirmLabel={t('maintenance.update.action')}
      />
      <ResetWizard
        open={resetOpen}
        onClose={() => setResetOpen(false)}
        health={health}
        runningCount={runningCount}
        stoppedCount={stoppedCount}
        onSubmit={(body) => run('reset', body)}
      />
    </section>
  )
}
