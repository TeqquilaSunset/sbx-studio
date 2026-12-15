// Тесты входа по билету (10.4.1): обмен из фрагмента адреса перечитывает
// сеанс, даже если стартовая проверка была в полёте (гонка с обменом).

import { render, screen, waitFor } from '@testing-library/react'
import {
  QueryClient,
  QueryClientProvider,
  useQuery,
} from '@tanstack/react-query'
import { RouterProvider, createMemoryHistory } from '@tanstack/react-router'
import { describe, expect, it, vi } from 'vitest'

import '@/app/i18n'
import { api } from '@/shared/api'
import { createAppRouter } from '@/app/router'

describe('вход по билету', () => {
  it('после обмена билета каркас показывает содержимое, а не «Нет входа»', async () => {
    const checkSession = vi
      .spyOn(api, 'checkSession')
      // Первая проверка уходит ещё до обмена (без cookie), вторая — после
      .mockResolvedValueOnce(false)
      .mockResolvedValue(true)
    const exchange = vi.spyOn(api, 'exchangeTicket').mockResolvedValue()

    window.location.hash = '#t=abc'
    const history = createMemoryHistory({ initialEntries: ['/'] })
    const router = createAppRouter(history)
    render(<RouterProvider router={router} />)

    // «Нет входа» исчезает: обмен перечитал сессию
    await waitFor(
      () => {
        expect(screen.queryByText('Нет входа')).not.toBeInTheDocument()
      },
      { timeout: 5000 },
    )
    expect(exchange).toHaveBeenCalledWith('abc')
    // Проверка сеанса была минимум дважды: стартовая и после обмена
    expect(checkSession.mock.calls.length).toBeGreaterThanOrEqual(2)
  })

  it('инвалидация перечитывает активный запрос (защита от регрессии TanStack)', async () => {
    const client = new QueryClient()
    const queryFn = vi.fn().mockResolvedValueOnce('a').mockResolvedValue('b')
    function Comp() {
      const query = useQuery({ queryKey: ['t'], queryFn })
      return <p>{String(query.data)}</p>
    }
    render(
      <QueryClientProvider client={client}>
        <Comp />
      </QueryClientProvider>,
    )
    await screen.findByText('a')
    await client.invalidateQueries({ queryKey: ['t'] })
    await screen.findByText('b')
    expect(queryFn).toHaveBeenCalledTimes(2)
  })
})
