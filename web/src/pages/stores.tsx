// Экран «Хранилища» (SC-31, T-3.1.11, FR-REG-01…04/10): маршрут
// /distribution/stores — подключения к реестрам и файловым хранилищам.

import { useTranslation } from 'react-i18next'

import { StoresSection } from '@/features/stores/StoresSection'

export function StoresPage() {
  const { t } = useTranslation('stores')
  return (
    <section aria-label={t('title')} className="flex flex-col gap-4">
      <header className="flex flex-col gap-1">
        <h1 className="m-0 text-xl font-medium tracking-[-0.01em]">
          {t('title')}
        </h1>
        <p className="sbx-muted m-0 max-w-[70ch] text-md">{t('subtitle')}</p>
      </header>
      <StoresSection />
    </section>
  )
}
