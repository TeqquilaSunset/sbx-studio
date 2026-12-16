// Тесты экрана «Сеть» (SC-12/SC-13, T-2.6.7): состав разделов и показ
// режима глобальной политики из GET /api/v1/network/policy.

import { render, screen } from '@testing-library/react'
import { RouterProvider, createMemoryHistory } from '@tanstack/react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import '@/app/i18n-namespaces'
import { i18n } from '@/app/i18n'
import { createAppRouter } from '@/app/router'
import { api } from '@/shared/api'
import { resetMockSettings } from '@/shared/api/mock/mock-api'

function renderNetwork() {
  const history = createMemoryHistory({ initialEntries: ['/network'] })
  const router = createAppRouter(history)
  render(<RouterProvider router={router} />)
  return router
}

function mockEmptyPage() {
  vi.spyOn(api, 'listNetworkGroups').mockResolvedValue([])
  vi.spyOn(api, 'listImages').mockResolvedValue([])
  vi.spyOn(api, 'listSandboxes').mockResolvedValue([])
  vi.spyOn(api, 'getNetworkLog').mockResolvedValue({
    allowed: [],
    blocked: [],
    hiddenCount: 0,
  })
}

beforeEach(() => {
  resetMockSettings()
})

afterEach(async () => {
  vi.restoreAllMocks()
  await i18n.changeLanguage('ru')
})

describe('NetworkPage — глобальная политика (T-2.6.7)', () => {
  it('показывает разделы и режим запрета по умолчанию', async () => {
    mockEmptyPage()
    vi.spyOn(api, 'getGlobalPolicy').mockResolvedValue({
      mode: 'deny-all',
      source: 'diagnose',
    })
    renderNetwork()

    expect(
      await screen.findByRole('heading', { name: 'Сеть', level: 1 }),
    ).toBeInTheDocument()
    expect(
      screen.getByRole('heading', { name: 'Сетевые группы' }),
    ).toBeInTheDocument()
    expect(
      screen.getByRole('heading', { name: 'Правила песочницы' }),
    ).toBeInTheDocument()
    expect(
      screen.getByRole('heading', { name: 'Журнал отсечённых' }),
    ).toBeInTheDocument()
    expect(await screen.findByText('запрет по умолчанию')).toBeInTheDocument()
    expect(screen.getByText('Глобальная политика:')).toBeInTheDocument()
  })

  it.each([
    ['allow-all', 'разрешено всё'],
    ['balanced', 'сбалансированная'],
    ['not_initialized', 'не инициализирована'],
    ['custom-mode', 'не определён'],
  ])('режим %s отображается как «%s»', async (mode, label) => {
    mockEmptyPage()
    vi.spyOn(api, 'getGlobalPolicy').mockResolvedValue({
      mode,
      source: 'diagnose',
    })
    renderNetwork()
    expect(await screen.findByText(label)).toBeInTheDocument()
  })

  it('при недоступном ответе объясняет, что режим не определён', async () => {
    mockEmptyPage()
    vi.spyOn(api, 'getGlobalPolicy').mockRejectedValue(new Error('no health'))
    renderNetwork()
    expect(
      await screen.findByText(
        'Режим глобальной политики не определён',
        {},
        // Запрос повторяется с паузой (retry: 1 в провайдерах приложения)
        { timeout: 4_000 },
      ),
    ).toBeInTheDocument()
  })
})
