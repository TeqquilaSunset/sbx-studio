// Заглушка раздела без готового экрана: название раздела из реестра
// навигации и текст «Экран в разработке» (6.2, WP-1.8 доводит экраны).

import { useRouterState } from '@tanstack/react-router'
import { useTranslation } from 'react-i18next'

import { sectionTrail } from '@/features/shell/nav'
import { PlaceholderSection } from '@/features/shell/states'

export function PlaceholderPage() {
  const { t } = useTranslation('shell')
  const pathname = useRouterState({
    select: (state) => state.location.pathname,
  })
  const trail = sectionTrail(pathname)
  const titleKey = trail.leafKey ?? trail.ownerKey ?? 'nav.overview'
  return <PlaceholderSection title={t(titleKey)} />
}
