// Тесты диалога копирования тара в папку (T-3.5.1, FR-DST-04): действие в
// таблице таров, выбор папки браузером каталогов, предупреждение для
// синхронизируемой с облаком папки (текст по виду) и повтор с confirmed: true,
// карточка прочих ошибок, строка операции с прогрессом по байтам.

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
import { i18n } from '@/app/i18n'
import { ApiError, api } from '@/shared/api'
import type { Operation, SystemStatus, TarView } from '@/shared/api/contracts'

import { TarsSection } from './TarsSection'

const TAR_NAME = 'dotnet10-1.0.0.tar'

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

const TAR_FULL: TarView = {
  name: TAR_NAME,
  size: 2048,
  createdAt: '2026-12-16T09:30:00.000Z',
  sha256: 'a'.repeat(64),
  passport: null,
  template: null,
  image: 'dotnet10',
}

function operation(
  id: string,
  statusValue: Operation['status'] = 'succeeded',
  error: Operation['error'] = null,
): Operation {
  return {
    id,
    type: 'dist.copy',
    status: statusValue,
    title: { code: 'op.dist.copy', params: {} },
    object: TAR_NAME,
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

function errorBody(
  code: string,
  params: Record<string, string> = {},
): {
  code: string
  params: Record<string, string>
  technical: string
  details: []
  hints: []
  output: string
} {
  return {
    code,
    params,
    technical: code,
    details: [],
    hints: [],
    output: '',
  }
}

function renderSection() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  const rootRoute = createRootRoute({
    component: () => (
      <QueryClientProvider client={client}>
        <TarsSection />
      </QueryClientProvider>
    ),
  })
  const imagesRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/images',
    component: () => null,
  })
  const imageBuildRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/images/$imageId/build',
    component: () => null,
  })
  const operationRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/operations/$id',
    component: () => null,
  })
  const router = createRouter({
    routeTree: rootRoute.addChildren([
      imagesRoute,
      imageBuildRoute,
      operationRoute,
    ]),
    history: createMemoryHistory({ initialEntries: ['/'] }),
  })
  render(<RouterProvider router={router} />)
  return { client }
}

function mockBrowse() {
  return vi.spyOn(api, 'browseDirectories').mockImplementation(async (path) => {
    if (!path) {
      return {
        path: null,
        parent: null,
        entries: [
          { name: 'C:', path: 'C:/', kind: 'drive', hasManifest: false },
        ],
      }
    }
    if (path === 'C:/') {
      return {
        path: 'C:/',
        parent: null,
        entries: [
          { name: 'dist', path: 'C:/dist', kind: 'folder', hasManifest: false },
        ],
      }
    }
    return { path, parent: 'C:/', entries: [] }
  })
}

async function openCopyDialog(user: ReturnType<typeof userEvent.setup>) {
  const row = await waitFor(() => {
    const found = document.querySelector<HTMLElement>(
      `[data-tar-name="${TAR_NAME}"]`,
    )
    if (!found) throw new Error('no tar row')
    return found
  })
  await user.click(
    within(row).getByRole('button', { name: 'Копировать в папку…' }),
  )
  return screen.findByRole('dialog', { name: 'Копирование тара в папку' })
}

async function chooseDistFolder(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole('button', { name: 'Выбрать папку' }))
  const picker = await screen.findByRole('dialog', { name: 'Выбор папки' })
  await user.click(await within(picker).findByRole('button', { name: 'C:' }))
  await user.click(await within(picker).findByRole('button', { name: 'dist' }))
  await user.click(
    within(picker).getByRole('button', { name: 'Выбрать эту папку' }),
  )
}

afterEach(async () => {
  vi.restoreAllMocks()
  await i18n.changeLanguage('ru')
})

