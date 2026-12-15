// Экран «Настройки → Приложения» (T-1.8.1, FR-APP-01/02/04, 12.10):
// группы «Оформление», «Библиотеки», «Рабочие папки», «Сервер»; строка
// «подпись слева, элемент справа». Язык, тема и акцент применяются сразу,
// без перезагрузки.

import { useTranslation } from 'react-i18next'

import { useSettings } from '@/shared/api/queries'

import { AppearanceSection } from '@/features/settings/AppearanceSection'
import { LibrariesSection } from '@/features/settings/LibrariesSection'
import { PortSection } from '@/features/settings/PortSection'
import { WorkspacesSection } from '@/features/settings/WorkspacesSection'
import { ErrorState, LoadingState } from '@/features/shell/states'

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
        </div>
      )}
    </section>
  )
}
