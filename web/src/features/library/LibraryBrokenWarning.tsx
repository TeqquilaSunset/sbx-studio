// Предупреждение о нечитаемых файлах библиотеки (СИСТ-6): экраны списков
// библиотеки показывают его по сводке GET /library (brokenCount); ссылка
// ведёт на экран «Библиотека».

import { Link } from '@tanstack/react-router'
import { CircleAlert } from 'lucide-react'
import { useTranslation } from 'react-i18next'

import { useCurrentLibrary } from '@/shared/api/queries'
import { formatNumber } from '@/shared/lib/format'
import { cn } from '@/shared/lib/cn'

export interface LibraryBrokenWarningProps {
  className?: string
}

export function LibraryBrokenWarning({ className }: LibraryBrokenWarningProps) {
  const { t, i18n } = useTranslation(['library', 'common'])
  const library = useCurrentLibrary()
  const brokenCount = library.data?.brokenCount ?? 0
  if (brokenCount <= 0) return null
  return (
    <p
      role="status"
      className={cn(
        'm-0 flex flex-wrap items-center gap-2 text-md text-danger',
        className,
      )}
    >
      <CircleAlert aria-hidden className="size-4 flex-none" />
      <span>
        {t('library.brokenWarning', {
          count: brokenCount,
          countText: formatNumber(brokenCount, { lang: i18n.language }),
        })}
      </span>
      <Link
        to="/library"
        className="underline underline-offset-2 hover:text-fg-muted"
      >
        {t('library.brokenWarningLink')}
      </Link>
    </p>
  )
}
