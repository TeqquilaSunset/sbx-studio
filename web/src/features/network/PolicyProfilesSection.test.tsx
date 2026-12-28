// Тесты раздела профилей управления (T-3.2.5, FR-NET-11): список с пометкой
// источника (origin/layer), выбранный и неизменяемый профиль, входящие
// политики; пустое состояние «Удалённое управление не настроено»; ошибка
// чтения — состояние с повтором.

import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import {
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRouter,
} from '@tanstack/react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import '@/app/i18n'
import '@/app/i18n-namespaces'
import { i18n } from '@/app/i18n'
import { ApiError, api } from '@/shared/api'
import type { PolicyProfilesView } from '@/shared/api/domains/network-inspect'

import { PolicyProfilesSection } from './PolicyProfilesSection'

function profilesView(
  overrides: Partial<PolicyProfilesView> = {},
): PolicyProfilesView {
  return {
    profiles: [
      {
        name: 'team-default',
        selected: true,
        editable: false,
        policies: [
          {
            name: 'registry.company.internal:5000/sbx/blocked',
            origin: 'registry',
            layer: 'org',
            decision: 'deny',
            resourceType: 'net:domain',
          },
        ],
      },
    ],
    rulesUnavailable: false,
    ...overrides,
  }
}

function renderSection() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  const rootRoute = createRootRoute({
    component: () => (
      <QueryClientProvider client={client}>
        <PolicyProfilesSection />
      </QueryClientProvider>
    ),
  })
  const router = createRouter({
    routeTree: rootRoute,
    history: createMemoryHistory({ initialEntries: ['/'] }),
  })
  return render(<RouterProvider router={router} />)
}

beforeEach(() => {
  vi.restoreAllMocks()
})

afterEach(async () => {
  await i18n.changeLanguage('ru')
})

describe('PolicyProfilesSection', () => {
  it('показывает профили с пометкой источника и входящими политиками', async () => {
    vi.spyOn(api, 'readPolicyProfiles').mockResolvedValue(profilesView())
    renderSection()

    expect(await screen.findByText('team-default')).toBeInTheDocument()
    expect(screen.getByText('выбран')).toBeInTheDocument()
    expect(screen.getByText('только чтение')).toBeInTheDocument()
    expect(
      screen.getByText('registry.company.internal:5000/sbx/blocked'),
    ).toBeInTheDocument()
    expect(screen.getByText('запрещено')).toBeInTheDocument()
    expect(screen.getByText('(registry · org)')).toBeInTheDocument()
    expect(
      screen.getByText(
        'Профили удалённого управления политикой: откуда пришёл профиль и какие политики в него входят.',
      ),
    ).toBeInTheDocument()
  })

  it('без удалённого управления — пустое состояние', async () => {
    vi.spyOn(api, 'readPolicyProfiles').mockResolvedValue(
      profilesView({ profiles: [] }),
    )
    renderSection()

    expect(
      await screen.findByText('Удалённое управление не настроено'),
    ).toBeInTheDocument()
    expect(
      screen.getByText(
        'Когда sbx подключится к профилям управления, они появятся здесь — с пометкой источника.',
      ),
    ).toBeInTheDocument()
    // Описание раздела не дублирует пустое состояние
    expect(
      screen.queryByText(
        'Профили удалённого управления политикой: откуда пришёл профиль и какие политики в него входят.',
      ),
    ).not.toBeInTheDocument()
  })

  it('ошибка чтения — состояние с повтором', async () => {
    const failing = vi.spyOn(api, 'readPolicyProfiles').mockRejectedValue(
      new ApiError(503, {
        code: 'network.profiles_unavailable',
        params: { exitCode: 1 },
        technical: 'cli failed',
        details: [],
        hints: [],
        output: '',
      }),
    )
    renderSection()

    expect(await screen.findByRole('alert')).toBeInTheDocument()
    const retry = screen.getByRole('button', { name: 'Повторить' })
    expect(retry).toBeInTheDocument()

    failing.mockResolvedValue(profilesView())
    await userEvent.click(retry)
    expect(await screen.findByText('team-default')).toBeInTheDocument()
  })
})
