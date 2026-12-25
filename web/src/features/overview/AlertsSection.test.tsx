// Тесты блока «Требует внимания» обзора (FR-DASH-04, T-3.6.13, SC-01):
// пустой ответ не показывает блок, строки идут с заголовком-счётом, data-kind,
// текстом словаря и ссылками на экраны исправления; непроверенные виды без
// повторов; ошибка показывает сообщение и «Повторить» вызывает повторный запрос.

import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import {
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
} from '@tanstack/react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'

import '@/app/i18n'
import '@/app/i18n-namespaces'
import { ApiError, api } from '@/shared/api'
import type { Alert, AlertsView } from '@/shared/api/domains/alerts'
import { resetMockSettings } from '@/shared/api/mock/mock-api'
import { AlertsSection } from './AlertsSection'

function alert(overrides: Partial<Alert> = {}): Alert {
  return {
    kind: 'profile_without_artifact',
    severity: 'warn',
    message: {
      code: 'alert.profile_without_artifact',
      params: { profile: 'p1', image: 'demo', version: '1.0.0' },
    },
    action: { code: 'alert.action.build_image', params: { image: 'demo' } },
    ...overrides,
  }
}

function view(overrides: Partial<AlertsView> = {}): AlertsView {
  return {
    items: [],
    unchecked: [],
    checkedAt: '2026-12-18T12:00:00.000Z',
    ...overrides,
  }
}

function renderSection() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  const rootRoute = createRootRoute({
    component: () => (
      <QueryClientProvider client={client}>
        <AlertsSection />
      </QueryClientProvider>
    ),
  })
  const routes = [
    createRoute({
      getParentRoute: () => rootRoute,
      path: '/images/$imageId/build',
      component: () => null,
    }),
    createRoute({
      getParentRoute: () => rootRoute,
      path: '/environment/keys',
      validateSearch: (search: Record<string, unknown>): { env?: string } =>
        typeof search.env === 'string' ? { env: search.env } : {},
      component: () => null,
    }),
    createRoute({
      getParentRoute: () => rootRoute,
      path: '/environment/certificates',
      component: () => null,
    }),
    createRoute({
      getParentRoute: () => rootRoute,
      path: '/sandboxes',
      component: () => null,
    }),
  ]
  const router = createRouter({
    routeTree: rootRoute.addChildren(routes),
    history: createMemoryHistory({ initialEntries: ['/'] }),
  })
  render(<RouterProvider router={router} />)
  return { client, router }
}

afterEach(() => {
  vi.restoreAllMocks()
  resetMockSettings()
})

