// Тесты меню действий (T-3.12.41): открытие и закрытие кнопкой «Ещё», выбор
// пункта, Escape и клик мимо, опасный пункт после разделителя, выключенный
// пункт, стрелки, Home и End, атрибуты кнопки и списка.

import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'

import '@/app/i18n'
import { ActionMenu, type ActionMenuItem } from '@/shared/ui/action-menu'

const LABEL = 'Действия с профилем «OpenCode»'

function menuItems(
  overrides: Partial<ActionMenuItem>[] = [],
): ActionMenuItem[] {
  const base: ActionMenuItem[] = [
    { id: 'duplicate', label: 'Дублировать…', onSelect: vi.fn() },
    { id: 'file', label: 'Файл профиля', onSelect: vi.fn() },
    {
      id: 'rename',
      label: 'Переименовать',
      onSelect: vi.fn(),
      disabled: true,
    },
    {
      id: 'delete',
      label: 'Удалить…',
      onSelect: vi.fn(),
      destructive: true,
    },
  ]
  return base.map((item, index) => ({ ...item, ...overrides[index] }))
}

describe('ActionMenu', () => {
  it('открывается и закрывается по кнопке «Ещё»', async () => {
    const user = userEvent.setup()
    render(<ActionMenu items={menuItems()} label={LABEL} />)

    const trigger = screen.getByRole('button', { name: `Ещё: ${LABEL}` })
    expect(trigger).toHaveAttribute('aria-label', `Ещё: ${LABEL}`)
    expect(trigger).toHaveAttribute('aria-haspopup', 'menu')
    expect(trigger).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByRole('menu')).not.toBeInTheDocument()

    await user.click(trigger)
    expect(trigger).toHaveAttribute('aria-expanded', 'true')
    const menu = screen.getByRole('menu', { name: LABEL })
    expect(trigger).toHaveAttribute('aria-controls', menu.id)
    expect(
      within(menu).getByRole('menuitem', { name: 'Дублировать…' }),
    ).toBeInTheDocument()

    await user.click(trigger)
    expect(trigger).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByRole('menu')).not.toBeInTheDocument()
  })

  it('при открытии фокус на первом доступном пункте', async () => {
    const user = userEvent.setup()
    render(<ActionMenu items={menuItems()} label={LABEL} />)

    await user.click(screen.getByRole('button', { name: `Ещё: ${LABEL}` }))
    expect(screen.getByRole('menuitem', { name: 'Дублировать…' })).toHaveFocus()
  })

  it('выбор пункта вызывает onSelect, закрывает список и возвращает фокус кнопке', async () => {
    const user = userEvent.setup()
    const items = menuItems()
    render(<ActionMenu items={items} label={LABEL} />)
    const trigger = screen.getByRole('button', { name: `Ещё: ${LABEL}` })

    await user.click(trigger)
    await user.click(screen.getByRole('menuitem', { name: 'Файл профиля' }))

    expect(items[1]?.onSelect).toHaveBeenCalledTimes(1)
    expect(items[0]?.onSelect).not.toHaveBeenCalled()
    expect(screen.queryByRole('menu')).not.toBeInTheDocument()
    expect(trigger).toHaveFocus()
  })

  it('Escape закрывает список и возвращает фокус кнопке', async () => {
    const user = userEvent.setup()
    render(<ActionMenu items={menuItems()} label={LABEL} />)
    const trigger = screen.getByRole('button', { name: `Ещё: ${LABEL}` })

    await user.click(trigger)
    expect(screen.getByRole('menuitem', { name: 'Дублировать…' })).toHaveFocus()
    await user.keyboard('{Escape}')

    expect(screen.queryByRole('menu')).not.toBeInTheDocument()
    expect(trigger).toHaveFocus()
  })

  it('клик вне списка закрывает его', async () => {
    const user = userEvent.setup()
    render(
      <div>
        <ActionMenu items={menuItems()} label={LABEL} />
        <button type="button">Снаружи</button>
      </div>,
    )

    await user.click(screen.getByRole('button', { name: `Ещё: ${LABEL}` }))
    expect(screen.getByRole('menu')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Снаружи' }))
    expect(screen.queryByRole('menu')).not.toBeInTheDocument()
  })

  it('опасный пункт — последний, после разделителя, красным текстом', async () => {
    const user = userEvent.setup()
    render(<ActionMenu items={menuItems()} label={LABEL} />)

    await user.click(screen.getByRole('button', { name: `Ещё: ${LABEL}` }))
    const items = screen.getAllByRole('menuitem')
    expect(items.map((item) => item.textContent)).toEqual([
      'Дублировать…',
      'Файл профиля',
      'Переименовать',
      'Удалить…',
    ])

    const destructive = screen.getByRole('menuitem', { name: 'Удалить…' })
    expect(destructive).toBe(items[items.length - 1])
    expect(destructive).toHaveClass('text-danger')
    expect(items[0]).not.toHaveClass('text-danger')

    const separator = screen.getByRole('separator')
    expect(separator.nextElementSibling).toBe(destructive)
  })

  it('выключенный пункт не вызывается', async () => {
    const user = userEvent.setup()
    const items = menuItems()
    render(<ActionMenu items={items} label={LABEL} />)

    await user.click(screen.getByRole('button', { name: `Ещё: ${LABEL}` }))
    const disabled = screen.getByRole('menuitem', { name: 'Переименовать' })
    expect(disabled).toBeDisabled()
    await user.click(disabled)

    expect(items[2]?.onSelect).not.toHaveBeenCalled()
    expect(screen.getByRole('menu')).toBeInTheDocument()
  })

  it('пояснение пункта — подсказка и доступное описание, в том числе у выключенного', async () => {
    const user = userEvent.setup()
    const items: ActionMenuItem[] = [
      { id: 'first', label: 'Первый', onSelect: vi.fn() },
      {
        id: 'second',
        label: 'Второй',
        onSelect: vi.fn(),
        disabled: true,
        description: 'Уже загружено на машину',
      },
    ]
    render(<ActionMenu items={items} label={LABEL} />)

    await user.click(screen.getByRole('button', { name: `Ещё: ${LABEL}` }))
    const disabled = screen.getByRole('menuitem', { name: 'Второй' })
    expect(disabled).toHaveAttribute('title', 'Уже загружено на машину')
    expect(disabled).toHaveAttribute(
      'aria-description',
      'Уже загружено на машину',
    )
  })

  it('стрелки двигают фокус по доступным пунктам, Home и End — к краям', async () => {
    const user = userEvent.setup()
    const items: ActionMenuItem[] = [
      { id: 'first', label: 'Первый', onSelect: vi.fn() },
      { id: 'second', label: 'Второй', onSelect: vi.fn() },
      {
        id: 'disabled',
        label: 'Выключенный',
        onSelect: vi.fn(),
        disabled: true,
      },
      { id: 'last', label: 'Последний', onSelect: vi.fn() },
    ]
    render(<ActionMenu items={items} label={LABEL} />)

    await user.click(screen.getByRole('button', { name: `Ещё: ${LABEL}` }))
    const first = screen.getByRole('menuitem', { name: 'Первый' })
    const second = screen.getByRole('menuitem', { name: 'Второй' })
    const disabled = screen.getByRole('menuitem', { name: 'Выключенный' })
    const last = screen.getByRole('menuitem', { name: 'Последний' })

    expect(first).toHaveFocus()
    await user.keyboard('{ArrowDown}')
    expect(second).toHaveFocus()
    await user.keyboard('{ArrowDown}')
    expect(last).toHaveFocus()
    await user.keyboard('{ArrowDown}')
    expect(first).toHaveFocus()
    await user.keyboard('{ArrowUp}')
    expect(last).toHaveFocus()
    await user.keyboard('{End}')
    expect(last).toHaveFocus()
    await user.keyboard('{Home}')
    expect(first).toHaveFocus()
    // Выключенный пункт стрелки пропускают
    expect(disabled).not.toHaveFocus()
  })

  it('Tab закрывает список', async () => {
    const user = userEvent.setup()
    render(<ActionMenu items={menuItems()} label={LABEL} />)
    const trigger = screen.getByRole('button', { name: `Ещё: ${LABEL}` })

    await user.click(trigger)
    expect(screen.getByRole('menu')).toBeInTheDocument()
    await user.tab()

    expect(screen.queryByRole('menu')).not.toBeInTheDocument()
  })

  // T-3.14.30, NFR-A11Y-04: кнопка называется по объекту — в обоих видах,
  // значком строки таблицы и с подписью.
  it('доступное имя кнопки называет объект в компактном и обычном видах', async () => {
    const user = userEvent.setup()
    const { unmount } = render(
      <ActionMenu items={menuItems()} label={LABEL} compact />,
    )
    const compactTrigger = screen.getByRole('button', {
      name: `Ещё: ${LABEL}`,
    })
    expect(compactTrigger).toHaveAttribute('aria-label', `Ещё: ${LABEL}`)
    expect(compactTrigger).toHaveTextContent('Ещё')
    unmount()

    render(<ActionMenu items={menuItems()} label={LABEL} />)
    const trigger = screen.getByRole('button', { name: `Ещё: ${LABEL}` })
    expect(trigger).toHaveAttribute('aria-label', `Ещё: ${LABEL}`)
    expect(trigger).toHaveTextContent('Ещё')
    await user.click(trigger)
    expect(screen.getByRole('menu', { name: LABEL })).toBeInTheDocument()
  })
})
