import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import {
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRouter,
} from '@tanstack/react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'

import '@/app/i18n'
import '@/app/i18n-namespaces'
import { i18n } from '@/app/i18n'
import { ApiError, api } from '@/shared/api'

import { EffectiveHosts } from './EffectiveHosts'

function renderHosts(imageId?: string) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  const rootRoute = createRootRoute({
    component: () => (
      <QueryClientProvider client={client}>
        <EffectiveHosts imageId={imageId} />
      </QueryClientProvider>
    ),
  })
  const router = createRouter({
    routeTree: rootRoute,
    history: createMemoryHistory({ initialEntries: ['/'] }),
  })
  return render(<RouterProvider router={router} />)
}

afterEach(async () => {
  vi.restoreAllMocks()
  await i18n.changeLanguage('ru')
})

describe('EffectiveHosts — список разрешённых хостов образа', () => {
  it('раскрывается, показывает источники и ищет по хосту', async () => {
    const user = userEvent.setup()
    const list = vi.spyOn(api, 'listImageHosts').mockResolvedValue([
      { host: 'api.nuget.org:443', source: 'group', ref: 'nuget' },
      {
        host: 'localhost:1234',
        source: 'hostService',
        ref: 'provider:lmstudio',
      },
      { host: 'corp.example.local:443', source: 'allow', ref: 'network.allow' },
    ])
    renderHosts('dotnet10')

    const toggle = await screen.findByRole('button', {
      name: /Эффективный список разрешённых хостов/,
    })
    expect(toggle).toHaveAttribute('aria-expanded', 'false')
    await user.click(toggle)
    expect(toggle).toHaveAttribute('aria-expanded', 'true')

    await waitFor(() => expect(list).toHaveBeenCalledWith('dotnet10'))
    expect(screen.getByText('api.nuget.org:443')).toBeInTheDocument()
    expect(screen.getByText('группа')).toBeInTheDocument()
    expect(screen.getByText('nuget')).toBeInTheDocument()
    expect(screen.getByText('служба хоста')).toBeInTheDocument()
    expect(screen.getByText('отдельная запись')).toBeInTheDocument()

    // Число в заголовке совпадает с числом строк таблицы (без строки шапки)
    expect(screen.getByText('(3)')).toBeInTheDocument()
    const table = screen.getByRole('table', {
      name: 'Эффективный список разрешённых хостов',
    })
    expect(within(table).getAllByRole('row')).toHaveLength(4)

    const search = screen.getByLabelText('Поиск по хостам')
    await user.type(search, 'localhost')
    expect(screen.getByText('localhost:1234')).toBeInTheDocument()
    expect(screen.queryByText('api.nuget.org:443')).not.toBeInTheDocument()

    // Поиск и по переведённому названию источника
    await user.clear(search)
    await user.type(search, 'служба')
    expect(screen.getByText('localhost:1234')).toBeInTheDocument()
    expect(screen.queryByText('api.nuget.org:443')).not.toBeInTheDocument()

    await user.clear(search)
    await user.type(search, 'no-such-host')
    expect(screen.getByText('Ничего не найдено')).toBeInTheDocument()
  })

  it('у нового образа объясняет, когда появится список', async () => {
    const user = userEvent.setup()
    renderHosts(undefined)
    await user.click(
      await screen.findByRole('button', {
        name: /Эффективный список разрешённых хостов/,
      }),
    )
    expect(
      screen.getByText('Список появится после первого сохранения образа.'),
    ).toBeInTheDocument()
  })

  it('ошибка чтения — карточка с кодом, подробностями, повтором и журналом', async () => {
    const user = userEvent.setup()
    const list = vi.spyOn(api, 'listImageHosts').mockRejectedValueOnce(
      new ApiError(404, {
        code: 'file.not_found',
        params: { file: 'images/dotnet10.yaml' },
        technical: 'file is missing',
        details: [],
        hints: [],
        output: '',
      }),
    )
    renderHosts('dotnet10')

    await user.click(
      await screen.findByRole('button', {
        name: /Эффективный список разрешённых хостов/,
      }),
    )
    expect(
      await screen.findByText('Список хостов не получен'),
    ).toBeInTheDocument()
    const alert = screen.getByRole('alert')
    expect(
      within(alert).getByText('Код ошибки: file.not_found'),
    ).toBeInTheDocument()
    expect(
      within(alert).getByText('Файл images/dotnet10.yaml не найден'),
    ).toBeInTheDocument()
    expect(
      within(alert).getByText('Технические подробности'),
    ).toBeInTheDocument()
    expect(within(alert).getByText('file is missing')).toBeInTheDocument()
    expect(
      within(alert).getByRole('link', { name: 'Открыть журнал операций' }),
    ).toHaveAttribute('href', '/operations')

    list.mockResolvedValue([
      { host: 'api.nuget.org:443', source: 'group', ref: 'nuget' },
    ])
    await user.click(within(alert).getByRole('button', { name: 'Повторить' }))
    expect(await screen.findByText('api.nuget.org:443')).toBeInTheDocument()
  })
})
