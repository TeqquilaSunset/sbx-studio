// Тесты правки исходника в редакторе образа (T-3.9.1, FR-LIB-07): сохранение
// YAML из панели исходника обновляет форму, ошибка разбора не закрывает
// правку и показывает карточку с переходом к строке.

import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import {
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
} from '@tanstack/react-router'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import '@/app/i18n'
import '@/app/i18n-namespaces'

import { api } from '@/shared/api'
import { resetMockLibrary } from '@/shared/api/mock/world'
import { librariesKey } from '@/shared/api/queries'
import { __resetDraftStorageForTests } from '@/shared/lib/draft-store'
import { ImageEditor } from './ImageEditor'

function renderEditor() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  const rootRoute = createRootRoute({
    component: () => (
      <QueryClientProvider client={client}>
        <ImageEditor id="dotnet10" onBack={() => {}} />
      </QueryClientProvider>
    ),
  })
  const imagesRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/images',
    validateSearch: (
      search: Record<string, unknown>,
    ): { image?: string; build?: string; tab?: string } => {
      const result: { image?: string; build?: string; tab?: string } = {}
      if (typeof search.image === 'string' && search.image !== '') {
        result.image = search.image
      }
      if (typeof search.build === 'string' && search.build !== '') {
        result.build = search.build
      }
      if (typeof search.tab === 'string' && search.tab !== '') {
        result.tab = search.tab
      }
      return result
    },
    component: () => null,
  })
  const router = createRouter({
    routeTree: rootRoute.addChildren([imagesRoute]),
    history: createMemoryHistory({
      initialEntries: ['/images?image=dotnet10'],
    }),
  })
  const view = render(<RouterProvider router={router} />)
  return { client, router, unmount: view.unmount }
}

async function openSourceTab(user: ReturnType<typeof userEvent.setup>) {
  await screen.findByLabelText(/^Название/)
  await user.click(screen.getByRole('tab', { name: 'Исходник' }))
  return sourcePanel()
}

function sourcePanel(): HTMLElement {
  return screen.getByRole('complementary', { name: 'Исходник' })
}

beforeEach(() => {
  __resetDraftStorageForTests()
  window.sessionStorage.clear()
  resetMockLibrary()
})

