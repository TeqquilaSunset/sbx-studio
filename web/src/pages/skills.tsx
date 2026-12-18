// Экран «Навыки агентов» (SC-28, T-3.7.2, FR-SKL-01…05): маршрут
// /environment/skills. Содержимое — SkillsSection.

import { useTranslation } from 'react-i18next'

import { SkillsSection } from '@/features/skills/SkillsSection'

export function SkillsPage() {
  const { t } = useTranslation('skills')
  return (
    <section aria-label={t('title')} className="flex flex-col gap-4">
      <SkillsSection />
    </section>
  )
}
