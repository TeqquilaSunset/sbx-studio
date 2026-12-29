// Тесты диалога авторизации OAuth MCP-сервера (FR-MCP-03): состояние и
// области, запуск mcp.auth со ссылкой из detail.url шага start и подписью
// ожидания входа, флаг «без областей», удаление авторизации с подтверждением.

import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { useState } from 'react'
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
import { api } from '@/shared/api'
import type {
  McpAuthStatusView,
  Operation,
  OperationStep,
} from '@/shared/api/contracts'

import { McpAuthDialog } from './McpAuthDialog'

const NOW = '2026-12-20T10:00:00.000Z'

function authStatus(
  overrides: Partial<McpAuthStatusView> = {},
): McpAuthStatusView {
  return {
    status: 'unauthorized',
    scopesRequested: ['read'],
    scopesGranted: [],
    scopesSupported: ['read', 'write'],
    nextStep: 'sbx mcp auth demo-remote',
    ...overrides,
  }
}

function step(
  id: string,
  status: OperationStep['status'],
  detail: Record<string, unknown> = {},
): OperationStep {
  return {
    id,
    title: { code: `step.mcp_auth.${id}`, params: {} },
    status,
    detail,
    startedAt: NOW,
    finishedAt: NOW,
  }
}

function runningAuthOperation(): Operation {
  return {
    id: 'op-mcp-auth',
    type: 'mcp.auth',
    status: 'running',
    title: { code: 'op.mcp.auth', params: { name: 'demo-remote' } },
    object: 'demo-remote',
    queueClass: 'mcp',
    createdAt: NOW,
    startedAt: NOW,
    finishedAt: null,
    steps: [
      step('start', 'succeeded', {
        url: 'https://auth.example.test/login?state=abc',
      }),
      step('wait', 'running'),
      step('verify', 'pending'),
    ],
    progress: null,
    cancellable: true,
    logSize: 0,
    logLines: 0,
    error: null,
  }
}

function removeAuthOperation(): Operation {
  return {
    id: 'op-mcp-auth-remove',
    type: 'mcp.auth_remove',
    status: 'succeeded',
    title: { code: 'op.mcp.auth_remove', params: { name: 'demo-remote' } },
    object: 'demo-remote',
    queueClass: 'mcp',
    createdAt: NOW,
    startedAt: NOW,
    finishedAt: NOW,
    steps: ['check', 'command', 'verify'].map((id) => ({
      id,
      title: { code: `step.mcp.${id}`, params: {} },
      status: 'succeeded' as const,
      detail: {},
      startedAt: NOW,
      finishedAt: NOW,
    })),
    progress: null,
    cancellable: false,
    logSize: 0,
    logLines: 0,
    error: null,
  }
}

