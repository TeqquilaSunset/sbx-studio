import { createContext, useContext, useId, type ReactNode } from 'react'

import { cn } from '@/shared/lib/cn'

/*
   Поле с подписью (T-1.7.2, 12.9, 12.10): подпись над полем, подсказка под
   полем, предупреждение и ошибка — под подсказкой. Поле внутри связывается
   с подписью и описаниями через контекст.
*/

interface FieldAria {
  inputId: string
  describedBy?: string
}

const FieldContext = createContext<FieldAria | null>(null)

export function useFieldAria(): FieldAria | null {
  return useContext(FieldContext)
}

export interface FieldProps {
  label: ReactNode
  /** Подсказка: что меняет и когда применится (12.13) */
  hint?: ReactNode
  warning?: ReactNode
  error?: ReactNode
  children: ReactNode
  className?: string
}

export function Field({
  label,
  hint,
  warning,
  error,
  children,
  className,
}: FieldProps) {
  const id = useId()
  const hintId = `${id}-hint`
  const warningId = `${id}-warning`
  const errorId = `${id}-error`
  const describedBy = [hint && hintId, warning && warningId, error && errorId]
    .filter(Boolean)
    .join(' ')

  return (
    <div className={cn('flex w-full flex-col gap-1', className)}>
      <label htmlFor={id} className="font-medium text-fg">
        {label}
      </label>
      <FieldContext
        value={{ inputId: id, describedBy: describedBy || undefined }}
      >
        {children}
      </FieldContext>
      {hint && (
        <p id={hintId} className="text-sm tracking-[0.01em] text-fg-muted">
          {hint}
        </p>
      )}
      {warning && (
        <p id={warningId} className="text-sm tracking-[0.01em] text-warning">
          {warning}
        </p>
      )}
      {error && (
        <p
          id={errorId}
          role="alert"
          className="text-sm tracking-[0.01em] text-danger"
        >
          {error}
        </p>
      )}
    </div>
  )
}
