import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { vi, describe, expect, it } from 'vitest'

import '@/app/i18n'

import ruCommon from '@/locales/ru/common.json'
import ruUi from '@/locales/ru/ui.json'
import { EmptyState, EmptyStateAction } from '@/shared/ui/empty-state'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  TableStateRow,
} from '@/shared/ui/table'

describe('Table', () => {
  function sample(onRowClick?: () => void) {
    return (
      <Table aria-label={ruUi.table.state}>
        <TableHeader>
          <TableRow>
            <TableHead>{ruUi.table.name}</TableHead>
            <TableHead>{ruUi.table.ports}</TableHead>
            <TableHead>{ruUi.table.state}</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          <TableRow selected onClick={onRowClick}>
            <TableCell className="font-mono">dotnet10</TableCell>
            <TableCell className="font-mono">127.0.0.1:4096</TableCell>
            <TableCell>{ruCommon.states.running}</TableCell>
          </TableRow>
          <TableRow>
            <TableCell className="font-mono">sbx-kit-builder</TableCell>
            <TableCell>—</TableCell>
            <TableCell>{ruCommon.states.stopped}</TableCell>
          </TableRow>
        </TableBody>
      </Table>
    )
  }

  it('заголовки колонок и строки доступны', () => {
    render(sample())
    expect(
      screen.getByRole('columnheader', { name: ruUi.table.name }),
    ).toBeInTheDocument()
    expect(screen.getByRole('cell', { name: 'dotnet10' })).toBeInTheDocument()
    expect(screen.getByRole('row', { name: /dotnet10/ })).toBeInTheDocument()
  })

  it('выбранная строка — aria-selected и фон поверхности', () => {
    render(sample())
    const row = screen.getByRole('row', { name: /dotnet10/ })
    expect(row).toHaveAttribute('aria-selected', 'true')
    expect(row).toHaveClass('bg-surface-2')
  })

  it('строка таблицы целиком — цель нажатия', async () => {
    const user = userEvent.setup()
    const onRowClick = vi.fn()
    render(sample(onRowClick))
    await user.click(screen.getByRole('cell', { name: 'dotnet10' }))
    expect(onRowClick).toHaveBeenCalledOnce()
  })

  it('плотный вариант помечается атрибутом data-dense', () => {
    render(
      <Table dense aria-label={ruUi.table.state}>
        <TableBody>
          <TableRow>
            <TableCell>dotnet10</TableCell>
          </TableRow>
        </TableBody>
      </Table>,
    )
    expect(screen.getByRole('table')).toHaveAttribute('data-dense')
    expect(screen.getByRole('cell', { name: 'dotnet10' })).toBeInTheDocument()
  })

  it('состояние загрузки — слово и кольцо', () => {
    render(
      <Table aria-label={ruUi.table.state}>
        <TableHeader>
          <TableRow>
            <TableHead>{ruUi.table.name}</TableHead>
          </TableRow>
        </TableHeader>
        <TableStateRow state="loading" colSpan={1} />
      </Table>,
    )
    expect(screen.getByText(ruUi.table.loading)).toBeInTheDocument()
    expect(screen.getByText(ruUi.table.loading).closest('tr')).toHaveAttribute(
      'aria-busy',
      'true',
    )
  })

  it('пусто и ошибка — слова, ошибка цветом', () => {
    render(
      <div>
        <Table aria-label={ruUi.table.state}>
          <TableStateRow state="empty" colSpan={1} />
        </Table>
        <Table aria-label={ruUi.table.state}>
          <TableStateRow state="error" colSpan={1} />
        </Table>
      </div>,
    )
    expect(screen.getByText(ruUi.table.empty)).toBeInTheDocument()
    expect(screen.getByText(ruUi.table.error)).toHaveClass('text-danger')
  })
})

describe('EmptyState', () => {
  it('заголовок, описание и действие', async () => {
    const user = userEvent.setup()
    const onClick = vi.fn()
    render(
      <EmptyState
        title={ruUi.empty.title}
        description={ruUi.empty.description}
        action={
          <EmptyStateAction onClick={onClick}>
            {ruUi.empty.action}
          </EmptyStateAction>
        }
      />,
    )
    expect(screen.getByText(ruUi.empty.title)).toBeInTheDocument()
    expect(screen.getByText(ruUi.empty.description)).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: ruUi.empty.action }))
    expect(onClick).toHaveBeenCalledOnce()
  })

  it('без действия', () => {
    render(<EmptyState title={ruUi.empty.titleOnly} />)
    expect(screen.getByText(ruUi.empty.titleOnly)).toBeInTheDocument()
    expect(screen.queryByRole('button')).toBeNull()
  })
})
