import { CircleAlert } from 'lucide-react'
import {
  useId,
  useRef,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from 'react'
import { useTranslation } from 'react-i18next'

import { cn } from '@/shared/lib/cn'

/*
   Вкладки (T-1.7.2, 12.9): разделы внутри экрана. Стрелки двигают выбор,
   Home/End — края; активная вкладка — линией акцента, вкладка с ошибкой —
   значком и цветом ошибки.
*/
export interface TabItem {
  id: string
  label: ReactNode
  error?: boolean
  /** Вкладка, где менялись поля, — точка несохранённых изменений */
  dirty?: boolean
}

export function Tabs({
  items,
  value,
  onChange,
  ariaLabel,
  children,
  className,
}: {
  items: readonly TabItem[]
  value: string
  onChange: (id: string) => void
  ariaLabel: string
  children?: ReactNode
  className?: string
}) {
  const { t } = useTranslation('common')
  const { t: tUi } = useTranslation('ui')
  const baseId = useId()
  const listRef = useRef<HTMLDivElement>(null)

  const onKeyDown = (event: ReactKeyboardEvent) => {
    const index = items.findIndex((item) => item.id === value)
    let next: number | null = null
    if (event.key === 'ArrowRight') {
      next = (index + 1) % items.length
    } else if (event.key === 'ArrowLeft') {
      next = (index - 1 + items.length) % items.length
    } else if (event.key === 'Home') {
      next = 0
    } else if (event.key === 'End') {
      next = items.length - 1
    }
    if (next === null) {
      return
    }
    event.preventDefault()
    const item = items[next]
    if (item) {
      onChange(item.id)
      const tabs =
        listRef.current?.querySelectorAll<HTMLElement>('[role="tab"]')
      tabs?.[next]?.focus()
    }
  }

  return (
    <div className={cn('flex min-w-0 flex-col', className)}>
      <div
        ref={listRef}
        role="tablist"
        aria-label={ariaLabel}
        onKeyDown={onKeyDown}
        className="flex gap-1 overflow-x-auto border-b border-border"
      >
        {items.map((item) => {
          const active = item.id === value
          return (
            <button
              key={item.id}
              type="button"
              role="tab"
              id={`${baseId}-tab-${item.id}`}
              aria-selected={active}
              aria-controls={`${baseId}-panel`}
              tabIndex={active ? 0 : -1}
              onClick={() => {
                onChange(item.id)
              }}
              className={cn(
                '-mb-px inline-flex flex-none cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-t-xs border-b-2 px-3 py-1.5 text-md font-medium transition-colors duration-120',
                active
                  ? 'border-accent text-fg'
                  : 'border-transparent text-fg-muted hover:bg-surface-2 hover:text-fg',
                item.error && 'text-danger',
              )}
            >
              {item.label}
              {item.error && (
                <>
                  <CircleAlert aria-hidden className="size-4" />
                  <span className="sr-only">{t('states.error')}</span>
                </>
              )}
              {item.dirty && (
                <>
                  <span
                    className="sbx-dot"
                    data-tone="accent"
                    aria-hidden="true"
                  />
                  <span className="sr-only">{tUi('tabs.dirty')}</span>
                </>
              )}
            </button>
          )
        })}
      </div>
      <div
        role="tabpanel"
        id={`${baseId}-panel`}
        aria-labelledby={`${baseId}-tab-${value}`}
        tabIndex={0}
        className="pt-4 outline-none"
      >
        {children}
      </div>
    </div>
  )
}
