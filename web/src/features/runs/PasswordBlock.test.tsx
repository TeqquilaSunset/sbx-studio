// Тесты блока пароля сервера: генерация, показ по нажатию, копирование,
// замена и предупреждение места хранения.

import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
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
import { i18n } from '@/app/i18n'
import { api } from '@/shared/api'

import { PasswordBlock } from './PasswordBlock'

function renderBlock(props: React.ComponentProps<typeof PasswordBlock>) {
  const root = createRootRoute({
    component: () => <PasswordBlock {...props} />,
  })
  const sandbox = createRoute({
    getParentRoute: () => root,
    path: '/sandboxes/$name',
    component: () => null,
  })
  const router = createRouter({
    routeTree: root.addChildren([sandbox]),
    history: createMemoryHistory({ initialEntries: ['/'] }),
  })
  render(<RouterProvider router={router} />)
  return router
}

function mockClipboard(): ReturnType<typeof vi.fn> {
  const writeText = vi.fn().mockResolvedValue(undefined)
  Object.defineProperty(navigator, 'clipboard', {
    value: { writeText },
    configurable: true,
  })
  return writeText
}

afterEach(async () => {
  await i18n.changeLanguage('ru')
  vi.restoreAllMocks()
})

describe('PasswordBlock', () => {
  it('генерирует пароль и показывает предупреждение хранилища', async () => {
    const user = userEvent.setup()
    const ensure = vi.spyOn(api, 'ensurePassword').mockResolvedValue({
      source: 'memory',
      generated: true,
      warning: { code: 'profile.keyring_unavailable', params: {} },
    })
    renderBlock({ profileId: 'demo' })

    await user.click(
      await screen.findByRole('button', { name: 'Сгенерировать' }),
    )
    expect(ensure).toHaveBeenCalledWith('demo')
    expect(await screen.findByText('Пароль сгенерирован')).toBeInTheDocument()
    expect(
      screen.getByText(
        'Хранилище учётных данных ОС недоступно — пароль сервера хранится только в памяти до перезапуска приложения',
      ),
    ).toBeInTheDocument()
  })

  it('показывает значение только по нажатию и скрывает обратно', async () => {
    const user = userEvent.setup()
    const show = vi.spyOn(api, 'showPassword').mockResolvedValue({
      value: 'show-me-value',
      source: 'keyring',
    })
    renderBlock({ profileId: 'demo' })

    await screen.findByRole('button', { name: 'Показать' })
    expect(screen.queryByTestId('password-value')).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Показать' }))
    expect(show).toHaveBeenCalledWith('demo')
    expect(await screen.findByText('show-me-value')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Скрыть' }))
    expect(screen.queryByText('show-me-value')).not.toBeInTheDocument()
  })

  it('копирует пароль в буфер и показывает уведомление', async () => {
    const user = userEvent.setup()
    const clipboardWrite = mockClipboard()
    vi.spyOn(api, 'showPassword').mockResolvedValue({
      value: 'copy-me-value',
      source: 'keyring',
    })
    renderBlock({ profileId: 'demo' })

    await user.click(await screen.findByRole('button', { name: 'Копировать' }))
    await waitFor(() =>
      expect(clipboardWrite).toHaveBeenCalledWith('copy-me-value'),
    )
    expect(
      await screen.findByText('Пароль скопирован в буфер'),
    ).toBeInTheDocument()
  })

  it('заменяет пароль: своё значение и пустое поле — генерация', async () => {
    const user = userEvent.setup()
    const replace = vi
      .spyOn(api, 'replacePassword')
      .mockResolvedValueOnce({
        source: 'keyring',
        generated: false,
        warning: null,
      })
      .mockResolvedValueOnce({
        source: 'keyring',
        generated: true,
        warning: null,
      })
    renderBlock({ profileId: 'demo' })

    const field = await screen.findByLabelText('Новый пароль')
    await user.type(field, 'new-secret')
    await user.click(screen.getByRole('button', { name: 'Заменить' }))
    expect(replace).toHaveBeenCalledWith('demo', 'new-secret')
    expect(await screen.findByText('Пароль заменён')).toBeInTheDocument()
    expect(field).toHaveValue('')

    await user.click(screen.getByRole('button', { name: 'Заменить' }))
    await waitFor(() => expect(replace).toHaveBeenCalledWith('demo', undefined))
    expect(await screen.findByText('Пароль сгенерирован')).toBeInTheDocument()
  })

  it('замена пароля у работающей песочницы напоминает о перезапуске сервера', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'replacePassword').mockResolvedValue({
      source: 'keyring',
      generated: false,
      warning: null,
    })
    renderBlock({
      profileId: 'demo',
      sandbox: { name: 'demo-sbx', state: 'running', agent: 'opencode' },
    })

    await user.type(await screen.findByLabelText('Новый пароль'), 'new-secret')
    await user.click(screen.getByRole('button', { name: 'Заменить' }))
    const status = await screen.findByTestId('password-restart-required')
    expect(status).toHaveTextContent(
      'Новый пароль вступит в силу после перезапуска сервера агента песочницы',
    )
    expect(
      screen.getByRole('link', { name: 'Открыть песочницу' }),
    ).toHaveAttribute('href', '/sandboxes/demo-sbx')
  })
})
