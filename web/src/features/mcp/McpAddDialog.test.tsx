// Тесты диалога регистрации MCP-сервера (FR-MCP-02): проверка полей теми же
// кодами, что у ядра (без адреса и команды, оба сразу, рабочая папка без
// команды, зарезервированное имя none), предупреждение о локальном
// stdio-сервере, тело операции mcp.add и карточка ошибки подачи.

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
import type { Operation } from '@/shared/api/contracts'

import { McpAddDialog } from './McpAddDialog'

function operation(): Operation {
  const now = '2026-12-20T10:00:00.000Z'
  return {
    id: 'op-mcp-add',
    type: 'mcp.add',
    status: 'succeeded',
    title: { code: 'op.mcp.add', params: { name: 'demo-new' } },
    object: 'demo-new',
    queueClass: 'mcp',
    createdAt: now,
    startedAt: now,
    finishedAt: now,
    steps: ['check', 'command', 'verify'].map((id) => ({
      id,
      title: { code: `step.mcp.${id}`, params: {} },
      status: 'succeeded' as const,
      detail: {},
      startedAt: now,
      finishedAt: now,
    })),
    progress: null,
    cancellable: false,
    logSize: 0,
    logLines: 0,
    error: null,
  }
}

function renderDialog() {
  const onClose = vi.fn()
  const onAdded = vi.fn()
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  const rootRoute = createRootRoute({
    component: () => (
      <QueryClientProvider client={client}>
        <McpAddDialog open onClose={onClose} onAdded={onAdded} />
      </QueryClientProvider>
    ),
  })
  const routes = ['/operations/$id'].map((path) =>
    createRoute({
      getParentRoute: () => rootRoute,
      path,
      component: () => null,
    }),
  )
  const router = createRouter({
    routeTree: rootRoute.addChildren(routes),
    history: createMemoryHistory({ initialEntries: ['/integrations/mcp'] }),
  })
  render(<RouterProvider router={router} />)
  return { onClose, onAdded }
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('McpAddDialog', () => {
  it('требует адрес или команду', async () => {
    const user = userEvent.setup()
    const add = vi.spyOn(api, 'addServer')
    renderDialog()

    const dialog = await screen.findByRole('dialog', {
      name: 'Регистрация MCP-сервера',
    })
    await user.type(within(dialog).getByLabelText('Имя'), 'demo-server')
    await user.click(
      within(dialog).getByRole('button', { name: 'Зарегистрировать' }),
    )

    expect(
      within(dialog).getByText('Укажите адрес или команду MCP-сервера.'),
    ).toBeInTheDocument()
    expect(add).not.toHaveBeenCalled()
  })

  it('отвергает одновременные адрес и команду и показывает предупреждение о команде', async () => {
    const user = userEvent.setup()
    const add = vi.spyOn(api, 'addServer')
    renderDialog()

    const dialog = await screen.findByRole('dialog', {
      name: 'Регистрация MCP-сервера',
    })
    await user.type(within(dialog).getByLabelText('Имя'), 'demo-server')
    await user.type(
      within(dialog).getByLabelText('URL'),
      'https://mcp.example.test/mcp',
    )
    await user.click(within(dialog).getByRole('radio', { name: 'Команда' }))
    expect(
      within(dialog).getByText(
        'Локальный stdio-сервер выполняется на хосте с вашими правами — регистрируйте только доверенные команды',
      ),
    ).toBeInTheDocument()
    await user.type(within(dialog).getByLabelText('Исполняемый файл'), 'npx')
    await user.click(
      within(dialog).getByRole('button', { name: 'Зарегистрировать' }),
    )

    expect(
      within(dialog).getByText(
        'Укажите либо адрес, либо команду — не оба сразу.',
      ),
    ).toBeInTheDocument()
    expect(add).not.toHaveBeenCalled()
  })

  it('отвергает рабочую папку без команды', async () => {
    const user = userEvent.setup()
    const add = vi.spyOn(api, 'addServer')
    renderDialog()

    const dialog = await screen.findByRole('dialog', {
      name: 'Регистрация MCP-сервера',
    })
    await user.type(within(dialog).getByLabelText('Имя'), 'demo-server')
    await user.click(within(dialog).getByRole('radio', { name: 'Команда' }))
    await user.type(within(dialog).getByLabelText('Рабочая папка'), '/tmp/work')
    await user.click(
      within(dialog).getByRole('button', { name: 'Зарегистрировать' }),
    )

    expect(
      within(dialog).getByText(
        'Рабочая папка задаётся только для сервера-команды.',
      ),
    ).toBeInTheDocument()
    expect(add).not.toHaveBeenCalled()
  })

  it('не принимает зарезервированное имя none', async () => {
    const user = userEvent.setup()
    const add = vi.spyOn(api, 'addServer')
    renderDialog()

    const dialog = await screen.findByRole('dialog', {
      name: 'Регистрация MCP-сервера',
    })
    await user.type(within(dialog).getByLabelText('Имя'), 'none')
    await user.type(
      within(dialog).getByLabelText('URL'),
      'https://mcp.example.test/mcp',
    )
    await user.click(
      within(dialog).getByRole('button', { name: 'Зарегистрировать' }),
    )

    expect(
      within(dialog).getByText(/Имя MCP-сервера «none» не подходит/),
    ).toBeInTheDocument()
    expect(add).not.toHaveBeenCalled()
  })

  it('пропуск проверки адреса: пояснение и предупреждение при включении', async () => {
    const user = userEvent.setup()
    renderDialog()

    const dialog = await screen.findByRole('dialog', {
      name: 'Регистрация MCP-сервера',
    })
    expect(
      within(dialog).getByText(
        'Приложение проверяет адрес сервера, чтобы он не указывал на внутреннюю сеть или локальную машину. Пропускайте проверку, только если сервер действительно лежит во внутренней сети.',
      ),
    ).toBeInTheDocument()
    expect(
      within(dialog).queryByText(
        /Проверка адреса отключена: приложение не проверит/,
      ),
    ).not.toBeInTheDocument()
    const toggle = within(dialog).getByRole('switch', {
      name: 'Пропустить проверку адреса сервера',
    })
    await user.click(toggle)
    expect(
      within(dialog).getByText(
        'Проверка адреса отключена: приложение не проверит, что сервер не указывает на внутреннюю сеть или локальную машину.',
      ),
    ).toBeInTheDocument()
  })

  it('регистрирует сервер по адресу с флагами и закрывает диалог', async () => {
    const user = userEvent.setup()
    const add = vi.spyOn(api, 'addServer').mockResolvedValue(operation())
    const { onAdded, onClose } = renderDialog()

    const dialog = await screen.findByRole('dialog', {
      name: 'Регистрация MCP-сервера',
    })
    await user.type(within(dialog).getByLabelText('Имя'), 'demo-new')
    await user.type(
      within(dialog).getByLabelText('URL'),
      'https://mcp.example.test/new',
    )
    await user.click(
      within(dialog).getByRole('switch', {
        name: 'Запускать образ реестра локально',
      }),
    )
    await user.click(
      within(dialog).getByRole('button', { name: 'Зарегистрировать' }),
    )

    await waitFor(() =>
      expect(add).toHaveBeenCalledWith({
        name: 'demo-new',
        url: 'https://mcp.example.test/new',
        args: [],
        headers: [],
        sandboxIdentityHeaders: false,
        local: true,
        scopes: [],
        skipSsrfCheck: false,
      }),
    )
    await waitFor(() => expect(onAdded).toHaveBeenCalledWith('demo-new'))
    expect(onClose).toHaveBeenCalled()
  })

  it('регистрирует сервер по команде с аргументами и рабочей папкой', async () => {
    const user = userEvent.setup()
    const add = vi.spyOn(api, 'addServer').mockResolvedValue(operation())
    renderDialog()

    const dialog = await screen.findByRole('dialog', {
      name: 'Регистрация MCP-сервера',
    })
    await user.type(within(dialog).getByLabelText('Имя'), 'demo-new')
    await user.click(within(dialog).getByRole('radio', { name: 'Команда' }))
    await user.type(within(dialog).getByLabelText('Исполняемый файл'), 'npx')
    await user.type(
      within(dialog).getByLabelText('Аргументы'),
      '@modelcontextprotocol/server-filesystem\n--readonly',
    )
    await user.type(within(dialog).getByLabelText('Рабочая папка'), '/tmp/work')
    await user.click(
      within(dialog).getByRole('button', { name: 'Зарегистрировать' }),
    )

    await waitFor(() =>
      expect(add).toHaveBeenCalledWith({
        name: 'demo-new',
        command: 'npx',
        args: ['@modelcontextprotocol/server-filesystem', '--readonly'],
        workingDir: '/tmp/work',
        headers: [],
        sandboxIdentityHeaders: false,
        local: false,
        scopes: [],
        skipSsrfCheck: false,
      }),
    )
  })

  it('показывает карточку ошибки подачи операции', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'addServer').mockRejectedValue(
      new ApiError(503, {
        code: 'mcp.add_failed',
        params: { exitCode: 2 },
        technical: 'sbx mcp add failed',
        details: [],
        hints: [],
        output: '',
      }),
    )
    renderDialog()

    const dialog = await screen.findByRole('dialog', {
      name: 'Регистрация MCP-сервера',
    })
    await user.type(within(dialog).getByLabelText('Имя'), 'demo-new')
    await user.type(
      within(dialog).getByLabelText('URL'),
      'https://mcp.example.test/new',
    )
    await user.click(
      within(dialog).getByRole('button', { name: 'Зарегистрировать' }),
    )

    expect(
      await within(dialog).findByText(/команда завершилась с кодом 2/),
    ).toBeInTheDocument()
    expect(
      within(dialog).getByText('Не удалось зарегистрировать MCP-сервер'),
    ).toBeInTheDocument()
  })
})
