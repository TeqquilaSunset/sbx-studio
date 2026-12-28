import { Check, Copy, Eye, EyeOff } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'

import { copyText } from '@/shared/lib/clipboard'
import { cn } from '@/shared/lib/cn'
import { Notification } from '@/shared/ui/notification'

/*
   Строка для копирования (T-1.7.2, 12.9): команда, адрес, хеш, пароль —
   моноширинно; значок копирования; маска с показом. Результат дублируется
   словом, не только значком (12.4).
*/
export interface CopyableRowProps {
  /** Значение целиком; на экране — сокращённое, если задано displayValue */
  value: string
  displayValue?: string
  /** Маска с показом: для паролей и ключей */
  masked?: boolean
  /** Название для диктора: «Команда», «Адрес»… */
  label?: string
  className?: string
}

export function CopyableRow({
  value,
  displayValue,
  masked = false,
  label,
  className,
}: CopyableRowProps) {
  const { t } = useTranslation(['common', 'ui'])
  const [copied, setCopied] = useState(false)
  const [copyFailed, setCopyFailed] = useState(false)
  const [revealed, setRevealed] = useState(false)
  const valueRef = useRef<HTMLSpanElement>(null)
  const timer = useRef<number | null>(null)

  useEffect(() => {
    return () => {
      if (timer.current !== null) {
        window.clearTimeout(timer.current)
      }
    }
  }, [])

  const copy = async () => {
    const ok = await copyText(value)
    if (!ok) {
      setCopied(false)
      setCopyFailed(true)
      // Поле остаётся выделенным: пользователь скопирует значение вручную
      const node = valueRef.current
      const selection = window.getSelection()
      if (node !== null && selection !== null) {
        const range = document.createRange()
        range.selectNodeContents(node)
        selection.removeAllRanges()
        selection.addRange(range)
      }
      return
    }
    setCopyFailed(false)
    setCopied(true)
    if (timer.current !== null) {
      window.clearTimeout(timer.current)
    }
    timer.current = window.setTimeout(() => {
      setCopied(false)
    }, 2000)
  }

  const hidden = masked && !revealed
  const shown = hidden ? '••••••••' : (displayValue ?? value)

  return (
    <span
      className={cn(
        'inline-flex min-w-0 max-w-full items-center gap-2',
        className,
      )}
    >
      {label && <span className="flex-none text-fg-muted">{label}</span>}
      <span
        ref={valueRef}
        className="min-w-0 truncate font-mono"
        title={hidden ? undefined : value}
      >
        {shown}
      </span>
      {copied && (
        <span role="status" className="flex-none text-sm text-fg-muted">
          {t('ui:copyable.copied')}
        </span>
      )}
      <span className="flex flex-none items-center gap-0.5">
        <button
          type="button"
          onClick={() => {
            void copy()
          }}
          aria-label={
            copied ? t('ui:copyable.copied') : t('common:actions.copy')
          }
          className="inline-flex size-6 cursor-pointer items-center justify-center rounded-xs text-fg-muted transition-colors duration-120 hover:bg-surface-2 hover:text-fg"
        >
          {copied ? (
            <Check aria-hidden className="size-4 text-success" />
          ) : (
            <Copy aria-hidden className="size-4" />
          )}
        </button>
        {masked && (
          <button
            type="button"
            onClick={() => {
              setRevealed((prev) => !prev)
            }}
            aria-label={
              revealed ? t('common:actions.hide') : t('common:actions.show')
            }
            aria-pressed={revealed}
            className="inline-flex size-6 cursor-pointer items-center justify-center rounded-xs text-fg-muted transition-colors duration-120 hover:bg-surface-2 hover:text-fg"
          >
            {revealed ? (
              <EyeOff aria-hidden className="size-4" />
            ) : (
              <Eye aria-hidden className="size-4" />
            )}
          </button>
        )}
      </span>
      {copyFailed &&
        createPortal(
          <Notification
            tone="error"
            className="fixed right-4 bottom-4 z-[60] max-w-md"
            title={t('common:actions.copyFailed')}
            onDismiss={() => {
              setCopyFailed(false)
            }}
          />,
          document.body,
        )}
    </span>
  )
}
