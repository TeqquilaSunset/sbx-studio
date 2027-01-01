// Ссылка возврата на страницах-карточках и в состоянии «не найдено»
// (FR-NAV-03, D-79, 6.1 п. 12, 6.3): называет место, откуда пришли, если
// это известно из истории переходов («Назад: Доктор»), а при прямом входе
// ведёт к родителю с прежней подписью («К списку песочниц»). В полосе
// действий форм остаётся единое «Назад» (FormActionBar).

import { ArrowLeft } from 'lucide-react'
import { Link, useRouter } from '@tanstack/react-router'
import { useTranslation } from 'react-i18next'

import { cn } from '@/shared/lib/cn'

import { titleFor, useNavigationHistory } from './history-trail'

export interface BackLinkProps {
  /** Родительский адрес при прямом входе (истории нет) */
  to: string
  search?: Record<string, unknown>
  /** Подпись при прямом входе: «К списку песочниц», «К списку хранилищ» */
  label: string
  className?: string
}

const BACK_LINK_CLASS =
  'inline-flex items-center gap-1 self-start text-sm underline underline-offset-2 hover:text-fg-muted'

export function BackLink({ to, search, label, className }: BackLinkProps) {
  const { t } = useTranslation('shell')
  const router = useRouter()
  const nav = useNavigationHistory()
  const previous = nav.previousDifferent
  const classes = cn(BACK_LINK_CLASS, className)

  if (previous !== null) {
    const title = titleFor(previous.pathname, previous.search)
    const text = t('navigation.backTo', { title })
    return (
      <a
        href={previous.href}
        className={classes}
        onClick={(event) => {
          if (
            event.metaKey ||
            event.ctrlKey ||
            event.shiftKey ||
            event.altKey
          ) {
            return
          }
          event.preventDefault()
          router.history.go(previous.index - nav.currentIndex)
        }}
      >
        <ArrowLeft aria-hidden className="size-4" /> {text}
      </a>
    )
  }

  return (
    <Link to={to} search={search as never} className={classes}>
      <ArrowLeft aria-hidden className="size-4" /> {label}
    </Link>
  )
}
