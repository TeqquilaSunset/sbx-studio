// Меню действий (T-3.12.41): кнопка «Ещё» открывает список действий.
// Универсальное — без знания о профилях: пункты, значки, опасные действия.
// Закрывается выбором, кликом мимо и Escape; стрелки, Home и End двигают фокус.

import {
  useEffect,
  useId,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from 'react'
import { useTranslation } from 'react-i18next'
import { MoreHorizontal, type LucideIcon } from 'lucide-react'

import { cn } from '@/shared/lib/cn'
import { Button } from '@/shared/ui/button'

export interface ActionMenuItem {
  id: string
  label: string
  onSelect: () => void
  /** Значок перед названием */
  icon?: LucideIcon
  /** Опасное действие: красным текстом, после разделителя */
  destructive?: boolean
  disabled?: boolean
  /** Пояснение к пункту (подсказка и доступное описание, в т. ч. для выключенного) */
  description?: string
}

export interface ActionMenuProps {
  items: readonly ActionMenuItem[]
  /** Доступное имя кнопки: «Действия с профилем «OpenCode»» (T-3.14.30, NFR-A11Y-04) */
  label: string
  /** Вид и размер кнопки — как у Button */
  variant?: 'primary' | 'secondary' | 'ghost' | 'destructive'
  size?: 'sm' | 'md' | 'lg'
  /** К какому краю кнопки прижат список */
  align?: 'start' | 'end'
  /** Только значок: для строки таблицы, где ширина ограничена (доступное имя — «Ещё: <label>») */
  compact?: boolean
  className?: string
}

/**
 * Порядок показа: обычные пункты, затем опасные — после разделителя, если
 * перед ними есть обычные. Исходный порядок внутри групп сохраняется.
 */
function groupItems(items: readonly ActionMenuItem[]): {
  regular: ActionMenuItem[]
  dangerous: ActionMenuItem[]
} {
  const regular: ActionMenuItem[] = []
  const dangerous: ActionMenuItem[] = []
  for (const item of items) {
    if (item.destructive === true) {
      dangerous.push(item)
    } else {
      regular.push(item)
    }
  }
  return { regular, dangerous }
}

export function ActionMenu({
  items,
  label,
  variant = 'secondary',
  size = 'sm',
  align = 'end',
  compact = false,
  className,
}: ActionMenuProps) {
  const { t } = useTranslation('ui')
  const [open, setOpen] = useState(false)
  const listId = useId()
  const rootRef = useRef<HTMLDivElement>(null)
  const buttonRef = useRef<HTMLButtonElement>(null)
  const itemRefs = useRef<Array<HTMLButtonElement | null>>([])
  const { regular, dangerous } = groupItems(items)
  const shown: ActionMenuItem[] = [...regular, ...dangerous]
  const shownRef = useRef<readonly ActionMenuItem[]>(shown)
  useEffect(() => {
    shownRef.current = shown
  })

  const close = () => {
    setOpen(false)
    buttonRef.current?.focus()
  }

  // При открытии фокус — на первом доступном пункте
  useEffect(() => {
    if (!open) return
    const count = shownRef.current.length
    for (let index = 0; index < count; index += 1) {
      if (shownRef.current[index]?.disabled !== true) {
        itemRefs.current[index]?.focus()
        return
      }
    }
  }, [open])

  // Клик мимо списка закрывает его
  useEffect(() => {
    if (!open) return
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

  const focusItem = (from: number, direction: 1 | -1) => {
    const entries = shownRef.current
    const total = entries.length
    if (total === 0) return
    let index = from
    for (let step = 0; step < total; step += 1) {
      if (index < 0) {
        index = direction === 1 ? 0 : total - 1
      } else {
        index = (index + direction + total) % total
      }
      if (entries[index]?.disabled !== true) {
        itemRefs.current[index]?.focus()
        return
      }
    }
  }

  const focusEdge = (edge: 'start' | 'end') => {
    const entries = shownRef.current
    const total = entries.length
    const order: number[] = []
    for (let index = 0; index < total; index += 1) {
      order.push(edge === 'end' ? total - 1 - index : index)
    }
    const target = order.find((index) => entries[index]?.disabled !== true)
    if (target !== undefined) itemRefs.current[target]?.focus()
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
      buttonRef.current?.focus()
      return
    }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      const activeIndex = itemRefs.current.findIndex(
        (node) => node === document.activeElement,
      )
      focusItem(activeIndex, event.key === 'ArrowDown' ? 1 : -1)
      return
    }
    if (event.key === 'Home' || event.key === 'End') {
      event.preventDefault()
      focusEdge(event.key === 'Home' ? 'start' : 'end')
    }
  }

  const renderItem = (item: ActionMenuItem, index: number): ReactNode => {
    const Icon = item.icon
    return (
      <button
        key={item.id}
        ref={(node) => {
          itemRefs.current[index] = node
        }}
        type="button"
        role="menuitem"
        tabIndex={-1}
        disabled={item.disabled}
        title={item.description}
        aria-description={item.description}
        onClick={() => {
          if (item.disabled === true) return
          close()
          item.onSelect()
        }}
        className={cn(
          'flex w-full cursor-pointer items-center justify-start gap-2 rounded-xs border border-transparent px-2 py-1.5 text-left text-md hover:bg-surface-2 focus:bg-surface-2 focus:outline-none',
          'disabled:cursor-default disabled:opacity-60 disabled:hover:bg-transparent',
          item.destructive === true ? 'text-danger' : 'text-fg',
        )}
      >
        {Icon ? <Icon size={16} aria-hidden="true" /> : null}
        <span>{item.label}</span>
      </button>
    )
  }

  return (
    <div
      ref={rootRef}
      className={cn('relative', className)}
      onKeyDown={onKeyDown}
    >
      <Button
        ref={buttonRef}
        variant={variant}
        size={size}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        aria-label={`${t('menu.more')}: ${label}`}
        title={label}
        className={compact ? 'px-2' : undefined}
        onClick={() => setOpen((value) => !value)}
      >
        <MoreHorizontal size={16} aria-hidden="true" />
        {compact ? (
          <span className="sr-only">{t('menu.more')}</span>
        ) : (
          t('menu.more')
        )}
      </Button>
      {open ? (
        <div
          id={listId}
          role="menu"
          aria-label={label}
          className={cn(
            'absolute top-full z-40 mt-1 min-w-56 rounded-sm border border-border bg-surface p-1 shadow-layer',
            align === 'start' ? 'left-0' : 'right-0',
          )}
        >
          {regular.map((item, index) => renderItem(item, index))}
          {regular.length > 0 && dangerous.length > 0 ? (
            <div role="separator" className="my-1 h-px bg-border" />
          ) : null}
          {dangerous.map((item, index) =>
            renderItem(item, regular.length + index),
          )}
        </div>
      ) : null}
    </div>
  )
}
