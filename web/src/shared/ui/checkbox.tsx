import type { ReactNode } from 'react'

import { cn } from '@/shared/lib/cn'

/*
   Флажок (T-1.7.2, 12.9): нативный элемент с акцентной заливкой включённого
   состояния; Space переключает без дополнительного кода.
*/
export interface CheckboxProps {
  label: ReactNode
  className?: string
  inputProps?: React.ComponentProps<'input'>
}

export function Checkbox({ label, className, inputProps }: CheckboxProps) {
  return (
    <label
      className={cn(
        'inline-flex min-h-6 cursor-pointer items-center gap-1.5 text-md text-fg',
        inputProps?.disabled && 'cursor-default',
        className,
      )}
    >
      <input
        type="checkbox"
        className={cn(
          'size-4 flex-none cursor-pointer accent-accent-solid',
          inputProps?.disabled &&
            'cursor-default accent-fg-subtle disabled:opacity-50',
        )}
        {...inputProps}
      />
      <span>{label}</span>
    </label>
  )
}
