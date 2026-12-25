// Тесты карточки MCP-сервера (SC-27, T-3.12.44): заполненные поля видны
// сразу, пустые — по кнопке с числом; раскрытие сбрасывается при закрытии
// и смене сервера; без пустых полей кнопки нет.

import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, describe, expect, it, vi } from 'vitest'

import '@/app/i18n'
import '@/app/i18n-namespaces'
import { api } from '@/shared/api'
import type { McpServerDetailView } from '@/shared/api/contracts'

import { McpServerDialog } from './McpServerDialog'

function detail(
  overrides: Partial<McpServerDetailView> = {},
): McpServerDetailView {
  return {
    name: 'demo-remote',
    transport: 'url',
    endpoint: 'https://mcp.example.test/mcp',
    url: 'https://mcp.example.test/mcp',
    command: null,
    args: [],
    workingDir: null,
    requiresOauth: true,
    authStatus: 'unauthorized',
    usable: false,
    nextStep: 'sbx mcp auth demo-remote',
    headers: [],
    sandboxIdentityHeaders: false,
    sandbox: null,
    source: null,
    description: 'Удалённый MCP-сервер с авторизацией OAuth',
    local: false,
    oauthAuthorizationServer: null,
    clientId: null,
    scopes: [],
    resource: null,
    ...overrides,
  }
}

