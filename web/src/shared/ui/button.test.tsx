import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { vi, describe, expect, it } from 'vitest'

import '@/app/i18n'

import { Button } from '@/shared/ui/button'
import ruUi from '@/locales/ru/ui.json'

describe('Button', () => {
  it('роль и доступное имя из словаря', () => {
    render(<Button>{ruUi.gallery.sectionButtons}</Button>)
    expect(
      screen.getByRole('button', { name: ruUi.gallery.sectionButtons }),
    ).toBeInTheDocument()
  })

  it('выполняется: кольцо, слово для диктора, неактивна, aria-busy', () => {
    render(<Button loading>{ruUi.gallery.sectionButtons}</Button>)
    // Доступное имя включает и слово «Выполняется…» для диктора
    const button = screen.getByRole('button')
    expect(button).toBeDisabled()
    expect(button).toHaveAttribute('aria-busy', 'true')
    expect(button).toHaveTextContent(ruUi.button.loading)
  })

  it('недоступна: disabled со стилем выключенной кнопки', () => {
    render(<Button disabled>{ruUi.gallery.sectionButtons}</Button>)
    expect(screen.getByRole('button')).toBeDisabled()
    expect(screen.getByRole('button')).toHaveClass('bg-surface-2')
  })

  it('Enter и Space нажимают кнопку', async () => {
    const user = userEvent.setup()
    const onClick = vi.fn()
    render(<Button onClick={onClick}>{ruUi.gallery.sectionButtons}</Button>)
    const button = screen.getByRole('button')
    button.focus()
    await user.keyboard('{Enter}')
    await user.keyboard(' ')
    expect(onClick).toHaveBeenCalledTimes(2)
  })

  it('основная кнопка — цвет текста, надпись цвета поверхности', () => {
    render(<Button variant="primary">{ruUi.gallery.sectionButtons}</Button>)
    const button = screen.getByRole('button')
    expect(button).toHaveClass('bg-fg', 'text-surface')
  })

  it('опасная кнопка — своей рамкой цвета ошибки', () => {
    render(<Button variant="destructive">{ruUi.gallery.sectionButtons}</Button>)
    expect(screen.getByRole('button')).toHaveClass('border-danger')
  })

  it('размеры 28/32/36 px', () => {
    render(
      <div>
        <Button size="sm" variant="secondary">
          s
        </Button>
        <Button size="md" variant="secondary">
          m
        </Button>
        <Button size="lg" variant="secondary">
          l
        </Button>
      </div>,
    )
    expect(screen.getByRole('button', { name: 's' })).toHaveClass('h-7')
    expect(screen.getByRole('button', { name: 'm' })).toHaveClass('h-8')
    expect(screen.getByRole('button', { name: 'l' })).toHaveClass('h-9')
  })
})
