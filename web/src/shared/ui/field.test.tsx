import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'

import '@/app/i18n'

import ruUi from '@/locales/ru/ui.json'
import { Field } from '@/shared/ui/field'
import { Input } from '@/shared/ui/input'
import { Select } from '@/shared/ui/select'

describe('Field + Input', () => {
  it('подпись связана с полем, фокус по клику на подпись', async () => {
    const user = userEvent.setup()
    render(
      <Field label={ruUi.field.label} hint={ruUi.field.hint}>
        <Input />
      </Field>,
    )
    const input = screen.getByLabelText(ruUi.field.label)
    expect(input).toHaveAccessibleDescription(ruUi.field.hint)
    await user.click(screen.getByText(ruUi.field.label))
    expect(input).toHaveFocus()
  })

  it('без пометок — ни знака «*», ни слова «Необязательно»', () => {
    render(
      <Field label={ruUi.field.label} hint={ruUi.field.hint}>
        <Input />
      </Field>,
    )
    const input = screen.getByLabelText(ruUi.field.label)
    expect(input).toHaveAccessibleDescription(ruUi.field.hint)
    expect(screen.queryByText('*')).not.toBeInTheDocument()
    expect(
      screen.queryByText(ruUi.field.optional, { exact: false }),
    ).not.toBeInTheDocument()
  })

  it('обязательное поле — звёздочка цветом ошибки и слово для диктора', () => {
    render(
      <Field label={ruUi.field.label} required>
        <Input />
      </Field>,
    )
    const input = screen.getByLabelText(/Адрес песочницы/)
    const star = screen.getByText('*')
    expect(star).toHaveAttribute('aria-hidden', 'true')
    expect(star).toHaveClass('text-danger')
    expect(star.closest('label')).toHaveTextContent(ruUi.field.label)
    const spoken = screen.getByText(ruUi.field.required)
    expect(spoken).toHaveClass('sr-only')
    expect(input).toBeInTheDocument()
  })

  it('необязательное поле без подсказки — «Необязательно.» под полем', () => {
    render(
      <Field label={ruUi.field.label} optional>
        <Input />
      </Field>,
    )
    const input = screen.getByLabelText(ruUi.field.label)
    expect(input).toHaveAccessibleDescription(ruUi.field.optional)
    expect(screen.getByText(ruUi.field.optional)).toBeInTheDocument()
  })

  it('необязательное поле с подсказкой — «Необязательно.» перед текстом подсказки', () => {
    render(
      <Field label={ruUi.field.label} optional hint={ruUi.field.hint}>
        <Input />
      </Field>,
    )
    const input = screen.getByLabelText(ruUi.field.label)
    expect(input).toHaveAccessibleDescription(
      `${ruUi.field.optional} ${ruUi.field.hint}`,
    )
    expect(
      screen.getByText(`${ruUi.field.optional} ${ruUi.field.hint}`),
    ).toBeInTheDocument()
  })

  it('обязательное и необязательное вместе — приоритет у обязательного', () => {
    render(
      <Field label={ruUi.field.label} required optional>
        <Input />
      </Field>,
    )
    expect(screen.getByText('*')).toHaveAttribute('aria-hidden', 'true')
    expect(
      screen.queryByText(ruUi.field.optional, { exact: false }),
    ).not.toBeInTheDocument()
    expect(screen.getByLabelText(/Адрес песочницы/)).not.toHaveAttribute(
      'aria-describedby',
    )
  })

  it('подсказка, предупреждение и ошибка озвучиваются описанием', () => {
    render(
      <Field
        label={ruUi.field.label}
        hint={ruUi.field.hint}
        warning={ruUi.field.warning}
        error={ruUi.field.error}
      >
        <Input />
      </Field>,
    )
    const input = screen.getByLabelText(ruUi.field.label)
    expect(input).toHaveAccessibleDescription(
      `${ruUi.field.hint} ${ruUi.field.warning} ${ruUi.field.error}`,
    )
    expect(screen.getByText(ruUi.field.hint)).toBeInTheDocument()
    expect(screen.getByText(ruUi.field.warning)).toBeInTheDocument()
    expect(screen.getByRole('alert')).toHaveTextContent(ruUi.field.error)
  })

  it('ошибка: aria-invalid и граница цвета ошибки', () => {
    render(
      <Field label={ruUi.field.label} error={ruUi.field.error}>
        <Input aria-invalid />
      </Field>,
    )
    const input = screen.getByLabelText(ruUi.field.label)
    expect(input).toHaveAttribute('aria-invalid', 'true')
    expect(input).toHaveClass('aria-invalid:border-danger')
  })

  it('только чтение и недоступен', () => {
    render(
      <div>
        <Field label={ruUi.field.label}>
          <Input readOnly value={ruUi.copyable.address} />
        </Field>
        <Field label={ruUi.field.monoLabel}>
          <Input disabled />
        </Field>
      </div>,
    )
    expect(screen.getByDisplayValue(ruUi.copyable.address)).toHaveAttribute(
      'readOnly',
    )
    expect(screen.getAllByLabelText(ruUi.field.label)[0]).toHaveClass(
      'read-only:bg-surface-2',
    )
    expect(screen.getAllByLabelText(ruUi.field.monoLabel)[0]).toBeDisabled()
  })

  it('моноширинный вариант — для значений, которые сверяют', () => {
    render(
      <Field label={ruUi.field.monoLabel} hint={ruUi.field.monoHint}>
        <Input mono />
      </Field>,
    )
    expect(screen.getByLabelText(ruUi.field.monoLabel)).toHaveClass('font-mono')
  })

  it('ввод текста работает и по клавиатуре', async () => {
    const user = userEvent.setup()
    const onChange = vi.fn()
    render(
      <Field label={ruUi.field.label}>
        <Input onChange={onChange} />
      </Field>,
    )
    await user.type(screen.getByLabelText(ruUi.field.label), 'a')
    expect(onChange).toHaveBeenCalledOnce()
  })
})

describe('Select', () => {
  it('роль combobox и подпись', () => {
    render(
      <Field label={ruUi.select.label}>
        <Select defaultValue="">
          <option value="">{ruUi.select.placeholder}</option>
          <option value="bash">{ruUi.select.bash}</option>
          <option value="pwsh">{ruUi.select.pwsh}</option>
        </Select>
      </Field>,
    )
    const select = screen.getByRole('combobox', { name: ruUi.select.label })
    expect(select).toBeInTheDocument()
    expect(
      screen.getByRole('option', { name: ruUi.select.bash }),
    ).toBeInTheDocument()
  })

  it('досягаемо с клавиатуры и меняет значение (в браузере стрелки — нативные)', async () => {
    const user = userEvent.setup()
    const onChange = vi.fn()
    render(
      <Field label={ruUi.select.label}>
        <Select defaultValue="" onChange={onChange}>
          <option value="">{ruUi.select.placeholder}</option>
          <option value="bash">{ruUi.select.bash}</option>
          <option value="pwsh">{ruUi.select.pwsh}</option>
        </Select>
      </Field>,
    )
    const select = screen.getByRole('combobox', { name: ruUi.select.label })
    select.focus()
    await user.keyboard('{Enter}') // фокус не теряется, клавиатура открыта
    expect(select).toHaveFocus()
    await user.selectOptions(select, 'pwsh')
    expect(onChange).toHaveBeenCalledOnce()
    expect(
      screen.getByRole('combobox', { name: ruUi.select.label }),
    ).toHaveValue('pwsh')
  })
})
