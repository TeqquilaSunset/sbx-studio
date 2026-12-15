import * as React from 'react'

import { cn } from '@/shared/lib/cn'
import { useFieldAria } from '@/shared/ui/field'

/*
   Поле ввода (T-1.7.2, 12.9): высота 32 px, граница элементов
   (--border-strong), моноширинный вариант для значений, которые сверяют.
   Состояния: заполнено (по умолчанию), ошибка (aria-invalid), только
   чтение, недоступен. Подпись, подсказка и ошибка — в Field.
*/
export interface InputProps extends React.ComponentProps<'input'> {
  /** Моноширинный вариант: команды, адреса, пути */
  mono?: boolean
}

function Input({ className, type, mono = false, ...props }: InputProps) {
  const field = useFieldAria()
  return (
    <input
      type={type}
      data-slot="input"
      id={field?.inputId}
      aria-describedby={props['aria-describedby'] ?? field?.describedBy}
      className={cn(
        'h-8 w-full min-w-0 rounded-xs border border-border-strong bg-surface px-2 text-md text-fg transition-colors duration-120 outline-none placeholder:text-fg-subtle',
        'disabled:cursor-default disabled:border-border disabled:bg-surface-2 disabled:text-fg-subtle',
        'read-only:cursor-default read-only:border-border read-only:bg-surface-2 read-only:text-fg-muted',
        'aria-invalid:border-danger',
        mono && 'font-mono',
        className,
      )}
      {...props}
    />
  )
}

export { Input }
