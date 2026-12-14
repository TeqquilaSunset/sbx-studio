import { CircleAlert, Loader2 } from 'lucide-react'
import * as React from 'react'
import { useTranslation } from 'react-i18next'

import { cn } from '@/shared/lib/cn'

/*
   Таблица (T-1.7.2, 12.9): строка 32 px, плотный вариант 28 px, заголовки
   прописными на --surface-2; состояния загрузки, пусто, ошибка — строкой
   на всю ширину со словом, выбранная строка — поверхностью --surface-2.
*/
export function Table({
  className,
  dense = false,
  ...props
}: React.ComponentProps<'table'> & { dense?: boolean }) {
  return (
    <table
      data-dense={dense || undefined}
      className={cn(
        'w-full border-collapse text-base',
        dense && '[&_td]:h-7 [&_th]:py-1',
        className,
      )}
      {...props}
    />
  )
}

export function TableHeader({
  className,
  ...props
}: React.ComponentProps<'thead'>) {
  return <thead className={className} {...props} />
}

export function TableBody({
  className,
  ...props
}: React.ComponentProps<'tbody'>) {
  return <tbody className={className} {...props} />
}

export function TableRow({
  className,
  selected = false,
  ...props
}: React.ComponentProps<'tr'> & { selected?: boolean }) {
  return (
    <tr
      aria-selected={selected || undefined}
      className={cn(
        'border-b border-border-subtle transition-colors duration-120 last:border-b-0 hover:bg-surface-2',
        selected && 'bg-surface-2',
        className,
      )}
      {...props}
    />
  )
}

export function TableHead({ className, ...props }: React.ComponentProps<'th'>) {
  return (
    <th
      scope="col"
      className={cn(
        'border-b border-border bg-surface-2 px-3 py-1.5 text-left text-caps whitespace-nowrap text-fg-muted',
        className,
      )}
      {...props}
    />
  )
}

export function TableCell({ className, ...props }: React.ComponentProps<'td'>) {
  return <td className={cn('h-8 px-3 align-middle', className)} {...props} />
}

export type TableStateKind = 'loading' | 'empty' | 'error'

/** Строка состояния на всю ширину: загрузка, пусто, ошибка — со словом */
export function TableStateRow({
  state,
  colSpan,
  children,
}: {
  state: TableStateKind
  colSpan: number
  children?: React.ReactNode
}) {
  const { t } = useTranslation('ui')
  const fallback: Record<TableStateKind, string> = {
    loading: t('table.loading'),
    empty: t('table.empty'),
    error: t('table.error'),
  }
  return (
    <tbody>
      <tr aria-busy={state === 'loading' || undefined}>
        <td colSpan={colSpan} className="px-3 py-6 text-center align-middle">
          <span
            className={cn(
              'inline-flex items-center gap-2 text-fg-muted',
              state === 'error' && 'text-danger',
            )}
          >
            {state === 'loading' && (
              <Loader2 aria-hidden className="size-4 animate-spin" />
            )}
            {state === 'error' && (
              <CircleAlert aria-hidden className="size-4" />
            )}
            {children ?? fallback[state]}
          </span>
        </td>
      </tr>
    </tbody>
  )
}
