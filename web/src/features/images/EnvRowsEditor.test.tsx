// Тесты редактора переменных образа (FR-ENV-01/02, T-3.11.8): таблица
// строк поля env в черновике редактора — вставка KEY=VALUE с равенством в
// значении, предупреждения, дубликат блокирует сохранение и подсвечивает
// строку, перестановка меняет порядок, буфер добавляет строки. Строки —
// состояние редактора образа (холст теста держит их так же): ошибки строк
// редактор образа решает проверкой validateEnvRows.

import { useState } from 'react'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'

import '@/app/i18n'
import '@/app/i18n-namespaces'

import { validateEnvRows, type EnvRow } from '@/features/environment/env-model'

import { EnvRowsEditor } from './EnvRowsEditor'

const INITIAL = { DOTNET_CLI_TELEMETRY_OPTOUT: '1' }

function Harness({
  onChange,
  onRowsChange,
}: {
  onChange?: (env: Record<string, string>) => void
  onRowsChange?: (rows: EnvRow[]) => void
}) {
  const [env, setEnv] = useState<Record<string, string>>(INITIAL)
  const [rows, setRows] = useState<EnvRow[] | null>(null)
  return (
    <EnvRowsEditor
      value={env}
      onChange={(next) => {
        setEnv(next)
        onChange?.(next)
      }}
      rows={rows}
      onRowsChange={(next) => {
        setRows(next)
        onRowsChange?.(next)
      }}
    />
  )
}

/** Есть ли ошибки в строках после последней правки — как решает редактор образа */
function rowsInvalid(onRowsChange: ReturnType<typeof vi.fn>): boolean {
  const last = onRowsChange.mock.calls.at(-1)?.[0] as EnvRow[] | undefined
  return last !== undefined && validateEnvRows(last).errors.length > 0
}

afterEach(() => {
  Object.defineProperty(navigator, 'clipboard', {
    value: undefined,
    configurable: true,
  })
})

describe('EnvRowsEditor (T-3.11.8)', () => {
  it('вставляет строки KEY=VALUE, показывает предупреждения и пишет поле env', async () => {
    const user = userEvent.setup()
    const onChange = vi.fn()
    const onRowsChange = vi.fn()
    render(<Harness onChange={onChange} onRowsChange={onRowsChange} />)

    expect(screen.getByLabelText('Имя переменной, строка 1')).toHaveValue(
      'DOTNET_CLI_TELEMETRY_OPTOUT',
    )

    await user.type(
      screen.getByLabelText('Вставка строк KEY=VALUE'),
      'E2E_FLAG=one=two{enter}EMPTY={enter}PATH=/out/bin:$PATH{enter}# comment{enter}NOEQ',
    )
    await user.click(screen.getByRole('button', { name: 'Добавить строки' }))

    expect(screen.getByLabelText('Имя переменной, строка 2')).toHaveValue(
      'E2E_FLAG',
    )
    expect(screen.getByLabelText('Значение переменной, строка 2')).toHaveValue(
      'one=two',
    )
    expect(screen.getByLabelText('Имя переменной, строка 3')).toHaveValue(
      'EMPTY',
    )
    expect(screen.getByLabelText('Имя переменной, строка 4')).toHaveValue(
      'PATH',
    )
    expect(screen.queryByDisplayValue('NOEQ')).not.toBeInTheDocument()
    expect(
      await screen.findByText(/У переменной «EMPTY» пустое значение/),
    ).toBeInTheDocument()
    expect(screen.getByText(/«PATH» собирается слоями/)).toBeInTheDocument()

    // Поле env черновика — последний записанный вариант; предупреждение — не ошибка
    expect(onChange).toHaveBeenLastCalledWith({
      DOTNET_CLI_TELEMETRY_OPTOUT: '1',
      E2E_FLAG: 'one=two',
      EMPTY: '',
      PATH: '/out/bin:$PATH',
    })
    expect(rowsInvalid(onRowsChange)).toBe(false)
  })

  it('дубликат имени без учёта регистра блокирует сохранение и подсвечивает строку', async () => {
    const user = userEvent.setup()
    const onRowsChange = vi.fn()
    render(<Harness onRowsChange={onRowsChange} />)

    await user.click(
      screen.getByRole('button', { name: 'Добавить переменную' }),
    )
    await user.type(
      screen.getByLabelText('Имя переменной, строка 2'),
      'dotnet_cli_telemetry_optout',
    )
    await user.type(screen.getByLabelText('Значение переменной, строка 2'), '2')

    expect(
      (
        await screen.findAllByText(
          /Переменная «dotnet_cli_telemetry_optout» повторяет «DOTNET_CLI_TELEMETRY_OPTOUT»/,
        )
      ).length,
    ).toBeGreaterThan(0)
    expect(rowsInvalid(onRowsChange)).toBe(true)
    expect(document.querySelector('[data-env-row="1"]')).toHaveAttribute(
      'data-row-error',
    )

    await user.click(
      screen.getByRole('button', {
        name: 'Удалить переменную dotnet_cli_telemetry_optout',
      }),
    )
    expect(rowsInvalid(onRowsChange)).toBe(false)
  })

  it('пустое имя новой строки — ошибка проверки: сохранение недоступно', async () => {
    const user = userEvent.setup()
    const onChange = vi.fn()
    const onRowsChange = vi.fn()
    render(<Harness onChange={onChange} onRowsChange={onRowsChange} />)

    await user.click(
      screen.getByRole('button', { name: 'Добавить переменную' }),
    )
    expect(rowsInvalid(onRowsChange)).toBe(true)
    // Новая строка уходит в поле env с пустым именем — как и прежде его
    // подсвечивает проверка имени у самого редактора
    expect(onChange).toHaveBeenLastCalledWith({
      DOTNET_CLI_TELEMETRY_OPTOUT: '1',
      '': '',
    })
  })

  it('перестановка строк меняет порядок, кнопка буфера добавляет строки', async () => {
    const user = userEvent.setup()
    Object.defineProperty(navigator, 'clipboard', {
      value: { readText: () => Promise.resolve('CLIP_VAR=a=b') },
      configurable: true,
    })
    const onChange = vi.fn()
    render(<Harness onChange={onChange} />)

    await user.click(
      screen.getByRole('button', { name: 'Добавить переменную' }),
    )
    await user.type(screen.getByLabelText('Имя переменной, строка 2'), 'A')
    await user.type(screen.getByLabelText('Значение переменной, строка 2'), '1')
    await user.click(
      screen.getByRole('button', { name: 'Поднять переменную A' }),
    )
    expect(screen.getByLabelText('Имя переменной, строка 1')).toHaveValue('A')
    expect(screen.getByLabelText('Имя переменной, строка 2')).toHaveValue(
      'DOTNET_CLI_TELEMETRY_OPTOUT',
    )
    // Порядок строк — порядок ключей в поле env
    expect(onChange).toHaveBeenLastCalledWith({
      A: '1',
      DOTNET_CLI_TELEMETRY_OPTOUT: '1',
    })

    await user.click(screen.getByRole('button', { name: 'Вставить из буфера' }))
    expect(
      await screen.findByLabelText('Имя переменной, строка 3'),
    ).toHaveValue('CLIP_VAR')
    expect(screen.getByLabelText('Значение переменной, строка 3')).toHaveValue(
      'a=b',
    )
  })
})
