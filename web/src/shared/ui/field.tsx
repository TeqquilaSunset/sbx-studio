import { createContext, useContext, useId, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'

import { cn } from '@/shared/lib/cn'

/*
   Поле с подписью (T-1.7.2, 12.9, 12.10): подпись над полем, подсказка под
   полем, предупреждение и ошибка — под подсказкой. Поле внутри связывается
   с подписью и описаниями через контекст. Пометки обязательного и
   необязательного поля — T-3.12.21 (шаг 5).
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
  /** Поле обязательно: у подписи — пометка `*` */
  required?: boolean
  /**
     Поле необязательно: в подсказке — «Необязательно» перед текстом подсказки
     (или вместо него). Вместе с `required` приоритет у `required`: показывается
     только пометка `*`, слово «Необязательно» не показывается.
  */
  optional?: boolean
  /** Подсказка: что меняет и когда применится (12.13) */
  hint?: ReactNode
  warning?: ReactNode
  error?: ReactNode
  children: ReactNode
  className?: string
}

export function Field({
  label,
  required = false,
  optional = false,
  hint,
  warning,
  error,
  children,
  className,
}: FieldProps) {
  const { t } = useTranslation('ui')
  const id = useId()
  const hintId = `${id}-hint`
  const warningId = `${id}-warning`
  const errorId = `${id}-error`
  // Вместе с required приоритет у required: слово «Необязательно» не показывается
  const showOptional = optional && !required
  const hintContent = showOptional ? (
    <>
      {t('field.optional')}
      {hint ? <> {hint}</> : null}
    </>
  ) : (
    hint
  )
  const describedBy = [
    hintContent && hintId,
    warning && warningId,
    error && errorId,
  ]
    .filter(Boolean)
    .join(' ')

  return (
    <div className={cn('flex w-full flex-col gap-1', className)}>
      <label htmlFor={id} className="font-medium text-fg">
        {label}
        {required ? (
          <>
            <span aria-hidden="true" className="text-danger">
              *
            </span>
            <span className="sr-only"> {t('field.required')}</span>
          </>
        ) : null}
      </label>
      <FieldContext
        value={{ inputId: id, describedBy: describedBy || undefined }}
      >
        {children}
      </FieldContext>
      {hintContent && (
        <p id={hintId} className="text-sm tracking-[0.01em] text-fg-muted">
          {hintContent}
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
