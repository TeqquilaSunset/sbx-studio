// Список последних страниц в верхней строке (FR-NAV-02, D-79, 6.3):
// маленькая стрелка рядом с «Назад»/«Вперёд» открывает последние страницы
// до текущей (название и адрес). Закрывается выбором, кликом мимо и Escape;
// стрелки, Home и End двигают фокус.

import {
  useEffect,
  useId,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react'
import { useTranslation } from 'react-i18next'
import { ChevronDown } from 'lucide-react'

import { cn } from '@/shared/lib/cn'

import { titleFor, type TrailRecord } from './history-trail'

export interface HistoryMenuProps {
  /** Последние страницы до текущей, новые сверху */
  entries: readonly TrailRecord[]
  onSelect: (entry: TrailRecord) => void
  className?: string
}

export function HistoryMenu({
  entries,
  onSelect,
  className,
}: HistoryMenuProps) {
  const { t } = useTranslation('shell')
  const [open, setOpen] = useState(false)
  const listId = useId()
  const rootRef = useRef<HTMLDivElement>(null)
  const buttonRef = useRef<HTMLButtonElement>(null)
  const itemRefs = useRef<Array<HTMLButtonElement | null>>([])
  const label = t('navigation.recent')

  useEffect(() => {
    if (!open) return
    itemRefs.current[0]?.focus()
    const onPointerDown = (event: Event) => {
      const target = event.target
      if (!(target instanceof Node)) return
      if (rootRef.current?.contains(target) === true) return
      setOpen(false)
    }
    document.addEventListener('pointerdown', onPointerDown, true)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true)
    }
  }, [open])

  const close = () => {
    setOpen(false)
    buttonRef.current?.focus()
  }

  const moveFocus = (from: number, direction: 1 | -1) => {
    const total = entries.length
    if (total === 0) return
    const next = (from + direction + total) % total
    itemRefs.current[next]?.focus()
  }

  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (!open) return
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      close()
      return
    }
    if (event.key === 'Tab') {
      setOpen(false)
      return
    }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      const active = itemRefs.current.findIndex(
        (node) => node !== null && node === document.activeElement,
      )
      moveFocus(
        active < 0 ? (event.key === 'ArrowDown' ? -1 : 0) : active,
        event.key === 'ArrowDown' ? 1 : -1,
      )
      return
    }
    if (event.key === 'Home' || event.key === 'End') {
      event.preventDefault()
      itemRefs.current[event.key === 'Home' ? 0 : entries.length - 1]?.focus()
    }
  }

  return (
    <div
      ref={rootRef}
      className={cn('relative flex-none', className)}
      onKeyDown={onKeyDown}
    >
      <button
        type="button"
        ref={buttonRef}
        className="sbx-icon-btn sbx-history-toggle"
        aria-label={label}
        title={label}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        disabled={entries.length === 0}
        data-testid="history-menu-toggle"
        onClick={() => setOpen((value) => !value)}
      >
        <ChevronDown size={12} aria-hidden="true" />
      </button>
      {open ? (
        <div
          id={listId}
          role="menu"
          aria-label={label}
          className="absolute top-full left-0 z-50 mt-1 max-h-[min(70vh,480px)] min-w-[260px] max-w-[380px] overflow-y-auto rounded-sm border border-border bg-surface p-1 shadow-layer"
        >
          {entries.map((entry, index) => (
            <button
              key={`${entry.index}:${entry.href}`}
              ref={(node) => {
                itemRefs.current[index] = node
              }}
              type="button"
              role="menuitem"
              tabIndex={-1}
              className="flex w-full cursor-pointer flex-col items-start gap-0.5 rounded-xs border border-transparent px-2 py-1.5 text-left hover:bg-surface-2 focus:bg-surface-2 focus:outline-none"
              onClick={() => {
                close()
                onSelect(entry)
              }}
            >
              <span className="block max-w-full truncate text-md text-fg">
                {titleFor(entry.pathname, entry.search)}
              </span>
              <span className="sbx-mono block max-w-full truncate text-xs text-fg-muted">
                {entry.href}
              </span>
            </button>
          ))}
        </div>
      ) : null}
    </div>
  )
}
