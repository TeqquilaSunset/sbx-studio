// Баннер «Требуется перезапуск демона» (FR-SET-02, T-3.6.10): изменение
// настройки с requiresRestart подействует после перезапуска демона sbx.
// Перезапуск — существующая операция system.daemon.restart с подтверждением
// второго класса (образец — блок демона на «Докторе», T-3.6.1).

import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { CircleAlert } from 'lucide-react'

import { api, queryKeys } from '@/shared/api'
import { DaemonOperationView } from '@/features/diagnostics/DaemonOperationView'
import { useDaemonAction } from '@/features/diagnostics/use-daemon'
import { Banner } from '@/shared/ui/banner'
import { Button } from '@/shared/ui/button'
import { ConfirmDialog } from '@/shared/ui/confirm-dialog'

export interface RestartBannerProps {
  /** Скрыть баннер («позже») */
  onDismiss: () => void
}

export function RestartBanner({ onDismiss }: RestartBannerProps) {
  const { t } = useTranslation(['settings', 'diagnostics', 'common'])
  const [confirmOpen, setConfirmOpen] = useState(false)
  const submit = useDaemonAction()
  const [opId, setOpId] = useState<string | null>(null)

  // Число работающих песочниц — из общего запроса списка (кеш делится
  // с разделом песочниц); пока оно неизвестно — предупреждение без числа
  const sandboxes = useQuery({
    queryKey: queryKeys.sandboxes,
    queryFn: () => api.listSandboxes(),
    retry: 0,
  })
  const runningCount = sandboxes.data?.filter(
    (item) => item.status === 'running',
  ).length
  const sandboxesWarning =
    runningCount === undefined || runningCount === 0
      ? t('diagnostics:daemon.confirmSandboxesUnknown')
      : t('diagnostics:daemon.confirmSandboxes', { count: runningCount })

  const run = () => {
    setConfirmOpen(false)
    submit.mutate('restart', {
      onSuccess: (operation) => setOpId(operation.id),
    })
  }

  return (
    <div data-testid="sbx-restart-banner">
      <Banner
        icon={CircleAlert}
        title={t('sbxSettings.restartBanner.title')}
        description={t('sbxSettings.restartBanner.description')}
        onDismiss={onDismiss}
        action={
          <div className="flex flex-col items-start gap-3">
            <div className="flex flex-wrap items-center gap-2">
              <Button
                variant="secondary"
                size="sm"
                disabled={submit.isPending}
                onClick={() => setConfirmOpen(true)}
              >
                {t('sbxSettings.restartBanner.restart')}
              </Button>
              <Button variant="ghost" size="sm" onClick={onDismiss}>
                {t('sbxSettings.restartBanner.later')}
              </Button>
            </div>
            {opId !== null || submit.error ? (
              <DaemonOperationView
                operationId={opId}
                action="restart"
                submitError={submit.error}
                className="w-full max-w-2xl border-border bg-surface p-3"
              />
            ) : null}
          </div>
        }
      />
      <ConfirmDialog
        open={confirmOpen}
        onClose={() => setConfirmOpen(false)}
        onConfirm={run}
        title={t('diagnostics:daemon.restartConfirmTitle')}
        description={t('diagnostics:daemon.restartConfirmText')}
        consequences={[sandboxesWarning]}
        confirmLabel={t('diagnostics:daemon.restart')}
      />
    </div>
  )
}
