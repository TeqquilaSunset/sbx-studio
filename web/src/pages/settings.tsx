// Экран «Настройки → Приложения» (T-1.8.1, FR-APP-01/02/04, 12.10):
// группы «Оформление», «Библиотеки», «Рабочие папки», «Сервер», «Демон sbx»,
// «Пароль сервера агента» (FR-PRF-06), «Приложение», «Режим интерфейса»
// (FR-APP-08), «Расширенный режим», «Журнал»;
// строка «подпись слева, элемент справа». Язык, тема и акцент применяются
// сразу, без перезагрузки.

import { useRouter } from '@tanstack/react-router'
import { useTranslation } from 'react-i18next'

import { useSettings } from '@/shared/api/queries'

import { AppearanceSection } from '@/features/settings/AppearanceSection'
import { AdvancedSection } from '@/features/settings/AdvancedSection'
import { DaemonSection } from '@/features/settings/DaemonSection'
import { InterfaceModeSection } from '@/features/settings/InterfaceModeSection'
import { LibrariesSection } from '@/features/settings/LibrariesSection'
import { LoggingSection } from '@/features/settings/LoggingSection'
import { PasswordStoreSection } from '@/features/settings/PasswordStoreSection'
import { PortSection } from '@/features/settings/PortSection'
import { ShellSection } from '@/features/settings/ShellSection'
import { WorkspacesSection } from '@/features/settings/WorkspacesSection'
import { ErrorState, LoadingState } from '@/features/shell/states'
import { Button } from '@/shared/ui/button'

export function SettingsPage() {
  const { t } = useTranslation('settings')
  const settings = useSettings()

  return (
    <section aria-label={t('title')}>
      <h1 className="m-0 mb-4 text-xl font-medium tracking-[-0.01em]">
        {t('title')}
      </h1>
      {settings.isPending ? (
        <LoadingState label={t('title')} />
      ) : settings.isError ? (
        <ErrorState
          error={settings.error}
          retry={() => void settings.refetch()}
        />
      ) : (
        <div className="flex max-w-[680px] flex-col gap-10">
          <AppearanceSection />
          <LibrariesSection />
          <WorkspacesSection settings={settings.data} />
          <PortSection settings={settings.data} />
          <DaemonSection settings={settings.data} />
          <PasswordStoreSection settings={settings.data} />
          <ShellSection settings={settings.data} />
          <InterfaceModeSection settings={settings.data} />
          <AdvancedSection settings={settings.data} />
          <LoggingSection settings={settings.data} />
          <OnboardingWizardButton label={t('onboardingWizard')} />
        </div>
      )}
    </section>
  )
}

/** Переход в мастер первого запуска (кнопка остаётся кнопкой и без маршрутизатора) */
function OnboardingWizardButton({ label }: { label: string }) {
  const router = useRouter({ warn: false })
  return (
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
      {label}
    </Button>
  )
}
