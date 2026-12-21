// Тесты раздела «Тары вне образов библиотеки» (T-3.11.10, FR-DST-04/05):
// показываются только тары без образа библиотеки; копирование в папку и
// публикация на GitHub открывают те же диалоги, что и карточка образа;
// без таких таров раздела нет; в демо-режиме действия скрыты с пояснением;
// публикация с существующим тегом повторяется перезаписью релиза.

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
import { api } from '@/shared/api'
import type { Operation, SystemStatus, TarView } from '@/shared/api/contracts'

import { OrphanTarsSection } from './OrphanTarsSection'

function status(demo: boolean): SystemStatus {
  return {
    version: '0.1.0',
    demo,
    pid: 1,
    port: 52341,
    startedAt: '2026-12-16T10:00:00.000Z',
    sbx: {
      clientVersion: 'v0.56.0',
      serverVersion: 'v0.56.0',
      daemonState: 'running',
    },
    warning: null,
    devOrigin: null,
  }
}

const LINKED: TarView = {
  name: 'dotnet10-1.0.0.tar',
  size: 2048,
  createdAt: '2026-12-16T09:30:00.000Z',
  sha256: 'a'.repeat(64),
  passport: null,
  template: null,
  image: 'dotnet10',
}
const OLD_VERSION: TarView = {
  ...LINKED,
  name: 'dotnet10-0.9.0.tar',
  image: null,
}
const REMOVED_IMAGE: TarView = {
  ...LINKED,
  name: 'corp-oc-1.0.0.tar',
  image: null,
}

function operation(
  id: string,
  statusValue: Operation['status'] = 'succeeded',
  error: Operation['error'] = null,
): Operation {
  return {
    id,
    type: 'dist.publish',
    status: statusValue,
    title: { code: 'op.dist.publish', params: {} },
    object: OLD_VERSION.name,
    queueClass: null,
    createdAt: '2026-12-16T10:00:00.000Z',
    startedAt: '2026-12-16T10:00:00.000Z',
    finishedAt: '2026-12-16T10:00:01.000Z',
    steps: [],
    progress: null,
    cancellable: false,
    logSize: 0,
    logLines: 0,
    error,
  }
}

