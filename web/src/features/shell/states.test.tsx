// Тесты общих состояний (T-1.8.6): «Нет входа» с повторной проверкой,
// загрузка со скелетом и сообщением о медленной загрузке. «sbx не найден»
// переехал в EnvironmentNotice (T-2.1.15).

import { act, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'

import '@/app/i18n'
import { i18n } from '@/app/i18n'

import { LoadingState, NotAuthorizedState } from './states'

afterEach(async () => {
  await i18n.changeLanguage('ru')
  vi.useRealTimers()
})

describe('Общие состояния (T-1.8.6)', () => {
  it('«Нет входа»: пояснение, код и кнопка повторной проверки (6.7)', async () => {
    const user = userEvent.setup()
    let checks = 0
    render(
      <NotAuthorizedState code="auth.required" retry={() => (checks += 1)} />,
    )
    expect(
      screen.getByRole('heading', { name: 'Нет входа' }),
    ).toBeInTheDocument()
    expect(
      screen.getByText(/Откройте приложение заново по ссылке с билетом/),
    ).toBeInTheDocument()
    expect(screen.getByText('Код ошибки: auth.required')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Проверить снова' }))
    expect(checks).toBe(1)
  })

  it('загрузка: скелет, а после двух секунд — сообщение о медленной загрузке', () => {
    vi.useFakeTimers()
    render(<LoadingState label="Читаю дольше обычного…" />)
    // Сначала — слово загрузки
    expect(screen.getByText('Читаю данные…')).toBeInTheDocument()
    act(() => {
      vi.advanceTimersByTime(2_100)
    })
    expect(screen.getByText('Читаю дольше обычного…')).toBeInTheDocument()
  })
})
