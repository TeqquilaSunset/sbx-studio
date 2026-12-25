// Экран «Настройки приложения» (T-1.8.1, T-3.12.40, FR-APP-01/02/04/05/07/08,
// 12.10): две части — «Применяются сразу» (оформление, демон sbx, приложение,
// режим интерфейса, опасные действия, библиотеки) и «Сохраняются кнопкой
// «Сохранить»» (рабочие папки, сервер, пароль сервера агента, журнал) с одной
// общей кнопкой в закреплённой полосе действий; строка «подпись слева,
// элемент справа». Язык, тема и акцент применяются сразу, без перезагрузки.

import { useState } from 'react'
import { useRouter } from '@tanstack/react-router'
import { useTranslation } from 'react-i18next'

import type { Settings } from '@/shared/api/contracts'
import { useSettings } from '@/shared/api/queries'
import { FormActionBar } from '@/shared/ui/form-action-bar'

import { AppearanceSection } from '@/features/settings/AppearanceSection'
import { AdvancedSection } from '@/features/settings/AdvancedSection'
import { DaemonSection } from '@/features/settings/DaemonSection'
import { InterfaceModeSection } from '@/features/settings/InterfaceModeSection'
import { LibrariesSection } from '@/features/settings/LibrariesSection'
import { LoggingSection } from '@/features/settings/LoggingSection'
import { PasswordStoreSection } from '@/features/settings/PasswordStoreSection'
import { PortSection } from '@/features/settings/PortSection'
import { useSettingsSaves } from '@/features/settings/settings-save'
import { SettingsSaveProvider } from '@/features/settings/settings-save-context'
import { ShellSection } from '@/features/settings/ShellSection'
import { WorkspacesSection } from '@/features/settings/WorkspacesSection'
import { ErrorState, LoadingState } from '@/features/shell/states'
import { Button } from '@/shared/ui/button'

export function SettingsPage() {
  const { t } = useTranslation('settings')
  const settings = useSettings()

  return (
    <SettingsSaveProvider>
      <section
        aria-label={t('title')}
        className="flex min-h-full flex-col gap-6"
      >
        <h1 className="m-0 text-xl font-medium tracking-[-0.01em]">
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
          <SettingsForm settings={settings.data} />
        )}
      </section>
    </SettingsSaveProvider>
  )
}

function SettingsForm({ settings }: { settings: Settings }) {
  const { t } = useTranslation('settings')
  const { dirty, saving, saveAll } = useSettingsSaves()
  const [saved, setSaved] = useState(false)
  const [wasDirty, setWasDirty] = useState(dirty)

  // Новая правка (переход «чисто → есть правки») снимает отметку «Сохранено».
  // После сохранения dirty какое-то время ещё true, пока разделы не получат
  // новые настройки, поэтому сброс — только по переходу, а не по самому dirty.
  if (dirty !== wasDirty) {
    setWasDirty(dirty)
    if (dirty) setSaved(false)
  }

  const submit = async () => {
    setSaved(false)
    await saveAll()
    setSaved(true)
  }

  const instantTitleId = 'settings-instant-title'
  const explicitTitleId = 'settings-explicit-title'

  return (
    <>
      <section
        aria-labelledby={instantTitleId}
        className="flex max-w-[680px] flex-col gap-6"
      >
        <h2 id={instantTitleId} className="m-0 text-lg font-medium">
          {t('instantTitle')}
        </h2>
        <AppearanceSection />
        <DaemonSection settings={settings} />
        <ShellSection settings={settings} />
        <InterfaceModeSection settings={settings} />
        <AdvancedSection settings={settings} />
        <LibrariesSection />
      </section>

      <section
        aria-labelledby={explicitTitleId}
        className="flex max-w-[680px] flex-col gap-6"
      >
        <h2 id={explicitTitleId} className="m-0 text-lg font-medium">
          {t('explicitTitle')}
        </h2>
        <WorkspacesSection settings={settings} />
        <PortSection settings={settings} />
        <PasswordStoreSection settings={settings} />
        <LoggingSection settings={settings} />
      </section>

      <div>
        <OnboardingWizardButton label={t('onboardingWizard')} />
      </div>

      <FormActionBar
        submitLabel={t('saveAll')}
        onSubmit={() => void submit()}
        disabled={!dirty}
        loading={saving}
        saved={saved && !dirty}
      />
    </>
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
