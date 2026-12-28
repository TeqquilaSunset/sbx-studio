import { cn } from '@/shared/lib/cn'

/*
   Метка состояния (T-1.7.2, 12.8): точка и слово, никогда только цвет.
   Пять состояний: работает (успех), идёт операция (кольцо акцента),
   предупреждение, ошибка, остановлено (без цвета). Вариант «pill» —
   пара «цвет текста + фон» (12.5.2); число при необходимости.
*/

export type StatusTone =
  'success' | 'warning' | 'danger' | 'running' | 'neutral'

interface ToneStyle {
  dot: string
  pill: string
}

const TONES: Record<StatusTone, ToneStyle> = {
  success: {
    dot: 'bg-success',
    pill: 'bg-success-bg text-success',
  },
  warning: {
    dot: 'bg-warning',
    pill: 'bg-warning-bg text-warning',
  },
  danger: {
    dot: 'bg-danger',
    pill: 'bg-danger-bg text-danger',
  },
  running: {
    dot: 'animate-spin border-2 border-accent border-r-transparent bg-transparent',
    pill: 'bg-surface-3 text-fg',
  },
  neutral: {
    dot: 'border-[1.5px] border-fg-muted bg-transparent',
    pill: 'bg-surface-3 text-fg-muted',
  },
}

export interface StatusBadgeProps {
  tone: StatusTone
  /** Слово состояния: «работает», «ошибка»… */
  children: React.ReactNode
  /** Вариант «pill» — плашка с фоном; по умолчанию точка и слово */
  variant?: 'plain' | 'pill'
  /** Число при необходимости: «19 из 19» */
  count?: React.ReactNode
  className?: string
}

export function StatusBadge({
  tone,
  children,
  variant = 'plain',
  count,
  className,
}: StatusBadgeProps) {
  const style = TONES[tone]
  return (
    <span
      data-tone={tone}
      data-status-badge={variant}
      className={cn(
        'inline-flex items-center gap-1.5 whitespace-nowrap',
        variant === 'pill'
          ? cn(
              'h-5 rounded-full px-2 text-sm font-medium tracking-[0.01em]',
              style.pill,
            )
          : 'text-base',
        className,
      )}
    >
      <span
        aria-hidden
        className={cn(
          'inline-block size-2 flex-none rounded-full',
          tone === 'running' && 'size-3',
          style.dot,
        )}
      />
      <span>{children}</span>
      {count !== undefined && <span className="font-mono">{count}</span>}
    </span>
  )
}
