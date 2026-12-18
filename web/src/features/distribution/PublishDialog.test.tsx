// Тесты диалога публикации релиза на GitHub (T-3.5.2, FR-DST-05): статус
// GitHub CLI (нет gh, нет входа), выбор нескольких таров, тег по умолчанию,
// поля релиза, операция с прогрессом, карточка release.asset_mismatch и
// перезапись существующего тега с вводом тега для подтверждения.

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
import { api } from '@/shared/api'
import type { Operation, SystemStatus, TarView } from '@/shared/api/contracts'

import { TarsSection } from './TarsSection'

const TAR_DOTNET = 'dotnet10-1.0.0.tar'
const TAR_OPENCODE = 'opencode-0.1.0.tar'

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

function tar(name: string, image: string): TarView {
  return {
    name,
    size: 2048,
    createdAt: '2026-12-16T09:30:00.000Z',
    sha256: 'a'.repeat(64),
    passport: null,
    template: null,
    image,
  }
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
    object: TAR_DOTNET,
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

async function openPublishDialog(
  user: ReturnType<typeof userEvent.setup>,
): Promise<HTMLElement> {
  const row = await waitFor(() => {
    const found = document.querySelector<HTMLElement>(
      `[data-tar-name="${TAR_DOTNET}"]`,
    )
    if (!found) throw new Error('no tar row')
    return found
  })
  await user.click(
    within(row).getByRole('button', { name: 'Опубликовать на GitHub…' }),
  )
  return screen.findByRole('dialog', {
    name: 'Публикация релиза на GitHub',
  })
}

afterEach(async () => {
  vi.restoreAllMocks()
  await i18n.changeLanguage('ru')
})

describe('Публикация релиза на GitHub (T-3.5.2)', () => {
  it('нет gh — пояснение с командой установки; нет входа — пояснение и повторная проверка', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'systemStatus').mockResolvedValue(status(false))
    vi.spyOn(api, 'listTars').mockResolvedValue([
      tar(TAR_DOTNET, 'dotnet10'),
      tar(TAR_OPENCODE, 'opencode'),
    ])
    const releaseStatus = vi
      .spyOn(api, 'releaseStatus')
      .mockResolvedValueOnce({
        available: false,
        loggedIn: false,
        account: null,
      })
      .mockResolvedValueOnce({
        available: true,
        loggedIn: false,
        account: null,
      })
    renderSection()

    const dialog = await openPublishDialog(user)
    expect(
      await within(dialog).findByText('GitHub CLI (gh) не установлен'),
    ).toBeInTheDocument()
    expect(
      within(dialog).getByText(/winget install --id GitHub\.cli/),
    ).toBeInTheDocument()
    expect(
      within(dialog).getByRole('button', { name: 'Опубликовать' }),
    ).toBeDisabled()

    await user.click(
      within(dialog).getByRole('button', { name: 'Проверить снова' }),
    )
    await waitFor(() => expect(releaseStatus).toHaveBeenCalledTimes(2))
    expect(
      await within(dialog).findByText('Вход в GitHub не выполнен'),
    ).toBeInTheDocument()
    expect(within(dialog).getByText(/gh auth login/)).toBeInTheDocument()
  })

  it('несколько таров, тег по умолчанию, поля релиза, операция с прогрессом', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'systemStatus').mockResolvedValue(status(false))
    vi.spyOn(api, 'listTars').mockResolvedValue([
      tar(TAR_DOTNET, 'dotnet10'),
      tar(TAR_OPENCODE, 'opencode'),
    ])
    vi.spyOn(api, 'releaseStatus').mockResolvedValue({
      available: true,
      loggedIn: true,
      account: 'octocat',
    })
    const publishOp = operation('op-pub-1')
    publishOp.progress = { done: 1024, total: 4096, unit: 'bytes', rate: 2048 }
    const publishTars = vi
      .spyOn(api, 'publishTars')
      .mockResolvedValue(publishOp)
    vi.spyOn(api, 'getOperation').mockResolvedValue(publishOp)
    renderSection()

    const dialog = await openPublishDialog(user)
    expect(
      await within(dialog).findByText('Вход выполнен: octocat'),
    ).toBeInTheDocument()
    const dotnet = within(dialog).getByRole('checkbox', { name: TAR_DOTNET })
    const opencode = within(dialog).getByRole('checkbox', {
      name: TAR_OPENCODE,
    })
    expect(dotnet).toBeChecked()
    expect(opencode).not.toBeChecked()
    expect(within(dialog).getByLabelText('Тег')).toHaveValue('vdotnet10-1.0.0')
    const submit = within(dialog).getByRole('button', {
      name: 'Опубликовать',
    })
    expect(submit).toBeDisabled()

    await user.click(opencode)
    expect(opencode).toBeChecked()
    await user.type(
      within(dialog).getByLabelText('Репозиторий'),
      'owner/sbx-images',
    )
    await user.type(within(dialog).getByLabelText('Название'), 'Release 1')
    await user.type(within(dialog).getByLabelText('Заметки'), 'Notes')
    expect(submit).toBeEnabled()
    await user.click(submit)

    await waitFor(() => {
      expect(publishTars).toHaveBeenCalledWith({
        names: [TAR_DOTNET, TAR_OPENCODE],
        repository: 'owner/sbx-images',
        tag: 'vdotnet10-1.0.0',
        title: 'Release 1',
        notes: 'Notes',
        replace: false,
      })
    })
    const link = await screen.findByRole('link', {
      name: `Публикую ${TAR_DOTNET}, ${TAR_OPENCODE} на GitHub`,
    })
    expect(link).toHaveAttribute('href', '/operations/op-pub-1')
    expect(await screen.findByText(/1\s*КБ из 4\s*КБ/)).toBeInTheDocument()
  })

  it('существующий тег: блок «Перезаписать релиз», ввод тега и повтор с replace', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'systemStatus').mockResolvedValue(status(false))
    vi.spyOn(api, 'listTars').mockResolvedValue([tar(TAR_DOTNET, 'dotnet10')])
    vi.spyOn(api, 'releaseStatus').mockResolvedValue({
      available: true,
      loggedIn: true,
      account: 'octocat',
    })
    const failed = operation('op-pub-fail', 'failed', {
      code: 'release.tag_exists',
      params: { tag: 'vdotnet10-1.0.0' },
      technical: 'tag exists',
      details: [],
      hints: [],
      output: '',
    })
    const succeeded = operation('op-pub-ok')
    const publishTars = vi
      .spyOn(api, 'publishTars')
      .mockResolvedValueOnce(failed)
      .mockResolvedValueOnce(succeeded)
    vi.spyOn(api, 'getOperation').mockImplementation(async (id) =>
      id === failed.id ? failed : succeeded,
    )
    renderSection()

    const dialog = await openPublishDialog(user)
    await within(dialog).findByText('Вход выполнен: octocat')
    await user.type(within(dialog).getByLabelText('Репозиторий'), 'owner/repo')
    await user.click(
      within(dialog).getByRole('button', { name: 'Опубликовать' }),
    )
    await waitFor(() => {
      expect(publishTars).toHaveBeenCalledWith({
        names: [TAR_DOTNET],
        repository: 'owner/repo',
        tag: 'vdotnet10-1.0.0',
        title: '',
        notes: '',
        replace: false,
      })
    })

    // Операция упала с существующим тегом — карточка и кнопка перезаписи
    expect(
      await screen.findByText(/Релиз с тегом vdotnet10-1\.0\.0 уже существует/),
    ).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Перезаписать релиз' }))

    const overwrite = await screen.findByRole('dialog', {
      name: 'Публикация релиза на GitHub',
    })
    expect(
      await within(overwrite).findByRole('heading', {
        name: 'Перезаписать релиз',
      }),
    ).toBeInTheDocument()
    expect(
      within(overwrite).getByText(
        'Существующий релиз с тегом vdotnet10-1.0.0 будет удалён вместе со всеми его ресурсами, после чего создан новый релиз.',
      ),
    ).toBeInTheDocument()
    const confirmButton = within(overwrite).getByRole('button', {
      name: 'Перезаписать и опубликовать',
    })
    expect(confirmButton).toBeDisabled()
    const confirmInput = within(overwrite).getByLabelText(
      'Тег для подтверждения',
    )
    await user.type(confirmInput, 'vother')
    expect(confirmButton).toBeDisabled()
    await user.clear(confirmInput)
    await user.type(confirmInput, 'vdotnet10-1.0.0')
    expect(confirmButton).toBeEnabled()
    await user.click(confirmButton)

    await waitFor(() => {
      expect(publishTars).toHaveBeenLastCalledWith({
        names: [TAR_DOTNET],
        repository: 'owner/repo',
        tag: 'vdotnet10-1.0.0',
        title: '',
        notes: '',
        replace: true,
        confirmedTag: 'vdotnet10-1.0.0',
      })
    })
    const link = await screen.findByRole('link', {
      name: `Публикую ${TAR_DOTNET} на GitHub`,
    })
    expect(link).toHaveAttribute('href', '/operations/op-pub-ok')
  })

  it('ошибка release.asset_mismatch в операции — карточка с ресурсом', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'systemStatus').mockResolvedValue(status(false))
    vi.spyOn(api, 'listTars').mockResolvedValue([tar(TAR_DOTNET, 'dotnet10')])
    vi.spyOn(api, 'releaseStatus').mockResolvedValue({
      available: true,
      loggedIn: true,
      account: 'octocat',
    })
    const failed = operation('op-pub-mismatch', 'failed', {
      code: 'release.asset_mismatch',
      params: { name: TAR_DOTNET },
      technical: 'asset mismatch',
      details: [],
      hints: [],
      output: '',
    })
    vi.spyOn(api, 'publishTars').mockResolvedValue(failed)
    vi.spyOn(api, 'getOperation').mockResolvedValue(failed)
    renderSection()

    const dialog = await openPublishDialog(user)
    await within(dialog).findByText('Вход выполнен: octocat')
    await user.type(within(dialog).getByLabelText('Репозиторий'), 'owner/repo')
    await user.click(
      within(dialog).getByRole('button', { name: 'Опубликовать' }),
    )

    expect(await screen.findByText('Операция не выполнена')).toBeInTheDocument()
    expect(
      screen.getByText(
        /Загруженный ресурс dotnet10-1\.0\.0\.tar не совпал с таром/,
      ),
    ).toBeInTheDocument()
  })
})
