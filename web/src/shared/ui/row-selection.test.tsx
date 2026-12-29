// Выбор строк: флажки, Shift-клик и Shift+Space — диапазон от якоря (NFR-A11Y-04).
import {
  act,
  createEvent,
  fireEvent,
  render,
  renderHook,
  screen,
  within,
} from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useEffect, useRef } from 'react'
import { describe, expect, it, vi } from 'vitest'

import '@/app/i18n'

import ruUi from '@/locales/ru/ui.json'
import { Button } from '@/shared/ui/button'
import {
  SelectionBar,
  SelectionCell,
  SelectionCheckbox,
  useRowSelection,
} from '@/shared/ui/row-selection'

const DEFAULT_IDS = ['dotnet10', 'sbx-kit-builder', 'node22'] as const
const DISABLED_REASON = 'Песочница занята'

function rowLabel(id: string): string {
  return `Отметить ${id}`
}

interface TestTableProps {
  ids?: readonly string[]
  disabled?: readonly string[]
}

/** Виртуальная сетка: строки и ячейки — div, флажок — общий SelectionCheckbox */
function TestGrid({ ids = DEFAULT_IDS }: TestTableProps) {
  const selection = useRowSelection({ ids })
  return (
    <div role="grid">
      {ids.map((id) => (
        <div role="row" key={id}>
          <div role="cell" className="sbx-select-cell flex items-center">
            <SelectionCheckbox
              checked={selection.isSelected(id)}
              label={rowLabel(id)}
              onToggle={(modifiers) => selection.toggle(id, modifiers)}
            />
          </div>
          <div role="cell">{id}</div>
        </div>
      ))}
    </div>
  )
}

