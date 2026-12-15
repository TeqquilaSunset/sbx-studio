// Строка настроек (12.10): подпись слева, элемент справа, подсказка
// под элементом. Подпись связывается с элементом через htmlFor,
// у групп — через aria-labelledby.

import type { ReactNode } from 'react'

import { cn } from '@/shared/lib/cn'

export interface SettingsRowProps {
  /** id подписи или элемента: подпись связывается с элементом */
  id: string
  label: ReactNode
  hint?: ReactNode
  /** Группа без одиночного поля: подпись через aria-labelledby */
  group?: boolean
  children: ReactNode
  className?: string
}

export function SettingsRow({
  id,
  label,
  hint,
  group = false,
  children,
  className,
}: SettingsRowProps) {
  const hintId = `${id}-hint`
  return (
    <div
      className={cn(
        'grid grid-cols-1 items-start gap-x-6 gap-y-1 sm:grid-cols-[minmax(180px,240px)_minmax(0,1fr)]',
        className,
      )}
    >
      {group ? (
        <span id={id} className="pt-1.5 font-medium text-fg">
          {label}
        </span>
      ) : (
        <label htmlFor={id} className="pt-1.5 font-medium text-fg">
          {label}
        </label>
      )}
      <div className="flex min-w-0 flex-col gap-1">
        {group ? (
          <div
            role="radiogroup"
            aria-labelledby={id}
            aria-describedby={hint ? hintId : undefined}
            className="flex flex-wrap gap-x-6 gap-y-2"
          >
            {children}
          </div>
        ) : (
          children
        )}
        {hint ? (
          <p id={hintId} className="text-sm tracking-[0.01em] text-fg-muted">
            {hint}
          </p>
        ) : null}
      </div>
    </div>
  )
}
