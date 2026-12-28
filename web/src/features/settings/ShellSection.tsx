// Раздел «Приложение» (T-3.4.2, T-3.4.3, FR-PRF-10): автозапуск с системой и
// сворачивание окна в трей. Настройки хранит ядро; вне оконного приложения
// показано пояснение, что они действуют в приложении для рабочего стола.
// Здесь же — запуск мастера первого запуска и версия приложения (T-3.13.106).

import { useId } from 'react'
import { useRouter } from '@tanstack/react-router'
import { useTranslation } from 'react-i18next'

import type { Settings } from '@/shared/api/contracts'
import { useSystemStatus, useUpdateSettings } from '@/shared/api/queries'
import { isDesktopApp } from '@/shared/desktop'
import { Button } from '@/shared/ui/button'
import { Switch } from '@/shared/ui/switch'

import { SaveErrorCard } from './SaveErrorCard'

const DEFAULT_SHELL = { autostart: false, closeToTray: true }

export function ShellSection({ settings }: { settings: Settings }) {
  const { t } = useTranslation('settings')
  const update = useUpdateSettings()
  const router = useRouter({ warn: false })
  const status = useSystemStatus()
  const titleId = useId()
  const shell = settings.shell ?? DEFAULT_SHELL
  // Версия ядра — из ответа ядра; версия оболочки — из моста окна приложения
  const version = status.data?.version ?? '—'
  const shellVersion = isDesktopApp()
    ? (window.sbxDesktop?.version ?? null)
    : null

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
      <div className="flex flex-col gap-1">
        <p className="m-0 font-medium text-fg">{t('shell.firstRun')}</p>
        <p className="m-0 text-sm tracking-[0.01em] text-fg-muted">
          {t('shell.firstRunHint')}
        </p>
        <div className="mt-1">
          <Button
            variant="secondary"
            onClick={() => {
              if (router) {
                void router.navigate({ to: '/onboarding' })
              } else {
                window.location.assign('/onboarding')
              }
            }}
          >
            {t('shell.openWizard')}
          </Button>
        </div>
      </div>
      <p className="sbx-muted m-0 text-sm" data-testid="about-version">
        {t('shell.aboutVersion', { version })}
        {shellVersion !== null
          ? ` · ${t('shell.shellVersion', { version: shellVersion })}`
          : null}
      </p>
      {update.error ? <SaveErrorCard error={update.error} /> : null}
    </section>
  )
}
