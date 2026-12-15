import type { ReactNode } from 'react'

import { cn } from '@/shared/lib/cn'

/*
   Пары «ключ — значение» (T-1.7.2, 12.9): карточка сущности; значения,
   которые сверяют (версия, адрес, размер), — моноширинно.
*/
export interface KeyValueItem {
  term: ReactNode
  value: ReactNode
  mono?: boolean
}

export function KeyValueList({
  items,
  className,
}: {
  items: readonly KeyValueItem[]
  className?: string
}) {
  return (
    <dl className={cn('flex flex-wrap gap-x-6 gap-y-2', className)}>
      {items.map((item, index) => (
        <div
          // Значения-паритет: ключ известен на этапе сборки данных
          key={index}
          className="flex items-baseline gap-2"
        >
          <dt className="text-md text-fg-muted">{item.term}</dt>
          <dd className={cn('text-md text-fg', item.mono && 'font-mono')}>
            {item.value}
          </dd>
        </div>
      ))}
    </dl>
  )
}
