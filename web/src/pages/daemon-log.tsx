// Экран «Журнал демона» (SC-19, T-2.1.12, FR-DIA-03): заголовок раздела и
// просмотр хвоста журнала sandboxd с фильтрами, паузой и автопрокруткой.
// Без sbx, при недоступном демоне и без входа в Docker — объяснение и действие.

import { useTranslation } from 'react-i18next'

import { DaemonLogViewer } from '@/features/diagnostics/DaemonLogViewer'
import { EnvironmentNotice } from '@/features/shell/EnvironmentNotice'
import { LoadingState } from '@/features/shell/states'
import { useEnvironment } from '@/features/shell/use-environment'

export function DaemonLogPage() {
  const { t } = useTranslation('diagnostics')
  const { t: tShell } = useTranslation('shell')
  const environment = useEnvironment()
  return (
    <section aria-label={t('daemonLog.title')} className="flex flex-col gap-4">
      <h1 className="m-0 text-xl font-medium tracking-[-0.01em]">
        {t('daemonLog.title')}
      </h1>
      {environment.kind === 'loading' ? (
        <LoadingState label={tShell('environment.loading')} />
      ) : environment.kind === 'ok' ? (
        <DaemonLogViewer />
      ) : (
        <EnvironmentNotice kind={environment.kind} />
      )}
    </section>
  )
}
