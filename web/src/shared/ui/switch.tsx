import type { ReactNode } from 'react'

import { cn } from '@/shared/lib/cn'

/*
   Переключатель (T-1.7.2, 12.9): роль switch, включённая заливка —
   --accent-solid без текста (12.5.4); состояние дублируется aria-checked.
*/
export interface SwitchProps {
  label: ReactNode
  checked: boolean
  onCheckedChange?: (checked: boolean) => void
  disabled?: boolean
  className?: string
}

export function Switch({
  label,
  checked,
  onCheckedChange,
  disabled = false,
  className,
}: SwitchProps) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      disabled={disabled}
      onClick={() => {
        onCheckedChange?.(!checked)
      }}
      className={cn(
        'inline-flex min-h-6 items-center gap-2 text-md text-fg',
        disabled ? 'cursor-default text-fg-subtle' : 'cursor-pointer',
        className,
      )}
    >
      <span
        aria-hidden
        className={cn(
          'relative inline-flex h-4 w-8 flex-none items-center rounded-full border transition-colors duration-120',
          checked
            ? 'border-accent-solid bg-accent-solid'
            : 'border-border-strong bg-surface-2',
          disabled && 'opacity-50',
        )}
      >
        <span
          className={cn(
            'absolute inline-block size-3 rounded-full border transition-transform duration-120 ease-pult',
            checked
              ? 'left-4 translate-x-0 border-accent-solid bg-surface'
              : 'left-0.5 border-border-strong bg-surface',
          )}
        />
      </span>
      <span>{label}</span>
    </button>
  )
}
