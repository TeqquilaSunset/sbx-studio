import { ChevronDown } from 'lucide-react'
import * as React from 'react'

import { cn } from '@/shared/lib/cn'
import { useFieldAria } from '@/shared/ui/field'

/*
   Выбор (T-1.7.2, 12.9): нативный select в рамке элемента — стрелки
   клавиатуры работают без дополнительного кода.
*/
export interface SelectProps extends React.ComponentProps<'select'> {
  mono?: boolean
}

function Select({ className, children, mono = false, ...props }: SelectProps) {
  const field = useFieldAria()
  return (
    <div className="relative inline-flex w-full">
      <select
        data-slot="select"
        id={field?.inputId}
        aria-describedby={props['aria-describedby'] ?? field?.describedBy}
        className={cn(
          'h-8 w-full cursor-pointer appearance-none rounded-xs border border-border-strong bg-surface py-0 pl-2 pr-7 text-md text-fg transition-colors duration-120 outline-none',
          'disabled:cursor-default disabled:border-border disabled:bg-surface-2 disabled:text-fg-subtle',
          'aria-invalid:border-danger',
          mono && 'font-mono',
          className,
        )}
        {...props}
      >
        {children}
      </select>
      <ChevronDown
        aria-hidden
        className="pointer-events-none absolute right-2 top-1/2 size-4 -translate-y-1/2 text-fg-muted"
      />
    </div>
  )
}

export { Select }