describe('AlertsSection (FR-DASH-04, SC-01)', () => {
  it('без оповещений блок не показывается', async () => {
    const spy = vi.spyOn(api, 'alerts').mockResolvedValue(view())
    const { client } = renderSection()

    await waitFor(() =>
      expect(client.getQueryState(['alerts'])?.status).toBe('success'),
    )
    expect(spy).toHaveBeenCalledTimes(1)
    expect(screen.queryByTestId('overview-alerts')).not.toBeInTheDocument()
    expect(screen.queryByText('Требует внимания')).not.toBeInTheDocument()
  })

  it('строки: заголовок со счётом, data-kind, текст и ссылки исправления', async () => {
    vi.spyOn(api, 'alerts').mockResolvedValue(
      view({
        items: [
          alert({
            message: {
              code: 'alert.profile_without_artifact',
              params: {
                profile: 'p1',
                image: 'demo-shell',
                version: '1.0.0',
              },
            },
            action: {
              code: 'alert.action.build_image',
              params: { image: 'demo-shell' },
            },
          }),
          alert({
            kind: 'image_outdated',
            message: {
              code: 'alert.image_outdated',
              params: { image: 'demo-agent-tools' },
            },
            action: {
              code: 'alert.action.build_image',
              params: { image: 'demo-agent-tools' },
            },
          }),
          alert({
            kind: 'provider_key_missing',
            message: {
              code: 'alert.provider_key_missing',
              params: { provider: 'demo-cloud', env: 'DEMO_CLOUD_API_KEY' },
            },
            action: {
              code: 'alert.action.add_key',
              params: { env: 'DEMO_CLOUD_API_KEY' },
            },
          }),
          alert({
            kind: 'certificate_expired',
            severity: 'fail',
            message: {
              code: 'alert.certificate_expired',
              params: { file: 'old.pem' },
            },
            action: {
              code: 'alert.action.open_certificates',
              params: {},
            },
          }),
          alert({
            kind: 'build_sandbox_left',
            message: {
              code: 'alert.build_sandbox_left',
              params: { names: 'sbx-kit-a, sbx-kit-b', count: 2 },
            },
            action: {
              code: 'alert.action.open_sandboxes',
              params: {},
            },
          }),
        ],
      }),
    )
    renderSection()

    const block = await screen.findByTestId('overview-alerts')
    expect(
      within(block).getByRole('heading', {
        name: 'Требует внимания (5)',
      }),
    ).toBeInTheDocument()
    const rows = within(block).getAllByTestId('overview-alert')
    expect(rows.map((row) => row.getAttribute('data-kind'))).toEqual([
      'profile_without_artifact',
      'image_outdated',
      'provider_key_missing',
      'certificate_expired',
      'build_sandbox_left',
    ])

    const [profileRow, imageRow, providerRow, certificateRow, sandboxRow] = rows
    if (
      !profileRow ||
      !imageRow ||
      !providerRow ||
      !certificateRow ||
      !sandboxRow
    ) {
      throw new Error('missing alert rows')
    }

    expect(profileRow).toHaveTextContent(
      'Профиль «p1»: у образа «demo-shell» нет ни шаблона, ни тара (1.0.0) — соберите образ',
    )
    expect(profileRow.querySelector('svg')).toHaveClass('text-warning')
    expect(
      within(profileRow).getByRole('link', { name: 'Собрать образ' }),
    ).toHaveAttribute('href', '/images/demo-shell/build')

    expect(imageRow).toHaveTextContent(
      'Образ «demo-agent-tools» изменён после сборки — соберите его заново',
    )
    expect(
      within(imageRow).getByRole('link', { name: 'Собрать образ' }),
    ).toHaveAttribute('href', '/images/demo-agent-tools/build')

    expect(providerRow).toHaveTextContent(
      'Провайдер «demo-cloud»: нет ключа (DEMO_CLOUD_API_KEY)',
    )
    const keyLink = within(providerRow).getByRole('link', {
      name: 'Добавить ключ',
    })
    const keyUrl = new URL(keyLink.getAttribute('href') ?? '', 'http://x')
    expect(keyUrl.pathname).toBe('/environment/keys')
    expect(keyUrl.searchParams.get('env')).toBe('DEMO_CLOUD_API_KEY')

    expect(certificateRow).toHaveTextContent('Сертификат «old.pem» истёк')
    expect(certificateRow.querySelector('svg')).toHaveClass('text-danger')
    expect(
      within(certificateRow).getByRole('link', {
        name: 'Открыть сертификаты',
      }),
    ).toHaveAttribute('href', '/environment/certificates')

    expect(sandboxRow).toHaveTextContent(
      'Сборочные песочницы остались: sbx-kit-a, sbx-kit-b — удалите их',
    )
    expect(
      within(sandboxRow).getByRole('link', { name: 'Открыть песочницы' }),
    ).toHaveAttribute('href', '/sandboxes')
  })

  it('упрощённый режим: только оповещения с видимым действием, скрытые — со счётчиком и переходом в полный интерфейс', async () => {
    const user = userEvent.setup()
    await api.patchSettings({ simpleInterface: true })
    const patch = vi.spyOn(api, 'patchSettings')
    vi.spyOn(api, 'alerts').mockResolvedValue(
      view({
        items: [
          alert(),
          alert({
            kind: 'provider_key_missing',
            message: {
              code: 'alert.provider_key_missing',
              params: { provider: 'demo-cloud', env: 'DEMO_CLOUD_API_KEY' },
            },
            action: {
              code: 'alert.action.add_key',
              params: { env: 'DEMO_CLOUD_API_KEY' },
            },
          }),
          alert({
            kind: 'certificate_expired',
            severity: 'fail',
            message: {
              code: 'alert.certificate_expired',
              params: { file: 'old.pem' },
            },
            action: {
              code: 'alert.action.open_certificates',
              params: {},
            },
          }),
          alert({
            kind: 'build_sandbox_left',
            message: {
              code: 'alert.build_sandbox_left',
              params: { names: 'sbx-kit-a, sbx-kit-b', count: 2 },
            },
            action: {
              code: 'alert.action.open_sandboxes',
              params: {},
            },
          }),
        ],
      }),
    )
    renderSection()

    const block = await screen.findByTestId('overview-alerts')
    const hidden = await within(block).findByTestId('alerts-hidden-in-simple')
    expect(hidden).toHaveTextContent('Ещё в скрытых разделах: 3 оповещения')
    expect(
      within(block).getByRole('heading', {
        name: 'Требует внимания (1)',
      }),
    ).toBeInTheDocument()
    const rows = within(block).getAllByTestId('overview-alert')
    expect(rows).toHaveLength(1)
    expect(rows[0]).toHaveAttribute('data-kind', 'build_sandbox_left')
    expect(rows[0]).toHaveTextContent(
      'Сборочные песочницы остались: sbx-kit-a, sbx-kit-b — удалите их',
    )
    expect(within(block).queryByText(/Профиль «p1»/)).not.toBeInTheDocument()
    await user.click(
      within(hidden).getByRole('button', {
        name: 'Перейти в полный интерфейс',
      }),
    )
    await waitFor(() =>
      expect(patch).toHaveBeenCalledWith({ simpleInterface: false }),
    )
  })

  it('упрощённый режим: если видимых оповещений нет, карточка показывает счётчик скрытых', async () => {
    await api.patchSettings({ simpleInterface: true })
    vi.spyOn(api, 'alerts').mockResolvedValue(
      view({
        items: [
          alert({
            kind: 'provider_key_missing',
            message: {
              code: 'alert.provider_key_missing',
              params: { provider: 'demo-cloud', env: 'DEMO_CLOUD_API_KEY' },
            },
            action: {
              code: 'alert.action.add_key',
              params: { env: 'DEMO_CLOUD_API_KEY' },
            },
          }),
        ],
      }),
    )
    renderSection()

    const block = await screen.findByTestId('overview-alerts')
    expect(
      await within(block).findByTestId('alerts-hidden-in-simple'),
    ).toHaveTextContent('Ещё в скрытых разделах: 1 оповещение')
    expect(
      within(block).getByRole('heading', { name: 'Требует внимания' }),
    ).toBeInTheDocument()
    expect(within(block).queryAllByTestId('overview-alert')).toHaveLength(0)
  })

  it('непроверенные виды перечисляются без повторов и без счёта', async () => {
    vi.spyOn(api, 'alerts').mockResolvedValue(
      view({
        unchecked: [
          'certificate_expiring',
          'certificate_expired',
          'provider_key_missing',
        ],
      }),
    )
    renderSection()

    const block = await screen.findByTestId('overview-alerts')
    expect(
      within(block).getByRole('heading', { name: 'Требует внимания' }),
    ).toBeInTheDocument()
    const unchecked = within(block).getByTestId('overview-alerts-unchecked')
    expect(unchecked).toHaveTextContent(
      'Не проверено: сертификаты, ключи провайдеров — источник недоступен (нет входа в Docker или команды sbx не отвечают)',
    )
    expect(unchecked.textContent?.match(/сертификаты/g)).toHaveLength(1)
  })

  it('ошибка: сообщение, карточка и «Повторить» перечитывает оповещения', async () => {
    const user = userEvent.setup()
    const spy = vi
      .spyOn(api, 'alerts')
      .mockRejectedValueOnce(
        new ApiError(500, {
          code: 'internal.error',
          params: {},
          technical: 'alerts failed',
          details: [],
          hints: [],
          output: '',
        }),
      )
      .mockResolvedValueOnce(view({ items: [alert()] }))
    const { client } = renderSection()

    await waitFor(() =>
      expect(client.getQueryState(['alerts'])?.status).toBe('error'),
    )
    expect(
      screen.getByText('Не удалось прочитать оповещения'),
    ).toBeInTheDocument()
    expect(screen.getByRole('alert')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Повторить' }))
    await waitFor(() => expect(spy).toHaveBeenCalledTimes(2))
    expect(await screen.findByTestId('overview-alerts')).toBeInTheDocument()
    expect(
      screen.getByRole('heading', { name: 'Требует внимания (1)' }),
    ).toBeInTheDocument()
  })
})
