// Тесты формы параметров инструмента по `paramsSchema` (FR-IMG-04, FR-GEN-08):
// типы строка, логическое, число, перечисление; неизвестный тип — поле
// текстом с пояснением; подписи и подсказки — из свойств схемы.

import { useState } from 'react'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it } from 'vitest'

import '@/app/i18n'

import type { ToolEntry } from '@/shared/api/contracts'
import { ToolParamsForm } from './ToolParams'

const tool: ToolEntry = {
  id: 'custom',
  title: 'Свой инструмент',
  summary: 'Проверка типов параметров',
  versionKind: 'fixed',
  versionParam: null,
  defaultParams: {},
  releases: [],
  paramsSchema: {
    type: 'object',
    properties: {
      name: {
        type: 'string',
        title: 'Имя',
        description: 'Название пакета',
      },
      verbose: {
        type: 'boolean',
        title: 'Подробный журнал',
        description: 'Печатать журнал установки',
      },
      retries: {
        type: 'number',
        title: 'Повторы',
        description: 'Число попыток загрузки',
      },
      profile: {
        type: 'string',
        title: 'Профиль',
        description: 'Набор настроек по умолчанию',
        enum: ['dev', 'prod'],
      },
      blob: {
        type: 'array',
        title: 'Набор',
        description: 'Список значений',
      },
    },
  },
}

function Harness() {
  const [params, setParams] = useState<Record<string, unknown>>({})
  return (
    <div>
      <ToolParamsForm tool={tool} params={params} onChange={setParams} />
      <pre data-testid="params">{JSON.stringify(params)}</pre>
    </div>
  )
}

const paramsOf = () =>
  JSON.parse(screen.getByTestId('params').textContent ?? '{}')

describe('ToolParamsForm — форма по paramsSchema', () => {
  it('показывает поля всех типов с подсказками из description', async () => {
    const user = userEvent.setup()
    render(<Harness />)

    expect(screen.getByLabelText('Имя')).toBeInTheDocument()
    expect(screen.getByText(/Название пакета/)).toBeInTheDocument()
    // Булев параметр — флажок с зоной нажатия 24×24 (T-3.13.116)
    const verbose = screen.getByLabelText('Подробный журнал')
    expect(verbose).toBeInTheDocument()
    expect(verbose.parentElement).toHaveClass('size-6')
    expect(verbose.parentElement?.tagName).toBe('LABEL')
    expect(screen.getByText(/Печатать журнал установки/)).toBeInTheDocument()
    expect(screen.getByLabelText('Повторы')).toHaveAttribute('type', 'number')
    expect(screen.getByText(/Число попыток загрузки/)).toBeInTheDocument()
    expect(screen.getByLabelText('Профиль').tagName).toBe('SELECT')
    expect(screen.getByText(/Набор настроек по умолчанию/)).toBeInTheDocument()

    await user.type(screen.getByLabelText('Имя'), 'pkg')
    await user.click(screen.getByLabelText('Подробный журнал'))
    await user.type(screen.getByLabelText('Повторы'), '3')
    await user.selectOptions(screen.getByLabelText('Профиль'), 'prod')

    expect(paramsOf()).toEqual({
      name: 'pkg',
      verbose: true,
      retries: 3,
      profile: 'prod',
    })
  })

  it('неизвестный тип — поле текстом с пояснением', async () => {
    const user = userEvent.setup()
    render(<Harness />)
    const unknown = screen.getByLabelText('Набор')
    expect(unknown.tagName).toBe('INPUT')
    expect(unknown.getAttribute('type') ?? 'text').toBe('text')
    expect(
      screen.getByText(/Тип поля «array» не поддержан формой/),
    ).toBeInTheDocument()

    await user.type(unknown, 'a,b')
    expect(paramsOf()).toEqual({ blob: 'a,b' })
  })

  it('очистка поля удаляет ключ параметров', async () => {
    const user = userEvent.setup()
    render(<Harness />)
    const name = screen.getByLabelText('Имя')
    await user.type(name, 'x')
    expect(paramsOf()).toEqual({ name: 'x' })
    await user.clear(name)
    expect(paramsOf()).toEqual({})
  })
})