describe('ImageEditor — правка исходника (T-3.9.1)', () => {
  it('сохранённый исходник обновляет форму: форма и текст показывают один документ', async () => {
    const user = userEvent.setup()
    renderEditor()
    const panel = await openSourceTab(user)

    await within(panel).findByText(/DOTNET_CLI_TELEMETRY_OPTOUT/)
    await user.click(within(panel).getByRole('button', { name: 'Изменить' }))

    const textarea = within(panel).getByLabelText('Текст исходника')
    const initial = (textarea as HTMLTextAreaElement).value
    expect(initial).toContain('.NET 10 SDK + OpenCode')
    fireEvent.change(textarea, {
      target: {
        value: initial.replace(
          'title: .NET 10 SDK + OpenCode',
          'title: Образ из исходника',
        ),
      },
    })
    await user.click(within(panel).getByRole('button', { name: 'Сохранить' }))

    expect(
      await within(sourcePanel()).findByText(/Образ из исходника/),
    ).toBeInTheDocument()
    expect(
      within(sourcePanel()).queryByLabelText('Текст исходника'),
    ).not.toBeInTheDocument()
    await user.click(screen.getByRole('tab', { name: 'Основное' }))
    await waitFor(() =>
      expect(screen.getByLabelText(/^Название/)).toHaveValue(
        'Образ из исходника',
      ),
    )
  })

  it('синтаксическая ошибка YAML не сохраняется и показывает карточку', async () => {
    const user = userEvent.setup()
    renderEditor()
    const panel = await openSourceTab(user)

    await within(panel).findByText(/DOTNET_CLI_TELEMETRY_OPTOUT/)
    await user.click(within(panel).getByRole('button', { name: 'Изменить' }))
    fireEvent.change(within(panel).getByLabelText('Текст исходника'), {
      target: { value: 'title: [unclosed\nversion: 1.0.0\n' },
    })
    await user.click(within(panel).getByRole('button', { name: 'Сохранить' }))

    expect(
      await within(panel).findByText('Сохранить исходник не удалось'),
    ).toBeInTheDocument()
    expect(
      within(panel).getByText(/Синтаксическая ошибка YAML/),
    ).toBeInTheDocument()
    // Правка остаётся открытой: текст не потерян
    expect(within(panel).getByLabelText('Текст исходника')).toHaveValue(
      'title: [unclosed\nversion: 1.0.0\n',
    )
  })

  it('правка исходника переживает смену вкладки и помечает вкладку точкой', async () => {
    const user = userEvent.setup()
    renderEditor()
    const panel = await openSourceTab(user)

    await within(panel).findByText(/DOTNET_CLI_TELEMETRY_OPTOUT/)
    await user.click(within(panel).getByRole('button', { name: 'Изменить' }))
    const textarea = within(panel).getByLabelText('Текст исходника')
    const initial = (textarea as HTMLTextAreaElement).value
    const changed = initial.replace(
      /^title:.*$/m,
      'title: Образ после смены вкладки',
    )
    fireEvent.change(textarea, { target: { value: changed } })

    expect(
      screen.getByRole('tab', { name: /Исходник/ }).querySelector('.sbx-dot'),
    ).not.toBeNull()
    await user.click(screen.getByRole('tab', { name: 'Основное' }))
    expect(screen.queryByLabelText('Текст исходника')).not.toBeInTheDocument()
    await user.click(screen.getByRole('tab', { name: /Исходник/ }))
    expect(await screen.findByLabelText('Текст исходника')).toHaveValue(changed)
  })

  it('«Сохранить» в полосе действий сохраняет исходник и обновляет форму', async () => {
    const user = userEvent.setup()
    const saveSource = vi.spyOn(api, 'saveFileSource')
    renderEditor()
    const panel = await openSourceTab(user)

    await within(panel).findByText(/DOTNET_CLI_TELEMETRY_OPTOUT/)
    await user.click(within(panel).getByRole('button', { name: 'Изменить' }))
    const textarea = within(panel).getByLabelText('Текст исходника')
    const initial = (textarea as HTMLTextAreaElement).value
    fireEvent.change(textarea, {
      target: {
        value: initial.replace(/^title:.*$/m, 'title: Образ из полосы'),
      },
    })

    await user.click(screen.getByRole('tab', { name: 'Основное' }))
    const bar = screen.getByTestId('form-action-bar')
    await user.click(within(bar).getByRole('button', { name: 'Сохранить' }))

    await waitFor(() => expect(saveSource).toHaveBeenCalledOnce())
    expect(saveSource.mock.calls[0]?.[0]).toMatchObject({
      path: 'images/dotnet10.yaml',
      content: expect.stringContaining('Образ из полосы'),
    })
    await waitFor(() =>
      expect(screen.getByLabelText(/^Название/)).toHaveValue('Образ из полосы'),
    )
    await waitFor(() =>
      expect(
        screen.getByRole('tab', { name: /Исходник/ }).querySelector('.sbx-dot'),
      ).toBeNull(),
    )
  })

  it('ошибка исходника показывается после попытки сохранить из полосы действий', async () => {
    const user = userEvent.setup()
    renderEditor()
    const panel = await openSourceTab(user)

    await within(panel).findByText(/DOTNET_CLI_TELEMETRY_OPTOUT/)
    await user.click(within(panel).getByRole('button', { name: 'Изменить' }))
    fireEvent.change(within(panel).getByLabelText('Текст исходника'), {
      target: { value: 'title: [unclosed\nversion: 1.0.0\n' },
    })
    expect(
      screen.queryByText('Сохранить исходник не удалось'),
    ).not.toBeInTheDocument()

    await user.click(screen.getByRole('tab', { name: 'Основное' }))
    await user.click(
      within(screen.getByTestId('form-action-bar')).getByRole('button', {
        name: 'Сохранить',
      }),
    )

    expect(
      await screen.findByText('Сохранить исходник не удалось'),
    ).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: /Исходник/ })).toHaveAttribute(
      'aria-selected',
      'true',
    )
    expect(within(sourcePanel()).getByLabelText('Текст исходника')).toHaveValue(
      'title: [unclosed\nversion: 1.0.0\n',
    )
  })

  it('черновик исходника переживает размонтирование редактора', async () => {
    const user = userEvent.setup()
    const { client, unmount } = renderEditor()
    const panel = await openSourceTab(user)
    await within(panel).findByText(/DOTNET_CLI_TELEMETRY_OPTOUT/)
    await waitFor(() =>
      expect(client.getQueryState(librariesKey)?.status).toBe('success'),
    )
    await user.click(within(panel).getByRole('button', { name: 'Изменить' }))
    const textarea = within(panel).getByLabelText('Текст исходника')
    const initial = (textarea as HTMLTextAreaElement).value
    const changed = initial.replace(
      /^title:.*$/m,
      'title: Исходник из черновика',
    )
    fireEvent.change(textarea, { target: { value: changed } })

    unmount()

    renderEditor()
    const again = await openSourceTab(user)
    expect(await within(again).findByLabelText('Текст исходника')).toHaveValue(
      changed,
    )
  })
})
