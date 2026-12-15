import * as React from 'react'
import type { ComponentType, ReactNode } from 'react'
import { X } from 'lucide-react'
import { useTranslation } from 'react-i18next'

import { cn } from '@/shared/lib/cn'

import { Button } from '@/shared/ui/button'

/*
   Баннер (T-1.7.2, 12.9): sbx не найден, демон остановлен, метка демо.
   Цветом не выделяется — нейтральная поверхность со значком (12.5.2);
   необязательное действие и закрытие.
*/
export interface BannerProps {
  icon?: ComponentType<{ className?: string; 'aria-hidden'?: boolean }>
  title: ReactNode
  description?: ReactNode
  action?: ReactNode
  onDismiss?: () => void
  className?: string
}

export function Banner({
  icon: Icon,
  title,
  description,
  action,
  onDismiss,
  className,
}: BannerProps) {
  const { t } = useTranslation('common')
  return (
    <section
      role="status"
      className={cn(
        'flex items-start gap-3 rounded-sm border border-border bg-surface-2 px-4 py-3',
        className,
      )}
    >
      {Icon && (
        <Icon aria-hidden className="mt-0.5 size-4 flex-none text-fg-muted" />
      )}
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
          className="inline-flex size-6 flex-none cursor-pointer items-center justify-center rounded-xs text-fg-muted transition-colors duration-120 hover:bg-surface-3 hover:text-fg"
        >
          <X aria-hidden className="size-4" />
        </button>
      )}
    </section>
  )
}

/** Действие баннера — компактная вторичная кнопка */
export function BannerAction(props: React.ComponentProps<typeof Button>) {
  return <Button variant="secondary" size="sm" {...props} />
}
