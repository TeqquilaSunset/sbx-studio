import type { ReactNode } from 'react'

import { cn } from '@/shared/lib/cn'

/*
   Прогресс (T-1.7.2, 12.9): определённый — с процентом и числами,
   неопределённый — с прошедшим временем; полоса цвета текста (12.5.2),
   без анимации — меняются числа (12.11).
*/
export interface ProgressProps {
  /** 0…max; не задан — неопределённый (числа и время рядом) */
  value?: number
  max?: number
  /** Подпись под полосой: «68 из 126 МБ · 9,8 МБ/с — качается» */
  label?: ReactNode
  ariaLabel: string
  className?: string
}

export function Progress({
  value,
  max = 100,
  label,
  ariaLabel,
  className,
}: ProgressProps) {
  const percent =
    value === undefined
      ? undefined
      : Math.min(100, Math.max(0, (value / max) * 100))
  return (
    <div className={cn('flex flex-col gap-1', className)}>
      <div
        role="progressbar"
        aria-label={ariaLabel}
        {...(percent === undefined
          ? {}
          : {
              'aria-valuemin': 0,
              'aria-valuemax': 100,
              'aria-valuenow': Math.round(percent),
            })}
        className="h-1.5 overflow-hidden rounded-full bg-surface-3"
      >
        {percent !== undefined && (
          <div
            className="h-full rounded-full bg-fg"
            style={{ width: `${percent}%` }}
          />
        )}
      </div>
      {label && (
        <p className="text-sm tracking-[0.01em] text-fg-muted">{label}</p>
      )}
    </div>
  )
}
