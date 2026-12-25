import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { vi, describe, expect, it } from 'vitest'

import '@/app/i18n'

import ruUi from '@/locales/ru/ui.json'
import { Button } from '@/shared/ui/button'
import {
  FormActionBar,
  type FormActionBarProps,
} from '@/shared/ui/form-action-bar'

function renderBar(props: Partial<FormActionBarProps> = {}) {
  const onBack = vi.fn()
  const onSubmit = vi.fn()
  const result = render(
    <FormActionBar
      onBack={onBack}
      backAria="Назад к образам"
      submitLabel="Сохранить"
      onSubmit={onSubmit}
      {...props}
    />,
  )
  return { onBack, onSubmit, ...result }
}

describe('FormActionBar', () => {
  it('показывает «Назад» и основное действие; клики вызывают обработчики', async () => {
    const user = userEvent.setup()
    const { onBack, onSubmit } = renderBar()

    expect(
      screen.getByRole('region', { name: ruUi.formBar.region }),
    ).toBeInTheDocument()
    const back = screen.getByRole('button', { name: 'Назад к образам' })
    expect(back).toHaveTextContent(ruUi.formBar.back)
    const submit = screen.getByRole('button', { name: 'Сохранить' })

    await user.click(submit)
    expect(onSubmit).toHaveBeenCalledOnce()
    expect(onBack).not.toHaveBeenCalled()

    await user.click(back)
    expect(onBack).toHaveBeenCalledOnce()
  })

  it('без onBack кнопки «Назад» нет', () => {
    renderBar({ onBack: undefined })
    expect(
      screen.queryByRole('button', { name: /Назад/ }),
    ).not.toBeInTheDocument()
    expect(
      screen.getByRole('button', { name: 'Сохранить' }),
    ).toBeInTheDocument()
  })

  it('disabled: основное действие выключено и не срабатывает', async () => {
    const user = userEvent.setup()
    const { onSubmit } = renderBar({ disabled: true })

    const submit = screen.getByRole('button', { name: 'Сохранить' })
    expect(submit).toBeDisabled()
    await user.click(submit)
    expect(onSubmit).not.toHaveBeenCalled()
  })

  it('loading: основное действие выключено и помечено как выполняющееся', async () => {
    const user = userEvent.setup()
    const { onSubmit } = renderBar({ loading: true })

    const submit = screen.getByRole('button', { name: /Сохранить/ })
    expect(submit).toBeDisabled()
    expect(submit).toHaveAttribute('aria-busy', 'true')
    await user.click(submit)
    expect(onSubmit).not.toHaveBeenCalled()
  })

  it('errorCount={2}: основное действие выключено, «Ошибки: 2» ведёт к ошибке', async () => {
    const user = userEvent.setup()
    const onErrorClick = vi.fn()
    const { onSubmit } = renderBar({ errorCount: 2, onErrorClick })

    expect(screen.getByRole('button', { name: 'Сохранить' })).toBeDisabled()
    await user.click(screen.getByRole('button', { name: 'Ошибки: 2' }))
    expect(onErrorClick).toHaveBeenCalledOnce()
    expect(onSubmit).not.toHaveBeenCalled()
  })

  it('errorCount={1}: одна ошибка — «Ошибка: 1»', () => {
    renderBar({ errorCount: 1, onErrorClick: vi.fn() })
    expect(
      screen.getByRole('button', { name: 'Ошибка: 1' }),
    ).toBeInTheDocument()
  })

  it('errorCount={5}: много ошибок — «Ошибок: 5»', () => {
    renderBar({ errorCount: 5, onErrorClick: vi.fn() })
    expect(
      screen.getByRole('button', { name: 'Ошибок: 5' }),
    ).toBeInTheDocument()
  })

  it('без onErrorClick переход к ошибкам не показывается, основное действие выключено', () => {
    renderBar({ errorCount: 1 })
    expect(screen.getByRole('button', { name: 'Сохранить' })).toBeDisabled()
    expect(
      screen.queryByRole('button', { name: /Ошиб/ }),
    ).not.toBeInTheDocument()
  })

  it('saved: показывает «Сохранено» как состояние', () => {
    renderBar({ saved: true })
    expect(screen.getByRole('status')).toHaveTextContent(ruUi.formBar.saved)
  })

  it('saved вместе с ошибками: показывается ошибка, а не «Сохранено»', () => {
    renderBar({ saved: true, errorCount: 2, onErrorClick: vi.fn() })
    expect(screen.queryByText(ruUi.formBar.saved)).not.toBeInTheDocument()
    expect(
      screen.getByRole('button', { name: 'Ошибки: 2' }),
    ).toBeInTheDocument()
  })

  it('дополнительные действия стоят перед основным', () => {
    renderBar({
      children: <Button variant="secondary">Собрать</Button>,
    })
    const child = screen.getByRole('button', { name: 'Собрать' })
    const submit = screen.getByRole('button', { name: 'Сохранить' })
    expect(
      child.compareDocumentPosition(submit) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy()
  })
})