function renderDialog(onCancelError?: (error: unknown) => void) {
  const onClose = vi.fn()
  const onAuthorized = vi.fn()
  const onAuthRemoved = vi.fn()
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  function Harness() {
    const [open, setOpen] = useState(true)
    return (
      <QueryClientProvider client={client}>
        <McpAuthDialog
          open={open}
          name="demo-remote"
          onClose={() => {
            setOpen(false)
            onClose()
          }}
          onAuthorized={onAuthorized}
          onAuthRemoved={onAuthRemoved}
          onCancelError={onCancelError}
        />
      </QueryClientProvider>
    )
  }
  const rootRoute = createRootRoute({
    component: Harness,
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
  return { onClose, onAuthorized, onAuthRemoved }
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('McpAuthDialog', () => {
  it('показывает состояние, области и поля авторизации', async () => {
    vi.spyOn(api, 'readAuthStatus').mockResolvedValue(authStatus())
    renderDialog()

    const dialog = await screen.findByRole('dialog', {
      name: 'Авторизация MCP-сервера: demo-remote',
    })
    expect(
      await within(dialog).findByText('нужна авторизация'),
    ).toBeInTheDocument()
    expect(within(dialog).getByText('Запрошенные области')).toBeInTheDocument()
    expect(within(dialog).getByText('Выданные области')).toBeInTheDocument()
    expect(within(dialog).getByText('Поддержанные области')).toBeInTheDocument()
    expect(within(dialog).getByText('read, write')).toBeInTheDocument()
    expect(
      within(dialog).getByText('sbx mcp auth demo-remote'),
    ).toBeInTheDocument()
    expect(within(dialog).getByLabelText('Области')).toBeInTheDocument()
    expect(
      within(dialog).getByRole('switch', { name: 'Без областей' }),
    ).toBeInTheDocument()
    expect(
      within(dialog).getByRole('button', { name: 'Авторизовать' }),
    ).toBeInTheDocument()
    expect(
      within(dialog).getByRole('button', { name: 'Удалить авторизацию' }),
    ).toBeInTheDocument()
  })

  it('запускает mcp.auth, показывает ссылку из detail.url шага start и подпись входа', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'readAuthStatus').mockResolvedValue(authStatus())
    vi.spyOn(api, 'startAuth').mockResolvedValue(runningAuthOperation())
    vi.spyOn(api, 'getOperation').mockResolvedValue(runningAuthOperation())
    renderDialog()

    const dialog = await screen.findByRole('dialog', {
      name: 'Авторизация MCP-сервера: demo-remote',
    })
    await within(dialog).findByText('нужна авторизация')
    await user.type(within(dialog).getByLabelText('Области'), 'read, write')
    await user.click(
      within(dialog).getByRole('button', { name: 'Авторизовать' }),
    )

    await waitFor(() =>
      expect(api.startAuth).toHaveBeenCalledWith(
        'demo-remote',
        ['read', 'write'],
        false,
      ),
    )
    const link = await within(dialog).findByRole('link', {
      name: 'Открыть страницу входа для demo-remote',
    })
    expect(link).toHaveAttribute(
      'href',
      'https://auth.example.test/login?state=abc',
    )
    expect(link).toHaveAttribute('target', '_blank')
    expect(
      within(dialog).getByText('Подтвердите вход в браузере'),
    ).toBeInTheDocument()
    expect(within(dialog).getByText('Страница входа')).toBeInTheDocument()
  })

  it('с флагом «без областей» отправляет пустой список областей', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'readAuthStatus').mockResolvedValue(authStatus())
    const start = vi
      .spyOn(api, 'startAuth')
      .mockResolvedValue(runningAuthOperation())
    vi.spyOn(api, 'getOperation').mockResolvedValue(runningAuthOperation())
    renderDialog()

    const dialog = await screen.findByRole('dialog', {
      name: 'Авторизация MCP-сервера: demo-remote',
    })
    await within(dialog).findByText('нужна авторизация')
    await user.type(within(dialog).getByLabelText('Области'), 'read')
    await user.click(
      within(dialog).getByRole('switch', { name: 'Без областей' }),
    )
    expect(within(dialog).getByLabelText('Области')).toBeDisabled()
    await user.click(
      within(dialog).getByRole('button', { name: 'Авторизовать' }),
    )

    await waitFor(() =>
      expect(start).toHaveBeenCalledWith('demo-remote', [], true),
    )
  })

  it('при идущей авторизации закрытие спрашивает подтверждение и отменяет операцию', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'readAuthStatus').mockResolvedValue(authStatus())
    vi.spyOn(api, 'startAuth').mockResolvedValue(runningAuthOperation())
    vi.spyOn(api, 'getOperation').mockResolvedValue(runningAuthOperation())
    const cancel = vi.spyOn(api, 'cancelOperation').mockResolvedValue({
      ...runningAuthOperation(),
      status: 'cancelling',
    })
    const { onClose } = renderDialog()

    const dialog = await screen.findByRole('dialog', {
      name: 'Авторизация MCP-сервера: demo-remote',
    })
    await within(dialog).findByText('нужна авторизация')
    await user.click(
      within(dialog).getByRole('button', { name: 'Авторизовать' }),
    )
    await within(dialog).findByText('Авторизация идёт…')
    await user.click(within(dialog).getByText('Закрыть'))

    const confirm = await screen.findByRole('dialog', {
      name: 'Прервать авторизацию?',
    })
    expect(confirm).toBeInTheDocument()
    expect(onClose).not.toHaveBeenCalled()
    expect(cancel).not.toHaveBeenCalled()
    await user.click(
      within(confirm).getByRole('button', { name: 'Прервать и закрыть' }),
    )
    await waitFor(() => expect(cancel).toHaveBeenCalledWith('op-mcp-auth'))
    expect(onClose).toHaveBeenCalledOnce()
    expect(
      screen.queryByRole('dialog', {
        name: 'Авторизация MCP-сервера: demo-remote',
      }),
    ).not.toBeInTheDocument()
  })

  it('сбой отмены при закрытии передаётся родителю для показа ошибки', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'readAuthStatus').mockResolvedValue(authStatus())
    vi.spyOn(api, 'startAuth').mockResolvedValue(runningAuthOperation())
    vi.spyOn(api, 'getOperation').mockResolvedValue(runningAuthOperation())
    const failure = new Error('network down')
    vi.spyOn(api, 'cancelOperation').mockRejectedValue(failure)
    const onCancelError = vi.fn()
    renderDialog(onCancelError)

    const dialog = await screen.findByRole('dialog', {
      name: 'Авторизация MCP-сервера: demo-remote',
    })
    await within(dialog).findByText('нужна авторизация')
    await user.click(
      within(dialog).getByRole('button', { name: 'Авторизовать' }),
    )
    await within(dialog).findByText('Авторизация идёт…')
    await user.click(within(dialog).getByText('Закрыть'))
    const confirm = await screen.findByRole('dialog', {
      name: 'Прервать авторизацию?',
    })
    await user.click(
      within(confirm).getByRole('button', { name: 'Прервать и закрыть' }),
    )

    await waitFor(() => expect(onCancelError).toHaveBeenCalledWith(failure))
  })

  it('неотменяемую операцию нельзя прервать, пояснение показано', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'readAuthStatus').mockResolvedValue(authStatus())
    vi.spyOn(api, 'startAuth').mockResolvedValue({
      ...runningAuthOperation(),
      cancellable: false,
    })
    vi.spyOn(api, 'getOperation').mockResolvedValue({
      ...runningAuthOperation(),
      cancellable: false,
    })
    const cancel = vi.spyOn(api, 'cancelOperation')
    renderDialog()

    const dialog = await screen.findByRole('dialog', {
      name: 'Авторизация MCP-сервера: demo-remote',
    })
    await within(dialog).findByText('нужна авторизация')
    await user.click(
      within(dialog).getByRole('button', { name: 'Авторизовать' }),
    )
    await within(dialog).findByText('Авторизация идёт…')
    await user.click(within(dialog).getByText('Закрыть'))

    const confirm = await screen.findByRole('dialog', {
      name: 'Прервать авторизацию?',
    })
    expect(
      within(confirm).getByRole('button', { name: 'Прервать и закрыть' }),
    ).toBeDisabled()
    expect(
      within(confirm).getByText(
        'Операцию уже не отменить — дождитесь её завершения.',
      ),
    ).toBeInTheDocument()
    expect(cancel).not.toHaveBeenCalled()
  })

  it('удаляет сохранённую авторизацию только после подтверждения', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'readAuthStatus').mockResolvedValue(
      authStatus({ status: 'authorized', scopesGranted: ['read'] }),
    )
    const remove = vi
      .spyOn(api, 'removeAuth')
      .mockResolvedValue(removeAuthOperation())
    const { onAuthRemoved } = renderDialog()

    const dialog = await screen.findByRole('dialog', {
      name: 'Авторизация MCP-сервера: demo-remote',
    })
    await within(dialog).findByText('авторизован')
    await user.click(
      within(dialog).getByRole('button', { name: 'Удалить авторизацию' }),
    )
    const confirm = await screen.findByRole('dialog', {
      name: 'Удалить авторизацию MCP-сервера «demo-remote»?',
    })
    expect(
      within(confirm).getByText(
        'Сохранённая авторизация OAuth будет удалена; для доступа понадобится войти заново.',
      ),
    ).toBeInTheDocument()
    expect(remove).not.toHaveBeenCalled()
    await user.click(
      within(confirm).getByRole('button', { name: 'Удалить авторизацию' }),
    )

    await waitFor(() => expect(remove).toHaveBeenCalledWith('demo-remote'))
    await waitFor(() =>
      expect(onAuthRemoved).toHaveBeenCalledWith('demo-remote'),
    )
  })
})