function TestTable({ ids = DEFAULT_IDS, disabled = [] }: TestTableProps) {
  const selection = useRowSelection({
    ids,
    isDisabled: (id) => disabled.includes(id),
  })
  const selectAllRef = useRef<HTMLInputElement>(null)
  useEffect(() => {
    if (selectAllRef.current) {
      selectAllRef.current.indeterminate = selection.someSelected
    }
  }, [selection.someSelected])

  return (
    <div onKeyDown={selection.onKeyDown}>
      <SelectionBar count={selection.selected.length} onClear={selection.clear}>
        <Button size="sm">Удалить выбранные</Button>
      </SelectionBar>
      <table>
        <thead>
          <tr>
            <th>
              <input
                ref={selectAllRef}
                type="checkbox"
                aria-label={ruUi.selection.selectAll}
                checked={selection.allSelected}
                onChange={(event) => {
                  if (event.target.checked) selection.selectAll()
                  else selection.clear()
                }}
              />
            </th>
            <th>Имя</th>
          </tr>
        </thead>
        <tbody>
          {ids.map((id) => (
            <tr key={id}>
              <SelectionCell
                checked={selection.isSelected(id)}
                disabled={disabled.includes(id)}
                disabledReason={
                  disabled.includes(id) ? DISABLED_REASON : undefined
                }
                label={rowLabel(id)}
                onToggle={(modifiers) => selection.toggle(id, modifiers)}
              />
              <td>{id}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

describe('выбор строк', () => {
  it('клик по флажку строки отмечает только её, повторный клик снимает', async () => {
    const user = userEvent.setup()
    render(<TestTable />)
    const first = screen.getByRole('checkbox', { name: rowLabel('dotnet10') })
    const second = screen.getByRole('checkbox', {
      name: rowLabel('sbx-kit-builder'),
    })
    expect(first).not.toBeChecked()
    await user.click(first)
    expect(first).toBeChecked()
    expect(second).not.toBeChecked()
    await user.click(first)
    expect(first).not.toBeChecked()
    expect(second).not.toBeChecked()
  })

  it('Space на флажке строки в фокусе меняет отметку', async () => {
    const user = userEvent.setup()
    render(<TestTable />)
    const first = screen.getByRole('checkbox', { name: rowLabel('dotnet10') })
    first.focus()
    await user.keyboard(' ')
    expect(first).toBeChecked()
    await user.keyboard(' ')
    expect(first).not.toBeChecked()
  })

  it('Shift+Space на флажке отмечает диапазон от якоря', async () => {
    const user = userEvent.setup()
    render(<TestTable />)
    const first = screen.getByRole('checkbox', { name: rowLabel('dotnet10') })
    const second = screen.getByRole('checkbox', {
      name: rowLabel('sbx-kit-builder'),
    })
    const third = screen.getByRole('checkbox', { name: rowLabel('node22') })
    await user.click(first)
    third.focus()
    await user.keyboard('{Shift>} {/Shift}')
    expect(first).toBeChecked()
    expect(second).toBeChecked()
    expect(third).toBeChecked()
  })

  it('в сетке (div вместо td) тот же флажок: Shift+Space и зона нажатия 24×24', async () => {
    const user = userEvent.setup()
    render(<TestGrid />)
    const first = screen.getByRole('checkbox', { name: rowLabel('dotnet10') })
    const second = screen.getByRole('checkbox', {
      name: rowLabel('sbx-kit-builder'),
    })
    const third = screen.getByRole('checkbox', { name: rowLabel('node22') })
    // Зона нажатия — прозрачное поле 24×24 (size-6) вокруг флажка 16×16
    expect(first.closest('label')).toHaveClass('size-6')
    expect(first).toHaveClass('size-4')
    await user.click(first)
    third.focus()
    await user.keyboard('{Shift>} {/Shift}')
    expect(first).toBeChecked()
    expect(second).toBeChecked()
    expect(third).toBeChecked()
  })

  it('Shift-клик отмечает диапазон от якоря, не снимая уже отмеченные', async () => {
    const user = userEvent.setup()
    render(<TestTable />)
    const first = screen.getByRole('checkbox', { name: rowLabel('dotnet10') })
    const second = screen.getByRole('checkbox', {
      name: rowLabel('sbx-kit-builder'),
    })
    const third = screen.getByRole('checkbox', { name: rowLabel('node22') })

    await user.click(first)
    await user.keyboard('{Shift>}')
    await user.click(third)
    await user.keyboard('{/Shift}')
    expect(first).toBeChecked()
    expect(second).toBeChecked()
    expect(third).toBeChecked()

    await user.click(third)
    expect(third).not.toBeChecked()
    await user.keyboard('{Shift>}')
    await user.click(second)
    await user.keyboard('{/Shift}')
    expect(first).toBeChecked()
    expect(second).toBeChecked()
    expect(third).toBeChecked()
  })

  it('Shift-клик без якоря ведёт себя как обычный клик', async () => {
    const user = userEvent.setup()
    render(<TestTable />)
    const first = screen.getByRole('checkbox', { name: rowLabel('dotnet10') })
    const second = screen.getByRole('checkbox', {
      name: rowLabel('sbx-kit-builder'),
    })
    const third = screen.getByRole('checkbox', { name: rowLabel('node22') })
    await user.keyboard('{Shift>}')
    await user.click(third)
    await user.keyboard('{/Shift}')
    expect(first).not.toBeChecked()
    expect(second).not.toBeChecked()
    expect(third).toBeChecked()
  })

  it('«Выбрать все» отмечает доступные строки, часть выбранных даёт indeterminate', async () => {
    const user = userEvent.setup()
    render(<TestTable disabled={['sbx-kit-builder']} />)
    const selectAll = screen.getByRole('checkbox', {
      name: ruUi.selection.selectAll,
    })
    const first = screen.getByRole('checkbox', { name: rowLabel('dotnet10') })
    const second = screen.getByRole('checkbox', {
      name: rowLabel('sbx-kit-builder'),
    })
    const third = screen.getByRole('checkbox', { name: rowLabel('node22') })

    await user.click(first)
    expect(first).toBeChecked()
    expect(selectAll).toBePartiallyChecked()

    await user.click(selectAll)
    expect(first).toBeChecked()
    expect(second).not.toBeChecked()
    expect(third).toBeChecked()
    expect(selectAll).toBeChecked()
    expect(selectAll).not.toBePartiallyChecked()

    await user.click(selectAll)
    expect(first).not.toBeChecked()
    expect(second).not.toBeChecked()
    expect(third).not.toBeChecked()
    expect(selectAll).not.toBeChecked()
    expect(selectAll).not.toBePartiallyChecked()
  })

  it('Esc на контейнере таблицы снимает выбор, при пустом выборе не перехватывается', async () => {
    const user = userEvent.setup()
    const parentKeyDown = vi.fn()
    render(
      <div onKeyDown={parentKeyDown}>
        <TestTable />
      </div>,
    )
    const container = screen.getByRole('table').parentElement
    if (!container) throw new Error('Контейнер таблицы не найден')

    const emptyEvent = createEvent.keyDown(container, { key: 'Escape' })
    fireEvent(container, emptyEvent)
    expect(emptyEvent.defaultPrevented).toBe(false)
    expect(parentKeyDown).toHaveBeenCalledTimes(1)

    const first = screen.getByRole('checkbox', { name: rowLabel('dotnet10') })
    await user.click(first)
    expect(first).toBeChecked()

    const event = createEvent.keyDown(container, { key: 'Escape' })
    fireEvent(container, event)
    expect(event.defaultPrevented).toBe(true)
    expect(first).not.toBeChecked()
    expect(screen.queryByRole('toolbar')).not.toBeInTheDocument()
    expect(parentKeyDown).toHaveBeenCalledTimes(1)
  })

  it('флажок строки подписан названием, у выключенного — disabled и причина', async () => {
    const user = userEvent.setup()
    render(<TestTable disabled={['node22']} />)
    const available = screen.getByRole('checkbox', {
      name: rowLabel('dotnet10'),
    })
    expect(available).toHaveAttribute('aria-label', rowLabel('dotnet10'))
    expect(available).not.toBeDisabled()
    expect(available).not.toHaveAttribute('title')

    const blocked = screen.getByRole('checkbox', { name: rowLabel('node22') })
    expect(blocked).toBeDisabled()
    expect(blocked).toHaveAttribute('title', DISABLED_REASON)
    expect(blocked).toHaveAttribute('aria-description', DISABLED_REASON)
    await user.click(blocked)
    expect(blocked).not.toBeChecked()
  })
})

describe('useRowSelection', () => {
  it('выключенная строка не отмечается и уходит из выбора, когда её исключили из ids', () => {
    interface Props {
      ids: readonly string[]
      isDisabled?: (id: string) => boolean
    }
    const { result, rerender } = renderHook(
      ({ ids, isDisabled }: Props) => useRowSelection({ ids, isDisabled }),
      {
        initialProps: {
          ids: ['a', 'b', 'c'],
          isDisabled: (id: string) => id === 'b',
        } as Props,
      },
    )
    act(() => result.current.toggle('b'))
    expect(result.current.selected).toEqual([])
    expect(result.current.isSelected('b')).toBe(false)

    act(() => result.current.toggle('c'))
    act(() => result.current.toggle('a'))
    expect(result.current.selected).toEqual(['a', 'c'])

    rerender({
      ids: ['b', 'c', 'a'],
      isDisabled: (id: string) => id === 'b',
    })
    expect(result.current.selected).toEqual(['c', 'a'])

    rerender({
      ids: ['c'],
      isDisabled: (id: string) => id === 'b',
    })
    expect(result.current.selected).toEqual(['c'])

    rerender({
      ids: ['c', 'a'],
      isDisabled: (id: string) => id === 'b',
    })
    expect(result.current.selected).toEqual(['c'])
  })

  it('ставшая выключенной строка уходит из выбора и не возвращается', () => {
    interface Props {
      isDisabled?: (id: string) => boolean
    }
    const { result, rerender } = renderHook(
      ({ isDisabled }: Props) =>
        useRowSelection({ ids: ['a', 'b'], isDisabled }),
      { initialProps: { isDisabled: undefined } as Props },
    )
    act(() => result.current.toggle('a'))
    expect(result.current.selected).toEqual(['a'])

    rerender({ isDisabled: (id: string) => id === 'a' })
    expect(result.current.selected).toEqual([])

    rerender({ isDisabled: undefined })
    expect(result.current.selected).toEqual([])
  })

  it('selectAll отмечает доступные строки, clear сбрасывает выбор и якорь', () => {
    const { result } = renderHook(() =>
      useRowSelection({
        ids: ['a', 'b', 'c', 'd'],
        isDisabled: (id) => id === 'b',
      }),
    )
    act(() => result.current.selectAll())
    expect(result.current.selected).toEqual(['a', 'c', 'd'])
    expect(result.current.allSelected).toBe(true)
    expect(result.current.someSelected).toBe(false)

    act(() => result.current.selectAll())
    expect(result.current.selected).toEqual(['a', 'c', 'd'])

    act(() => result.current.toggle('a'))
    expect(result.current.selected).toEqual(['c', 'd'])
    expect(result.current.allSelected).toBe(false)
    expect(result.current.someSelected).toBe(true)

    act(() => result.current.clear())
    expect(result.current.selected).toEqual([])
    expect(result.current.allSelected).toBe(false)
    expect(result.current.someSelected).toBe(false)

    act(() => result.current.toggle('d', { shift: true }))
    expect(result.current.selected).toEqual(['d'])
  })

  it('Shift-диапазон пропускает выключенные строки', () => {
    const { result } = renderHook(() =>
      useRowSelection({
        ids: ['a', 'b', 'c'],
        isDisabled: (id) => id === 'b',
      }),
    )
    act(() => result.current.toggle('a'))
    act(() => result.current.toggle('c', { shift: true }))
    expect(result.current.selected).toEqual(['a', 'c'])
  })
})

describe('SelectionBar', () => {
  it('при нуле не рендерится', () => {
    const { container } = render(
      <SelectionBar count={0} onClear={() => {}}>
        <Button size="sm">Удалить выбранные</Button>
      </SelectionBar>,
    )
    expect(container).toBeEmptyDOMElement()
  })

  it('показывает число выбранных, действия и снимает выбор кнопкой и Esc', async () => {
    const user = userEvent.setup()
    const onClear = vi.fn()
    render(
      <SelectionBar count={2} onClear={onClear}>
        <Button size="sm">Удалить выбранные</Button>
      </SelectionBar>,
    )
    const bar = screen.getByRole('toolbar', {
      name: ruUi.selection.barLabel,
    })
    expect(within(bar).getByText('Выбрано: 2')).toBeInTheDocument()
    const action = within(bar).getByRole('button', {
      name: 'Удалить выбранные',
    })
    expect(action).toBeInTheDocument()

    await user.click(
      within(bar).getByRole('button', { name: ruUi.selection.clear }),
    )
    expect(onClear).toHaveBeenCalledTimes(1)

    action.focus()
    await user.keyboard('{Escape}')
    expect(onClear).toHaveBeenCalledTimes(2)
  })
})
