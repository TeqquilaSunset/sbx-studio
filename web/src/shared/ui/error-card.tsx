import { CircleAlert } from 'lucide-react'
import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'

import { cn } from '@/shared/lib/cn'

/*
   Карточка ошибки (T-1.7.2, 12.9, 12.13): что случилось, почему, что
   сделать — каждая часть с заголовком; код выхода и команда — моноширинно;
   ссылка на журнал. role="alert" для диктора.
*/
export interface ErrorCardProps {
  title: ReactNode
  /** Что случилось: суть с кодом и командой по месту */
  what: ReactNode
  why?: ReactNode
  whatToDo?: ReactNode
  /** Код выхода процесса, если известен */
  exitCode?: number
  /** Команда, завершившаяся ошибкой */
  command?: string
  /** Ссылка на журнал: подпись и обработчик */
  logLink?: { label: ReactNode; onClick?: () => void; href?: string }
  className?: string
}

function Row({ term, children }: { term: ReactNode; children: ReactNode }) {
  return (
    <div className="grid grid-cols-[132px_minmax(0,1fr)] items-baseline gap-x-3 gap-y-1">
      <dt className="text-md text-fg-muted">{term}</dt>
      <dd className="max-w-[65ch]">{children}</dd>
    </div>
  )
}

export function ErrorCard({
  title,
  what,
  why,
  whatToDo,
  exitCode,
  command,
  logLink,
  className,
}: ErrorCardProps) {
  const { t } = useTranslation('ui')
  return (
    <section
      role="alert"
      className={cn(
        'flex flex-col gap-3 rounded-sm border border-danger bg-surface px-4 py-4',
        className,
      )}
    >
      <p className="flex items-center gap-2 font-medium text-danger">
        <CircleAlert aria-hidden className="size-4 flex-none" />
        {title}
      </p>
      <dl className="flex flex-col gap-2 text-md">
        <Row term={t('errorCard.what')}>
          {command && (
            <code className="mr-1 rounded-xs bg-surface-2 px-1 font-mono text-base">
              {command}
            </code>
          )}
          {what}
          {exitCode !== undefined && (
            <span className="ml-1 font-mono text-base">
              {t('errorCard.exitCode')}: {exitCode}
            </span>
          )}
        </Row>
        {why && <Row term={t('errorCard.why')}>{why}</Row>}
        {whatToDo && <Row term={t('errorCard.whatToDo')}>{whatToDo}</Row>}
      </dl>
      {logLink && (
        <p>
          {logLink.href ? (
            <a
              href={logLink.href}
              onClick={logLink.onClick}
              className="cursor-pointer underline underline-offset-2 hover:text-fg-muted"
            >
              {logLink.label}
            </a>
          ) : (
            <button
              type="button"
              onClick={logLink.onClick}
              className="cursor-pointer underline underline-offset-2 hover:text-fg-muted"
            >
              {logLink.label}
            </button>
          )}
        </p>
      )}
    </section>
  )
}
