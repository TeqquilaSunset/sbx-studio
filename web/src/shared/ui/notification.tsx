import { CircleAlert, CircleCheck, Info, TriangleAlert, X } from 'lucide-react'
import type { ComponentType, ReactNode } from 'react'
import { useTranslation } from 'react-i18next'

import { cn } from '@/shared/lib/cn'

/*
   Уведомление (T-1.7.2, 12.9): результат действия. Успех, нейтральное и
   предупреждение — role=status, ошибка — role=alert. Ошибки, требующие
   решения, — карточкой ошибки, не тостом (12.14). Предупреждение (T-3.12.20) —
   выполнено частично или нужно вернуться: несохранённые изменения, итог
   массового действия со сбоями.
*/
export type NotificationTone = 'success' | 'error' | 'neutral' | 'warning'

const TONE_ICON: Record<
  NotificationTone,
  ComponentType<{ className?: string }>
> = {
  success: CircleCheck,
  error: CircleAlert,
  neutral: Info,
  warning: TriangleAlert,
}

export interface NotificationProps {
  tone: NotificationTone
  title: ReactNode
  description?: ReactNode
  action?: ReactNode
  onDismiss?: () => void
  className?: string
}

export function Notification({
  tone,
  title,
  description,
  action,
  onDismiss,
  className,
}: NotificationProps) {
  const { t } = useTranslation('common')
  const Icon = TONE_ICON[tone]
  return (
    <div
      role={tone === 'error' ? 'alert' : 'status'}
      data-tone={tone}
      className={cn(
        'flex items-start gap-3 rounded-sm border border-border bg-surface px-4 py-3 shadow-layer',
        tone === 'error' && 'border-danger-bg',
        className,
      )}
    >
      <Icon
        aria-hidden
        className={cn(
          'mt-0.5 size-4 flex-none',
          tone === 'success' && 'text-success',
          tone === 'error' && 'text-danger',
          tone === 'neutral' && 'text-fg-muted',
          tone === 'warning' && 'text-warning',
        )}
      />
      <div className="min-w-0 flex-1">
        <p className="font-medium text-fg">{title}</p>
        {description && (
          <p className="mt-1 max-w-[65ch] text-md text-fg-muted">
            {description}
          </p>
        )}
        {action && <div className="mt-2">{action}</div>}
      </div>
      {onDismiss && (
        <button
          type="button"
          onClick={onDismiss}
          aria-label={t('actions.close')}
          className="inline-flex size-6 flex-none cursor-pointer items-center justify-center rounded-xs text-fg-muted transition-colors duration-120 hover:bg-surface-2 hover:text-fg"
        >
          <X aria-hidden className="size-4" />
        </button>
      )}
    </div>
  )
}
