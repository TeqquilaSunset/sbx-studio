import type { ReactNode } from 'react'

import { cn } from '@/shared/lib/cn'

/*
   Радиокнопка (T-1.7.2, 12.9): нативный элемент в группе по имени;
   включённая — акцентной заливкой (--accent-solid).
*/
export interface RadioProps {
  label: ReactNode
  name: string
  className?: string
  inputProps?: React.ComponentProps<'input'>
}

export function Radio({ label, name, className, inputProps }: RadioProps) {
  return (
    <label
      className={cn(
        'inline-flex min-h-6 cursor-pointer items-center gap-1.5 text-md text-fg',
        inputProps?.disabled && 'cursor-default',
        className,
      )}
    >
      <input
        type="radio"
        name={name}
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