function renderSection() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  const rootRoute = createRootRoute({
    component: () => (
      <QueryClientProvider client={client}>
        <OrphanTarsSection />
      </QueryClientProvider>
    ),
  })
  const operationRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/operations/$id',
    component: () => null,
  })
  const router = createRouter({
    routeTree: rootRoute.addChildren([operationRoute]),
    history: createMemoryHistory({ initialEntries: ['/'] }),
  })
  return render(<RouterProvider router={router} />)
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('OrphanTarsSection (T-3.11.10)', () => {
  it('без таров вне образов раздел не показывается', async () => {
    vi.spyOn(api, 'systemStatus').mockResolvedValue(status(false))
    vi.spyOn(api, 'listTars').mockResolvedValue([LINKED])
    const view = renderSection()
    // Дождаться чтения списка: раздел так и не появился
    await vi.waitFor(() => {
      expect(api.listTars).toHaveBeenCalled()
    })
    expect(screen.queryByTestId('orphan-tars')).toBeNull()
    view.unmount()
  })

  it('показывает только тары без образа; действия открывают диалоги карточки образа', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'systemStatus').mockResolvedValue(status(false))
    vi.spyOn(api, 'listTars').mockResolvedValue([
      LINKED,
      OLD_VERSION,
      REMOVED_IMAGE,
    ])
    renderSection()

    const section = await screen.findByTestId('orphan-tars')
    expect(
      within(section).getByRole('heading', {
        name: 'Тары вне образов библиотеки',
      }),
    ).toBeInTheDocument()
    expect(
      section.querySelector('[data-orphan-tar="dotnet10-1.0.0.tar"]'),
    ).toBeNull()
    expect(
      section.querySelector('[data-orphan-tar="dotnet10-0.9.0.tar"]'),
    ).not.toBeNull()
    expect(
      section.querySelector('[data-orphan-tar="corp-oc-1.0.0.tar"]'),
    ).not.toBeNull()
    expect(screen.queryByText(/Демо-режим/)).toBeNull()

    // Копирование тара прошлой версии — диалог с именем этого тара
    await user.click(
      within(
        section.querySelector(
          '[data-orphan-tar="dotnet10-0.9.0.tar"]',
        ) as HTMLElement,
      ).getByRole('button', { name: 'Копировать в папку…' }),
    )
    const copy = await screen.findByRole('dialog', {
      name: 'Копирование тара в папку',
    })
    expect(
      await within(copy).findByText('Тар: dotnet10-0.9.0.tar'),
    ).toBeInTheDocument()
    await user.click(within(copy).getByRole('button', { name: 'Отменить' }))
    await vi.waitFor(() => {
      expect(
        screen.queryByRole('dialog', { name: 'Копирование тара в папку' }),
      ).toBeNull()
    })

    // Публикация — диалог релиза с выбранным таром
    await user.click(
      within(
        section.querySelector(
          '[data-orphan-tar="corp-oc-1.0.0.tar"]',
        ) as HTMLElement,
      ).getByRole('button', { name: 'Опубликовать на GitHub…' }),
    )
    const publish = await screen.findByRole('dialog', {
      name: 'Публикация релиза на GitHub',
    })
    expect(
      await within(publish).findByRole('checkbox', {
        name: /corp-oc-1\.0\.0\.tar/,
      }),
    ).toBeChecked()
  })

  it('в демо-режиме действия скрыты, есть пояснение', async () => {
    vi.spyOn(api, 'systemStatus').mockResolvedValue(status(true))
    vi.spyOn(api, 'listTars').mockResolvedValue([OLD_VERSION])
    renderSection()

    const section = await screen.findByTestId('orphan-tars')
    expect(
      await within(section).findByText(
        'Демо-режим: копирование и публикация таров недоступны — данные приходят из записей демо.',
      ),
    ).toBeInTheDocument()
    expect(within(section).queryByRole('button')).toBeNull()
  })

  it('тег занят: карточка ошибки, «Перезаписать релиз» повторяет с тем же черновиком', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'systemStatus').mockResolvedValue(status(false))
    vi.spyOn(api, 'listTars').mockResolvedValue([OLD_VERSION])
    vi.spyOn(api, 'releaseStatus').mockResolvedValue({
      available: true,
      loggedIn: true,
      account: 'octocat',
    })
    const failed = operation('op-orphan-fail', 'failed', {
      code: 'release.tag_exists',
      params: { tag: 'vdotnet10-0.9.0' },
      technical: 'tag exists',
      details: [],
      hints: [],
      output: '',
    })
    const succeeded = operation('op-orphan-ok')
    const publishTars = vi
      .spyOn(api, 'publishTars')
      .mockResolvedValueOnce(failed)
      .mockResolvedValueOnce(succeeded)
    vi.spyOn(api, 'getOperation').mockImplementation(async (id) =>
      id === failed.id ? failed : succeeded,
    )
    renderSection()

    const section = await screen.findByTestId('orphan-tars')
    await user.click(
      within(section).getByRole('button', { name: 'Опубликовать на GitHub…' }),
    )
    const dialog = await screen.findByRole('dialog', {
      name: 'Публикация релиза на GitHub',
    })
    await within(dialog).findByText('Вход выполнен: octocat')
    await user.type(within(dialog).getByLabelText('Репозиторий'), 'owner/repo')
    await user.click(
      within(dialog).getByRole('button', { name: 'Опубликовать' }),
    )
    await waitFor(() =>
      expect(publishTars).toHaveBeenCalledWith({
        names: ['dotnet10-0.9.0.tar'],
        repository: 'owner/repo',
        tag: 'vdotnet10-0.9.0',
        title: '',
        notes: '',
        replace: false,
      }),
    )

    // Операция упала с существующим тегом — карточка и кнопка перезаписи
    expect(
      await screen.findByText(/Релиз с тегом vdotnet10-0\.9\.0 уже существует/),
    ).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Перезаписать релиз' }))

    // Диалог открывается снова с прежним черновиком: репозиторий и тег на месте
    const overwrite = await screen.findByRole('dialog', {
      name: 'Публикация релиза на GitHub',
    })
    expect(within(overwrite).getByLabelText('Репозиторий')).toHaveValue(
      'owner/repo',
    )
    expect(within(overwrite).getByLabelText('Тег')).toHaveValue(
      'vdotnet10-0.9.0',
    )
    const confirmButton = within(overwrite).getByRole('button', {
      name: 'Перезаписать и опубликовать',
    })
    expect(confirmButton).toBeDisabled()
    await user.type(
      within(overwrite).getByLabelText('Тег для подтверждения'),
      'vdotnet10-0.9.0',
    )
    expect(confirmButton).toBeEnabled()
    await user.click(confirmButton)

    await waitFor(() =>
      expect(publishTars).toHaveBeenLastCalledWith({
        names: ['dotnet10-0.9.0.tar'],
        repository: 'owner/repo',
        tag: 'vdotnet10-0.9.0',
        title: '',
        notes: '',
        replace: true,
        confirmedTag: 'vdotnet10-0.9.0',
      }),
    )
    expect(
      await screen.findByRole('link', {
        name: 'Публикую dotnet10-0.9.0.tar на GitHub',
      }),
    ).toHaveAttribute('href', '/operations/op-orphan-ok')
  })
})
