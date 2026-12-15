// Экран «Журнал демона» (SC-19, T-2.1.12, FR-DIA-03): заголовок раздела и
// просмотр хвоста журнала sandboxd с фильтрами, паузой и автопрокруткой.

import { useTranslation } from 'react-i18next'

import { DaemonLogViewer } from '@/features/diagnostics/DaemonLogViewer'

export function DaemonLogPage() {
  const { t } = useTranslation('diagnostics')
  return (
    <section aria-label={t('daemonLog.title')} className="flex flex-col gap-4">
      <h1 className="m-0 text-xl font-medium tracking-[-0.01em]">
        {t('daemonLog.title')}
      </h1>
      <DaemonLogViewer />
    </section>
  )
}
