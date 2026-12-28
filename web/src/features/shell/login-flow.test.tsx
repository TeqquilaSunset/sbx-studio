// Тесты входа по билету (10.4.1): билет обменивается до первых запросов
// данных; каркас показывает содержимое, а не «Нет входа» (T-3.13.106).

import { render, screen, waitFor } from '@testing-library/react'
import {
  QueryClient,
  QueryClientProvider,
  useQuery,
} from '@tanstack/react-query'
import { RouterProvider, createMemoryHistory } from '@tanstack/react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'

import '@/app/i18n'
import { api } from '@/shared/api'
import { createAppRouter } from '@/app/router'

afterEach(() => {
  window.location.hash = ''
  vi.restoreAllMocks()
})

describe('вход по билету', () => {
  it('билет обменивается до первых запросов данных, каркас показывает содержимое', async () => {
    const order: string[] = []
    const originalSettings = api.getSettings.bind(api)
    const originalStatus = api.systemStatus.bind(api)
    const originalOperations = api.listOperations.bind(api)
    const originalOnboarding = api.getOnboarding.bind(api)
    vi.spyOn(api, 'exchangeTicket').mockImplementation(async () => {
      order.push('exchange')
    })
    vi.spyOn(api, 'checkSession').mockImplementation(async () => {
      order.push('checkSession')
      return true
    })
    vi.spyOn(api, 'getSettings').mockImplementation(async () => {
      order.push('settings')
      return originalSettings()
    })
    vi.spyOn(api, 'systemStatus').mockImplementation(async () => {
      order.push('status')
      return originalStatus()
    })
    vi.spyOn(api, 'listOperations').mockImplementation(async (limit) => {
      order.push('operations')
      return originalOperations(limit)
    })
    vi.spyOn(api, 'getOnboarding').mockImplementation(async () => {
      order.push('onboarding')
      return originalOnboarding()
    })

    window.location.hash = '#t=abc'
    const history = createMemoryHistory({ initialEntries: ['/'] })
    const router = createAppRouter(history)
    render(<RouterProvider router={router} />)

    await screen.findByRole('navigation', { name: 'sbx-studio' })
    expect(order[0]).toBe('exchange')
    await waitFor(() =>
      expect(screen.queryByText('Нет входа')).not.toBeInTheDocument(),
    )
    expect(order).toContain('checkSession')
    expect(order.length).toBeGreaterThan(1)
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
