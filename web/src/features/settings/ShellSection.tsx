// Раздел «Приложение» (T-3.4.2, T-3.4.3, FR-PRF-10): автозапуск с системой и
// сворачивание окна в трей. Настройки хранит ядро; вне оконного приложения
// показано пояснение, что они действуют в приложении для рабочего стола.

import { useId } from 'react'
import { useTranslation } from 'react-i18next'

import type { Settings } from '@/shared/api/contracts'
import { useUpdateSettings } from '@/shared/api/queries'
import { isDesktopApp } from '@/shared/desktop'
import { Switch } from '@/shared/ui/switch'

import { SaveErrorCard } from './SaveErrorCard'

const DEFAULT_SHELL = { autostart: false, closeToTray: true }

export function ShellSection({ settings }: { settings: Settings }) {
  const { t } = useTranslation('settings')
  const update = useUpdateSettings()
  const titleId = useId()
  const shell = settings.shell ?? DEFAULT_SHELL

  const save = (next: { autostart: boolean; closeToTray: boolean }) => {
    update.mutate({ shell: next })
  }

  return (
    <section aria-labelledby={titleId} className="flex flex-col gap-4">
      <h2 id={titleId} className="m-0 text-lg font-medium">
        {t('shell.title')}
      </h2>
      {!isDesktopApp() ? (
        <p className="sbx-muted m-0 max-w-[70ch] text-sm">
          {t('shell.browserNote')}
        </p>
      ) : null}
      <div className="flex flex-col gap-1">
        <Switch
          label={t('shell.autostart')}
          checked={shell.autostart}
          onCheckedChange={(checked) => {
            save({ ...shell, autostart: checked })
          }}
        />
        <p className="m-0 text-sm tracking-[0.01em] text-fg-muted">
          {t('shell.autostartHint')}
        </p>
      </div>
      <div className="flex flex-col gap-1">
        <Switch
          label={t('shell.closeToTray')}
          checked={shell.closeToTray}
          onCheckedChange={(checked) => {
            save({ ...shell, closeToTray: checked })
          }}
        />
        <p className="m-0 text-sm tracking-[0.01em] text-fg-muted">
          {t('shell.closeToTrayHint')}
        </p>
      </div>
      {update.error ? <SaveErrorCard error={update.error} /> : null}
    </section>
  )
}