describe('Копирование тара в папку (T-3.5.1)', () => {
  it('синхронизируемая папка: предупреждение по виду и повтор с confirmed', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'systemStatus').mockResolvedValue(status(false))
    vi.spyOn(api, 'listTars').mockResolvedValue([TAR_FULL])
    mockBrowse()
    const copyOp = operation('op-copy')
    copyOp.progress = { done: 2048, total: 4096, unit: 'bytes', rate: 1024 }
    const copyTar = vi
      .spyOn(api, 'copyTar')
      .mockRejectedValueOnce(
        new ApiError(
          409,
          errorBody('tar.destination_synced', {
            path: 'C:/dist',
            kind: 'yandex_disk',
          }),
        ),
      )
      .mockResolvedValueOnce(copyOp)
    vi.spyOn(api, 'getOperation').mockResolvedValue(copyOp)
    renderSection()

    const dialog = await openCopyDialog(user)
    const confirm = within(dialog).getByRole('button', { name: 'Копировать' })
    expect(confirm).toBeDisabled()

    await chooseDistFolder(user)
    const reopened = await screen.findByRole('dialog', {
      name: 'Копирование тара в папку',
    })
    expect(within(reopened).getByText('C:/dist')).toBeInTheDocument()
    expect(
      within(reopened).getByRole('button', { name: 'Копировать' }),
    ).toBeEnabled()

    await user.click(
      within(reopened).getByRole('button', { name: 'Копировать' }),
    )
    await waitFor(() => {
      expect(copyTar).toHaveBeenCalledWith(TAR_NAME, {
        destination: 'C:/dist',
        confirmed: false,
      })
    })

    // Предупреждение: текст по виду папки, подсказка и «Всё равно копировать»
    expect(
      await within(reopened).findByText(/синхронизируется с облаком или сетью/),
    ).toBeInTheDocument()
    expect(within(reopened).getByText(/Яндекс Диск/)).toBeInTheDocument()
    expect(within(reopened).getByText(/подтвердите его/)).toBeInTheDocument()
    await user.click(
      within(reopened).getByRole('button', { name: 'Всё равно копировать' }),
    )
    await waitFor(() => {
      expect(copyTar).toHaveBeenLastCalledWith(TAR_NAME, {
        destination: 'C:/dist',
        confirmed: true,
      })
    })

    // Строка операции: ссылка на журнал, статус и прогресс по байтам
    const link = await screen.findByRole('link', {
      name: `Копирую ${TAR_NAME} в папку`,
    })
    expect(link).toHaveAttribute('href', '/operations/op-copy')
    expect(await screen.findByText(/2\s*КБ из 4\s*КБ/)).toBeInTheDocument()
  })

  it('во время отправки диалог не закрывается крестиком, «Отменой», оверлеем и Escape', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'systemStatus').mockResolvedValue(status(false))
    vi.spyOn(api, 'listTars').mockResolvedValue([TAR_FULL])
    mockBrowse()
    const copyOp = operation('op-copy-slow')
    let finishCopy: ((op: Operation) => void) | null = null
    const copyTar = vi.spyOn(api, 'copyTar').mockImplementation(
      () =>
        new Promise<Operation>((resolve) => {
          finishCopy = resolve
        }),
    )
    vi.spyOn(api, 'getOperation').mockResolvedValue(copyOp)
    renderSection()

    await openCopyDialog(user)
    await chooseDistFolder(user)
    const reopened = await screen.findByRole('dialog', {
      name: 'Копирование тара в папку',
    })
    await user.click(
      within(reopened).getByRole('button', { name: 'Копировать' }),
    )
    await waitFor(() =>
      expect(copyTar).toHaveBeenCalledWith(TAR_NAME, {
        destination: 'C:/dist',
        confirmed: false,
      }),
    )

    await user.keyboard('{Escape}')
    await user.click(within(reopened).getByRole('button', { name: 'Закрыть' }))
    await user.click(within(reopened).getByRole('button', { name: 'Отменить' }))
    const overlay = reopened.previousElementSibling as HTMLElement | null
    if (!overlay) throw new Error('no dialog overlay')
    await user.click(overlay)
    expect(
      screen.getByRole('dialog', { name: 'Копирование тара в папку' }),
    ).toBeInTheDocument()

    // Ответ приходит — диалог закрывается штатно, операция в строке
    if (finishCopy === null) throw new Error('copy promise unresolved')
    const resolveCopy: (op: Operation) => void = finishCopy
    resolveCopy(copyOp)
    await waitFor(() =>
      expect(
        screen.queryByRole('dialog', { name: 'Копирование тара в папку' }),
      ).not.toBeInTheDocument(),
    )
    expect(
      await screen.findByRole('link', {
        name: `Копирую ${TAR_NAME} в папку`,
      }),
    ).toHaveAttribute('href', '/operations/op-copy-slow')
  })

  it('прочая ошибка копирования — карточка с кодом ядра', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'systemStatus').mockResolvedValue(status(false))
    vi.spyOn(api, 'listTars').mockResolvedValue([TAR_FULL])
    mockBrowse()
    vi.spyOn(api, 'copyTar').mockRejectedValue(
      new ApiError(
        409,
        errorBody('tar.destination_invalid', {
          path: 'C:/dist',
          reason: 'not_dir',
        }),
      ),
    )
    renderSection()

    await openCopyDialog(user)
    await chooseDistFolder(user)
    const reopened = await screen.findByRole('dialog', {
      name: 'Копирование тара в папку',
    })
    await user.click(
      within(reopened).getByRole('button', { name: 'Копировать' }),
    )

    expect(
      await within(reopened).findByText('Скопировать тар не удалось'),
    ).toBeInTheDocument()
    expect(
      within(reopened).getByText(/Папка назначения «C:\/dist» не подходит/),
    ).toBeInTheDocument()
    expect(
      within(reopened).queryByRole('button', { name: 'Всё равно копировать' }),
    ).not.toBeInTheDocument()
  })
})
