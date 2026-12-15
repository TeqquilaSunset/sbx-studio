import * as React from 'react'
import type { ComponentType, ReactNode } from 'react'

import { cn } from '@/shared/lib/cn'

import { Button } from '@/shared/ui/button'

/*
   Пустое состояние (T-1.7.2, 12.9): что здесь появится и что нажать;
   с действием и без. Воздух вокруг — 48 px (12.7).
*/
export interface EmptyStateProps {
  icon?: ComponentType<{ className?: string; 'aria-hidden'?: boolean }>
  title: ReactNode
  description?: ReactNode
  /** Подпись действия; обработчик — onClick в actionProps */
  action?: ReactNode
  className?: string
}

export function EmptyState({
  icon: Icon,
  title,
  description,
  action,
  className,
}: EmptyStateProps) {
  return (
    <div
      className={cn(
        'flex flex-col items-center gap-2 px-6 py-12 text-center',
        className,
      )}
    >
      {Icon && <Icon aria-hidden className="mb-1 size-8 text-fg-subtle" />}
      <p className="text-lg font-medium text-fg">{title}</p>
      {description && (
        <p className="max-w-[65ch] text-md text-fg-muted">{description}</p>
      )}
      {action && <div className="mt-3">{action}</div>}
    </div>
  )
}

/** Готовое действие пустого состояния — вторичная кнопка */
export function EmptyStateAction({
  children,
  ...props
}: React.ComponentProps<typeof Button>) {
  return (
    <Button variant="secondary" {...props}>
      {children}
    </Button>
  )
}