function renderDialog(initialName: string | null = 'demo-remote') {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  const tree = (open: boolean, name: string | null) => (
    <QueryClientProvider client={client}>
      <McpServerDialog
        open={open}
        name={name}
        onClose={() => {}}
        demo
        onLoad={() => {}}
        onUnload={() => {}}
        onAuth={() => {}}
        onRemoveAuth={() => {}}
        onRemove={() => {}}
      />
    </QueryClientProvider>
  )
  const result = render(tree(true, initialName))
  return {
    rerenderDialog: (open: boolean, name: string | null) =>
      result.rerender(tree(open, name)),
  }
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('McpServerDialog', () => {
  it('показывает заполненные поля, а пустые раскрывает и прячет по кнопке', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'readServer').mockResolvedValue(detail())
    renderDialog()

    const dialog = await screen.findByRole('dialog', {
      name: 'MCP-сервер: demo-remote',
    })
    expect(await within(dialog).findByText('Требует OAuth')).toBeInTheDocument()
    expect(within(dialog).getByText('Имя')).toBeInTheDocument()
    expect(within(dialog).getByText('Вид')).toBeInTheDocument()
    expect(within(dialog).queryByText('—')).not.toBeInTheDocument()
    expect(within(dialog).queryByText('Команда')).not.toBeInTheDocument()

    const show = within(dialog).getByRole('button', {
      name: 'Показать пустые поля (10)',
    })
    expect(show).toHaveAttribute('aria-expanded', 'false')

    await user.click(show)
    expect(within(dialog).getByText('Команда')).toBeInTheDocument()
    expect(within(dialog).getByText('Песочница')).toBeInTheDocument()
    expect(within(dialog).getAllByText('—')).toHaveLength(10)
    const hide = within(dialog).getByRole('button', {
      name: 'Скрыть пустые поля',
    })
    expect(hide).toHaveAttribute('aria-expanded', 'true')

    await user.click(hide)
    expect(within(dialog).queryByText('—')).not.toBeInTheDocument()
    expect(within(dialog).queryByText('Команда')).not.toBeInTheDocument()
    expect(within(dialog).queryByText('Песочница')).not.toBeInTheDocument()
    expect(
      within(dialog).getByRole('button', { name: 'Показать пустые поля (10)' }),
    ).toHaveAttribute('aria-expanded', 'false')
  })

  it('без пустых полей показывает все поля без кнопки раскрытия', async () => {
    vi.spyOn(api, 'readServer').mockResolvedValue(
      detail({
        command: 'npx',
        args: ['@modelcontextprotocol/server-filesystem'],
        workingDir: '/home/demo/work',
        headers: [{ name: 'X-Token', value: '${TOKEN}', secretSet: true }],
        sandbox: 'demo',
        source: 'local',
        oauthAuthorizationServer: 'https://auth.example.test',
        clientId: 'demo-client',
        scopes: ['read', 'write'],
        resource: 'https://api.example.test',
      }),
    )
    renderDialog()

    const dialog = await screen.findByRole('dialog', {
      name: 'MCP-сервер: demo-remote',
    })
    expect(await within(dialog).findByText('Требует OAuth')).toBeInTheDocument()
    expect(within(dialog).getByText('Команда')).toBeInTheDocument()
    expect(within(dialog).getByText('Песочница')).toBeInTheDocument()
    expect(within(dialog).getByText('Ресурс')).toBeInTheDocument()
    expect(within(dialog).queryByText('—')).not.toBeInTheDocument()
    expect(
      within(dialog).queryByRole('button', { name: /пустые поля/ }),
    ).not.toBeInTheDocument()
  })

  it('URL равен адресу и следующий шаг совпадает с полем — поля не дублируются', async () => {
    vi.spyOn(api, 'readServer').mockResolvedValue(
      detail({
        transport: 'command',
        endpoint: 'npx',
        url: 'npx',
        command: 'npx',
        nextStep: 'npx',
      }),
    )
    renderDialog()

    const dialog = await screen.findByRole('dialog', {
      name: 'MCP-сервер: demo-remote',
    })
    expect(await within(dialog).findByText('Требует OAuth')).toBeInTheDocument()
    expect(within(dialog).queryByText('URL')).not.toBeInTheDocument()
    expect(within(dialog).queryByText('Следующий шаг')).not.toBeInTheDocument()
    expect(within(dialog).getAllByText('npx').length).toBeGreaterThan(0)
  })

  it('URL отличается от адреса — поле URL показывается', async () => {
    vi.spyOn(api, 'readServer').mockResolvedValue(
      detail({ url: 'https://other.example.test/mcp' }),
    )
    renderDialog()

    const dialog = await screen.findByRole('dialog', {
      name: 'MCP-сервер: demo-remote',
    })
    expect(await within(dialog).findByText('URL')).toBeInTheDocument()
    expect(
      within(dialog).getByText('https://other.example.test/mcp'),
    ).toBeInTheDocument()
  })

  it('сбрасывает раскрытие при закрытии и при смене сервера', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'readServer').mockImplementation(async (name) =>
      detail({ name }),
    )
    const { rerenderDialog } = renderDialog()

    let dialog = await screen.findByRole('dialog', {
      name: 'MCP-сервер: demo-remote',
    })
    expect(await within(dialog).findByText('Требует OAuth')).toBeInTheDocument()
    await user.click(
      within(dialog).getByRole('button', { name: 'Показать пустые поля (10)' }),
    )
    expect(within(dialog).getAllByText('—')).toHaveLength(10)

    rerenderDialog(false, 'demo-remote')
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    rerenderDialog(true, 'demo-remote')
    dialog = await screen.findByRole('dialog', {
      name: 'MCP-сервер: demo-remote',
    })
    expect(within(dialog).queryByText('—')).not.toBeInTheDocument()
    expect(
      within(dialog).getByRole('button', { name: 'Показать пустые поля (10)' }),
    ).toHaveAttribute('aria-expanded', 'false')

    await user.click(
      within(dialog).getByRole('button', { name: 'Показать пустые поля (10)' }),
    )
    rerenderDialog(true, 'demo-local')
    dialog = await screen.findByRole('dialog', {
      name: 'MCP-сервер: demo-local',
    })
    expect(await within(dialog).findByText('demo-local')).toBeInTheDocument()
    expect(within(dialog).queryByText('—')).not.toBeInTheDocument()
    expect(
      within(dialog).getByRole('button', { name: 'Показать пустые поля (10)' }),
    ).toHaveAttribute('aria-expanded', 'false')
  })
})
