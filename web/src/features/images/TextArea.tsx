// Многострочное поле в стиле Input дизайн-системы: инструкции агента,
// параметры инструментов. Компонента в shared/ui пока нет — стиль повторяет
// Input (граница, высота по содержимому, состояния ошибки).

import * as React from 'react'

import { cn } from '@/shared/lib/cn'
import { useFieldAria } from '@/shared/ui/field'

export interface TextAreaProps extends React.ComponentProps<'textarea'> {
  mono?: boolean
}

function TextArea({ className, mono = false, ...props }: TextAreaProps) {
  const field = useFieldAria()
  return (
    <textarea
      data-slot="textarea"
      id={field?.inputId}
      aria-describedby={props['aria-describedby'] ?? field?.describedBy}
      className={cn(
        'min-h-16 w-full rounded-xs border border-border-strong bg-surface px-2 py-1 text-md text-fg transition-colors duration-120 outline-none placeholder:text-fg-subtle',
        'aria-invalid:border-danger',
        mono && 'font-mono',
        className,
      )}
      {...props}
    />
  )
}

export { TextArea }
