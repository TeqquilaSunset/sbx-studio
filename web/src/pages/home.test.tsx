import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'

import '@/app/i18n'
import ru from '@/locales/ru.json'
import { HomePage } from '@/pages/home'

describe('HomePage', () => {
  it('показывает заголовок и действие из словаря локализации', () => {
    render(<HomePage />)
    expect(
      screen.getByRole('heading', { name: ru.home.title }),
    ).toBeInTheDocument()
    expect(
      screen.getByRole('button', { name: ru.home.action }),
    ).toBeInTheDocument()
    expect(
      screen.getByPlaceholderText(ru.home.searchPlaceholder),
    ).toBeInTheDocument()
  })
})
