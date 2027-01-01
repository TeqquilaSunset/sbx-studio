import { X } from 'lucide-react'
import {
  useEffect,
  useId,
  useRef,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from 'react'
import { useTranslation } from 'react-i18next'

import { trapTabKey } from '@/shared/lib/focus-trap'
import { cn } from '@/shared/lib/cn'
import { registerDialog } from '@/shared/ui/dialog-stack'

/*
   Диалог (T-1.7.2, 12.9): подложка цвета --overlay, панель 10 px радиусом
   со слоем-обводкой и тенью (12.7). Escape закрывает, Tab не выходит из
   диалога, фокус возвращается на открывший элемент.
*/
export interface DialogProps {
  open: boolean
  onClose: () => void
  title: ReactNode
  children?: ReactNode
  footer?: ReactNode
  /** Ширина: sm — 480 px (подтверждение), md — 640 px (разрушающее) */
  size?: 'sm' | 'md'
  className?: string
  /**
     Действие основной кнопки: Ctrl+Enter/Meta+Enter внутри диалога
     подтверждает его (6.9). В многострочном поле не срабатывает.
  */
  onPrimary?: () => void
}

function isMultilineField(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  if (target.tagName === 'TEXTAREA' || target.isContentEditable) return true
  return target.closest('[aria-multiline="true"]') !== null
}

export function Dialog({
  open,
  onClose,
  title,
  children,
  footer,
  size = 'sm',
  className,
  onPrimary,
}: DialogProps) {
  const { t } = useTranslation('common')
  const titleId = useId()
  const panelRef = useRef<HTMLDivElement>(null)
  // Свежий обработчик без перезапуска эффекта: эффект должен выполняться
  // только на переход open=false → true, иначе он крадёт фокус у поля ввода
  const onCloseRef = useRef(onClose)
  const onPrimaryRef = useRef(onPrimary)
  useEffect(() => {
    onCloseRef.current = onClose
    onPrimaryRef.current = onPrimary
  })

  // Открытое окно попадает в стек: «Назад» сначала закрывает верхнее окно
  useEffect(() => {
    if (!open) return
    return registerDialog(() => onCloseRef.current())
  }, [open])

  useEffect(() => {
    if (!open) {
      return
    }
    const panel = panelRef.current
    if (!panel) {
      return
    }
    const previousFocus = document.activeElement as HTMLElement | null
    panel.focus()
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation()
        onCloseRef.current()
        return
      }
      trapTabKey(panel, event)
    }
    document.addEventListener('keydown', onKeyDown, true)
    // Сфокусированный элемент удалён (кнопка сменилась другим состоянием) —
    // браузер оставляет фокус на body; диалог возвращает его на панель
    const keepFocus = new MutationObserver(() => {
      if (document.activeElement === document.body) {
        panel.focus()
      }
    })
    keepFocus.observe(panel, { childList: true, subtree: true })
    return () => {
      keepFocus.disconnect()
      document.removeEventListener('keydown', onKeyDown, true)
      previousFocus?.focus()
    }
  }, [open])

  if (!open) {
    return null
  }

  // Ctrl+Enter/Meta+Enter подтверждает диалог в любом его месте: обработчик
  // на панели ловит событие по восходящей, пока фокус внутри диалога
  const handleKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (
      onPrimaryRef.current === undefined ||
      event.key !== 'Enter' ||
      !(event.ctrlKey || event.metaKey) ||
      isMultilineField(event.target)
    ) {
      return
    }
    event.preventDefault()
    onPrimaryRef.current()
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-6">
      <div
        aria-hidden
        onClick={onClose}
        className="absolute inset-0 bg-overlay/40"
      />
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        onKeyDown={handleKeyDown}
        className={cn(
          'relative flex max-h-full w-full flex-col gap-4 rounded-md border border-border bg-surface p-6 shadow-layer outline-none',
          size === 'sm' ? 'max-w-[480px]' : 'max-w-[640px]',
          className,
        )}
      >
        <div className="flex items-start gap-3">
          <h2 id={titleId} className="flex-1 text-lg font-medium text-fg">
            {title}
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label={t('actions.close')}
            className="inline-flex size-6 flex-none cursor-pointer items-center justify-center rounded-xs text-fg-muted transition-colors duration-120 hover:bg-surface-2 hover:text-fg"
          >
            <X aria-hidden className="size-4" />
          </button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto text-md">{children}</div>
        {footer && (
          <div className="flex items-center justify-end gap-3">{footer}</div>
        )}
      </div>
    </div>
  )
}
