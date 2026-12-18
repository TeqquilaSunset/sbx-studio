// Экран «История сборок» (SC-30, T-3.5.5, FR-IMG-18): маршрут
// /distribution/builds — записи сборок китов с журналом, трассировкой,
// экспортом и удалением.

import { useTranslation } from 'react-i18next'

import { BuildsSection } from '@/features/distribution/BuildsSection'

export function DistributionBuildsPage() {
  const { t } = useTranslation('distribution')
  return (
    <section aria-label={t('builds.title')} className="flex flex-col gap-8">
      <div className="flex flex-col gap-2">
        <h1 className="m-0 text-xl font-medium tracking-[-0.01em]">
          {t('builds.title')}
        </h1>
        <p className="sbx-muted m-0 max-w-[70ch] text-md">
          {t('builds.subtitle')}
        </p>
      </div>
      <BuildsSection />
    </section>
  )
}
