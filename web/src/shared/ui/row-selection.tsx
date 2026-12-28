/*
   Общий выбор строк для списков (T-3.12.17): хук с отметкой, Shift-диапазоном
   и выбором всех строк, ячейка с флажком и строка действий над выбранными.
   Таблицы подключают его сами; стили — в row-selection.css.
*/
import {
  useCallback,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from 'react'
import { useTranslation } from 'react-i18next'

import { cn } from '@/shared/lib/cn'
import { formatNumber } from '@/shared/lib/format'
import { useLocale } from '@/shared/lib/language'
import { Button } from '@/shared/ui/button'

import './row-selection.css'

export interface RowSelectionOptions {
  /** Идентификаторы строк в порядке показа */
  ids: readonly string[]
  /** Строку нельзя отметить (занята, защищена); причина — в подсказке флажка */
  isDisabled?: (id: string) => boolean
}

export interface RowSelection {
  /** Отмеченные идентификаторы: только те, что есть в ids и не выключены */
  selected: string[]
  /** Все строки, которые можно отметить, отмечены (и такая строка есть) */
  allSelected: boolean
  /** Отмечена часть строк, которые можно отметить */
  someSelected: boolean
  isSelected: (id: string) => boolean
  /** Отметить или снять строку */
  toggle: (id: string, modifiers?: { shift?: boolean }) => void
  /** Отметить все строки, которые можно отметить */
  selectAll: () => void
  /** Снять выбор */
  clear: () => void
  /** Повесить на контейнер таблицы (onKeyDown): Esc при непустом выборе снимает его */
  onKeyDown: (event: KeyboardEvent<HTMLElement>) => void
}

function sameIds(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((id, index) => id === b[index])
}

export function useRowSelection({
  ids,
  isDisabled,
}: RowSelectionOptions): RowSelection {
  const [chosen, setChosen] = useState<ReadonlySet<string>>(() => new Set())
  const anchorRef = useRef<string | null>(null)

  const isRowDisabled = useCallback(
    (id: string) => isDisabled?.(id) === true,
    [isDisabled],
  )
  const enabledIds = useMemo(
    () => ids.filter((id) => !isRowDisabled(id)),
    [ids, isRowDisabled],
  )
  const [trackedEnabled, setTrackedEnabled] = useState<readonly string[]>(
    () => enabledIds,
  )
  // Строка выпала из списка или стала выключенной — уходит из выбора насовсем
  if (!sameIds(trackedEnabled, enabledIds)) {
    setTrackedEnabled(enabledIds)
    setChosen((prev) => {
      const next = new Set<string>()
      for (const id of enabledIds) {
        if (prev.has(id)) next.add(id)
      }
      return next
    })
  }

  const selected = useMemo(() => {
    const enabled = new Set(enabledIds)
    return ids.filter((id) => enabled.has(id) && chosen.has(id))
  }, [ids, enabledIds, chosen])
  const selectedSet = useMemo(() => new Set(selected), [selected])

  const allSelected =
    enabledIds.length > 0 && enabledIds.every((id) => selectedSet.has(id))
  const someSelected = selected.length > 0 && !allSelected

  const isSelected = useCallback(
    (id: string) => selectedSet.has(id),
    [selectedSet],
  )

  const toggle = useCallback(
    (id: string, modifiers?: { shift?: boolean }) => {
      if (!ids.includes(id) || isRowDisabled(id)) return
      if (modifiers?.shift && anchorRef.current !== null) {
        const from = ids.indexOf(anchorRef.current)
        const to = ids.indexOf(id)
        if (from !== -1 && to !== -1) {
          const start = Math.min(from, to)
          const end = Math.max(from, to)
          const range = ids.slice(start, end + 1)
          setChosen((prev) => {
            const next = new Set<string>()
            for (const item of enabledIds) {
              if (prev.has(item)) next.add(item)
            }
            for (const item of range) {
              if (!isRowDisabled(item)) next.add(item)
            }
            return next
          })
          return
        }
      }
      anchorRef.current = id
      setChosen((prev) => {
        const next = new Set<string>()
        for (const item of enabledIds) {
          if (prev.has(item)) next.add(item)
        }
        if (next.has(id)) next.delete(id)
        else next.add(id)
        return next
      })
    },
    [ids, enabledIds, isRowDisabled],
  )

  const selectAll = useCallback(() => {
    setChosen(new Set(enabledIds))
  }, [enabledIds])

  const clear = useCallback(() => {
    anchorRef.current = null
    setChosen((prev) => (prev.size === 0 ? prev : new Set()))
  }, [])

  const escapeToClear = useCallback(
    (event: KeyboardEvent<HTMLElement>) => {
      if (event.key !== 'Escape' || selected.length === 0) return
      event.preventDefault()
      event.stopPropagation()
      clear()
    },
    [selected.length, clear],
  )

  return {
    selected,
    allSelected,
    someSelected,
    isSelected,
    toggle,
    selectAll,
    clear,
    onKeyDown: escapeToClear,
  }
}

export interface SelectionCellProps {
  checked: boolean
  /** Строку нельзя отметить */
  disabled?: boolean
  /** Причина, почему нельзя — подсказкой флажка */
  disabledReason?: string
  /** Доступное имя: «Отметить <название строки>» */
  label: string
  /** Вызывается с признаком Shift клика: потребитель передаёт `(mods) => selection.toggle(id, mods)` */
  onToggle: (modifiers: { shift: boolean }) => void
  className?: string
}

/** Флажок строки с зоной нажатия 24×24; таблица и виртуальная сетка используют его одинаково */
export function SelectionCheckbox({
  checked,
  disabled = false,
  disabledReason,
  label,
  onToggle,
}: SelectionCellProps) {
  return (
    <label
      className={cn(
        'flex size-6 items-center justify-center',
        disabled ? 'cursor-default' : 'cursor-pointer',
      )}
    >
      {/* Прозрачное поле вокруг флажка: зона нажатия 24×24 при размере 16 */}
      <input
        type="checkbox"
        className="size-4 cursor-pointer accent-accent-solid disabled:cursor-default disabled:opacity-50"
        aria-label={label}
        aria-description={disabledReason}
        checked={checked}
        disabled={disabled}
        readOnly
        title={disabledReason}
        onClick={(event) => {
          // Состояние меняет только хук: управляемый флажок React возвращает
          // к значению checked после события (preventDefault сломал бы это)
          onToggle({ shift: event.shiftKey })
        }}
        onKeyDown={(event) => {
          // Shift+Space с клавиатуры — тот же диапазон от якоря, что Shift-клик
          if (event.key === ' ' && event.shiftKey) {
            event.preventDefault()
            onToggle({ shift: true })
          }
        }}
      />
    </label>
  )
}

export function SelectionCell({
  checked,
  disabled = false,
  disabledReason,
  label,
  onToggle,
  className,
}: SelectionCellProps) {
  return (
    <td className={cn('sbx-select-cell', className)}>
      <SelectionCheckbox
        checked={checked}
        disabled={disabled}
        disabledReason={disabledReason}
        label={label}
        onToggle={onToggle}
      />
    </td>
  )
}

export interface SelectionBarProps {
  count: number
  onClear: () => void
  /** Действия над выбранными: «Удалить выбранные» … */
  children?: ReactNode
  className?: string
}

export function SelectionBar({
  count,
  onClear,
  children,
  className,
}: SelectionBarProps) {
  const { t } = useTranslation('ui')
  const locale = useLocale()

  if (count === 0) return null

  return (
    <div
      role="toolbar"
      aria-label={t('selection.barLabel')}
      className={cn(
        'sbx-selection-bar sticky top-0 z-10 flex flex-wrap items-center gap-3 rounded-sm border border-border bg-surface-2 px-3 py-2',
        className,
      )}
      onKeyDown={(event) => {
        if (event.key !== 'Escape') return
        event.preventDefault()
        event.stopPropagation()
        onClear()
      }}
    >
      <span className="text-base text-fg">
        {t('selection.selected', {
          count: formatNumber(count, { lang: locale }),
        })}
      </span>
      {children}
      <Button variant="ghost" size="sm" className="ml-auto" onClick={onClear}>
        {t('selection.clear')}
      </Button>
    </div>
  )
}
