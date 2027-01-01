// Экран «Раздача» (SC-20, SC-11, T-2.3.6…10, T-3.11.10): импорт чужого тара
// в хранилище sbx, шаблоны с удалением и тары, оставшиеся без образа
// библиотеки. Таблицы таров здесь больше нет — тар образа и его действия
// (экспорт, копирование, публикация) живут в карточке образа, на вкладке
// «Шаблон и тар». Маршрут /distribution/tars.

import { useEffect } from 'react'
import { useNavigate, useSearch } from '@tanstack/react-router'
import { useTranslation } from 'react-i18next'

import { ImportSection } from '@/features/distribution/ImportSection'
import { OrphanTarsSection } from '@/features/distribution/OrphanTarsSection'
import { TemplatesSection } from '@/features/distribution/TemplatesSection'

export function DistributionPage() {
  const { t } = useTranslation('distribution')
  const navigate = useNavigate()
  const search = useSearch({ strict: false })
  const openImport = search.import === '1' || search.import === 'true'
  // Диалог импорта по query-параметру (FR-NAV-04): адрес очищается заменой,
  // история не растёт; состояние открытого диалога остаётся в компоненте
  const hasImportParam = search.import !== undefined
  useEffect(() => {
    if (!hasImportParam) return
    void navigate({ to: '/distribution/tars', search: {}, replace: true })
  }, [hasImportParam, navigate])
  return (
    <section aria-label={t('title')} className="flex flex-col gap-8">
      <div className="flex flex-col gap-2">
        <h1 className="m-0 text-xl font-medium tracking-[-0.01em]">
          {t('title')}
        </h1>
        <p className="sbx-muted m-0 max-w-[70ch] text-md">{t('subtitle')}</p>
      </div>
      <ImportSection initialImportOpen={openImport} />
      <TemplatesSection />
      <OrphanTarsSection />
    </section>
  )
}
