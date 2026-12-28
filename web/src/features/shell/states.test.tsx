// Тесты общих состояний (T-1.8.6): «Нет входа» с повторной проверкой,
// загрузка со скелетом и сообщением о медленной загрузке. «sbx не найден»
// переехал в EnvironmentNotice (T-2.1.15).

import { act, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'

import '@/app/i18n'
import { i18n } from '@/app/i18n'

import { LoadingState, NotAuthorizedState, WarningList } from './states'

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

describe('WarningList (СИСТ-2)', () => {
  it('показывает заголовок и текст предупреждения по коду и параметрам', () => {
    render(
      <WarningList
        items={[
          {
            code: 'registry.launch_record_failed',
            params: {
              image: 'dotnet10',
              version: '1.0.0',
              store: 'corp-nexus',
            },
          },
        ]}
      />,
    )
    const status = screen.getByRole('status')
    expect(status).toHaveTextContent('Предупреждения')
    expect(status).toHaveTextContent(
      'Образ dotnet10:1.0.0 создан, запись о запуске в хранилище corp-nexus не сохранена',
    )
  })

  it('без предупреждений не рисует ничего', () => {
    render(<WarningList items={[]} />)
    expect(screen.queryByRole('status')).not.toBeInTheDocument()
  })
})
