// Тесты диалога новой сетевой группы (T-3.13.58): сбой чтения списка —
// карточка ошибки с повтором, кнопка создания остаётся доступной; после
// повтора имя принимается и открывается редактор.

import { render, screen, waitFor, within } from '@testing-library/react'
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

import { NewGroupDialog } from './NewGroupDialog'

function renderDialog(onCreated: (id: string) => void) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  const rootRoute = createRootRoute({
    component: () => (
      <QueryClientProvider client={client}>
        <NewGroupDialog open onClose={() => undefined} onCreated={onCreated} />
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

describe('NewGroupDialog — сбой чтения списка групп', () => {
  it('показывает карточку ошибки с кодом и повтором, кнопка создания доступна', async () => {
    const user = userEvent.setup()
    const list = vi.spyOn(api, 'listNetworkGroups').mockRejectedValueOnce(
      new ApiError(503, {
        code: 'file.unreadable',
        params: { file: 'groups' },
        technical: 'groups list is unavailable',
        details: [],
        hints: [],
        output: '',
      }),
    )
    const created = vi.fn()
    renderDialog(created)

    const input = await screen.findByLabelText('Имя файла')
    await user.type(input, 'opencode')
    const create = screen.getByRole('button', { name: 'Создать' })
    await user.click(create)

    expect(
      await screen.findByText('Список групп не получен'),
    ).toBeInTheDocument()
    const alert = screen.getByRole('alert')
    expect(
      within(alert).getByText('Код ошибки: file.unreadable'),
    ).toBeInTheDocument()
    expect(
      within(alert).getByText('Файл groups не читается'),
    ).toBeInTheDocument()
    expect(
      within(alert).getByText('Технические подробности'),
    ).toBeInTheDocument()
    expect(
      within(alert).getByText('groups list is unavailable'),
    ).toBeInTheDocument()
    expect(
      within(alert).getByRole('link', { name: 'Открыть журнал операций' }),
    ).toHaveAttribute('href', '/operations')
    // Кнопка создания не заблокирована ошибкой чтения списка
    expect(create).toBeEnabled()
    expect(created).not.toHaveBeenCalled()

    list.mockResolvedValue([])
    await user.click(within(alert).getByRole('button', { name: 'Повторить' }))
    await waitFor(() => expect(created).toHaveBeenCalledWith('opencode'))
  })

  it('повторное нажатие «Создать» после ошибки повторяет чтение', async () => {
    const user = userEvent.setup()
    const list = vi.spyOn(api, 'listNetworkGroups').mockRejectedValueOnce(
      new ApiError(503, {
        code: 'file.unreadable',
        params: { file: 'groups' },
        technical: 'groups list is unavailable',
        details: [],
        hints: [],
        output: '',
      }),
    )
    const created = vi.fn()
    renderDialog(created)

    await user.type(await screen.findByLabelText('Имя файла'), 'opencode')
    const create = screen.getByRole('button', { name: 'Создать' })
    await user.click(create)
    expect(await screen.findByRole('alert')).toBeInTheDocument()

    list.mockResolvedValue([])
    await user.click(create)
    await waitFor(() => expect(created).toHaveBeenCalledWith('opencode'))
  })
})
