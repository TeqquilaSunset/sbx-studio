// Экран «Настройки → sbx» (T-3.6.9…T-3.6.11, FR-SET-01…05): карточки частых
// настроек и таблица `sbx settings ls`, изменение и сброс операциями на
// месте, проверка пути к реестру. Ограниченное окружение — баннерами
// (EnvironmentNotice): без sbx и с остановленным демоном таблица скрыта,
// у остановленного демона основное действие — «Запустить демон» (T-3.6.1).

import { useTranslation } from 'react-i18next'

import { EnvironmentNotice } from '@/features/shell/EnvironmentNotice'
import { useEnvironment } from '@/features/shell/use-environment'
import { LoadingState } from '@/features/shell/states'

import { SbxSettingsSection } from '@/features/sbx-settings/SbxSettingsSection'

export function SbxSettingsPage() {
  const { t } = useTranslation('settings')
  const environment = useEnvironment()

  const title = (
    <h1 className="m-0 mb-4 text-xl font-medium tracking-[-0.01em]">
      {t('sbxSettings.title')}
    </h1>
  )

  if (environment.kind === 'loading') {
    return (
      <section aria-label={t('sbxSettings.title')}>
        {title}
        <LoadingState label={t('sbxSettings.loading')} />
      </section>
    )
  }
  if (environment.kind !== 'ok') {
    return (
      <section aria-label={t('sbxSettings.title')}>
        {title}
        <EnvironmentNotice kind={environment.kind} />
      </section>
    )
  }

  return (
    <section aria-label={t('sbxSettings.title')}>
      {title}
      <p className="m-0 mb-6 max-w-[70ch] text-md text-fg-muted">
        {t('sbxSettings.subtitle')}
      </p>
      <SbxSettingsSection />
    </section>
  )
}
