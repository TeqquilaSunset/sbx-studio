// Тесты блока «Запуски» на обзоре (SC-01, T-2.1.16): компактные карточки,
// адрес и кнопки по состоянию, запуск панелью, остановка и скрытие блока
// при пустом списке профилей.

import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { RouterProvider, createMemoryHistory } from '@tanstack/react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'

import '@/app/i18n-namespaces'
import { i18n } from '@/app/i18n'
import { createAppRouter } from '@/app/router'
import { api } from '@/shared/api'
import type { Operation, ProfileView } from '@/shared/api/contracts'
import { resetMockSettings } from '@/shared/api/mock/mock-api'

function renderOverview() {
  const history = createMemoryHistory({ initialEntries: ['/'] })
  const router = createAppRouter(history)
  render(<RouterProvider router={router} />)
  return router
}

function failedOperation(): Operation {
  return {
    id: 'op-stop',
    type: 'sandbox.stop',
    status: 'succeeded',
    title: { code: 'op.sandbox.stop', params: { name: 'demo-opencode' } },
    object: 'demo-opencode',
    queueClass: 'sandbox:demo-opencode',
    createdAt: '2026-12-16T10:00:00.000Z',
    startedAt: '2026-12-16T10:00:00.000Z',
    finishedAt: '2026-12-16T10:00:01.000Z',
    steps: [],
    progress: null,
    cancellable: false,
    logSize: 0,
    logLines: 0,
    error: null,
  }
}

async function views(): Promise<ProfileView[]> {
  const base = await api.readProfile('demo-opencode')
  const running: ProfileView = {
    profile: {
      ...base.profile,
      id: 'running-profile',
      title: 'Running profile',
      sandbox: {
        name: 'running-sbx',
        mode: base.profile.sandbox?.mode ?? 'server',
        workspaces: base.profile.sandbox?.workspaces ?? {
          primary: null,
          additional: [],
        },
        resources: base.profile.sandbox?.resources ?? {
          cpus: null,
          memory: null,
        },
        env: base.profile.sandbox?.env ?? {},
        ports: base.profile.sandbox?.ports ?? [],
        skills: base.profile.sandbox?.skills ?? null,
        clone: base.profile.sandbox?.clone ?? false,
        ephemeral: base.profile.sandbox?.ephemeral ?? false,
      },
    },
    sandbox: { name: 'running-sbx', state: 'running', agent: 'opencode' },
    address: 'http://127.0.0.1:4096',
  }
  return [base, running]
}

afterEach(async () => {
  await i18n.changeLanguage('ru')
  resetMockSettings()
  vi.restoreAllMocks()
})

describe('RunsOverviewSection', () => {
  it('показывает карточки с состоянием, адресом и действиями по состоянию', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'listProfiles').mockResolvedValue({
      profiles: await views(),
      unreadableFiles: [],
    })
    const stop = vi
      .spyOn(api, 'stopSandbox')
      .mockResolvedValue(failedOperation())
    vi.spyOn(api, 'listSandboxes').mockResolvedValue([])
    renderOverview()

    const section = await screen.findByTestId('overview-runs')
    const cards = within(section).getAllByTestId('overview-profile')
    expect(cards).toHaveLength(2)
    const notCreated = cards[0] as HTMLElement
    const running = cards[1] as HTMLElement

    expect(within(notCreated).getByText('не создана')).toBeInTheDocument()
    expect(
      within(notCreated).getByRole('button', { name: 'Запустить' }),
    ).toBeInTheDocument()
    expect(
      within(notCreated).queryByRole('button', { name: 'Остановить' }),
    ).not.toBeInTheDocument()

    expect(within(running).getByText('работает')).toBeInTheDocument()
    expect(
      within(running).getByRole('link', { name: 'http://127.0.0.1:4096' }),
    ).toHaveAttribute('href', 'http://127.0.0.1:4096')
    expect(
      within(running).getByRole('link', { name: 'Открыть клиента' }),
    ).toHaveAttribute('target', '_blank')
    await user.click(
      within(running).getByRole('button', { name: 'Остановить' }),
    )
    await waitFor(() => expect(stop).toHaveBeenCalledWith('running-sbx'))
  })

  it('запуск с карточки открывает панель прогресса', async () => {
    const user = userEvent.setup()
    const base = await api.readProfile('demo-opencode')
    vi.spyOn(api, 'listProfiles').mockResolvedValue({
      profiles: [base],
      unreadableFiles: [],
    })
    const launch = vi.spyOn(api, 'launchProfile').mockResolvedValue({
      ...failedOperation(),
      id: 'op-launch',
      type: 'profile.launch',
      status: 'succeeded',
      title: {
        code: 'op.profile.launch',
        params: { id: 'demo-opencode', title: 'OpenCode' },
      },
      steps: [
        {
          id: 'done',
          title: { code: 'step.launch.done', params: {} },
          status: 'succeeded',
          detail: {
            address: 'http://127.0.0.1:4096',
            sandbox: 'demo-opencode',
            protected: true,
          },
          startedAt: '2026-12-16T10:00:00.000Z',
          finishedAt: '2026-12-16T10:00:00.000Z',
        },
      ],
    })
    renderOverview()

    const section = await screen.findByTestId('overview-runs')
    await user.click(within(section).getByRole('button', { name: 'Запустить' }))
    expect(launch).toHaveBeenCalledWith('demo-opencode')
    expect(
      await screen.findByRole('dialog', { name: 'Запуск: OpenCode' }),
    ).toBeInTheDocument()
  })

  it('профилей нет — блок не показывается', async () => {
    const list = vi.spyOn(api, 'listProfiles').mockResolvedValue({
      profiles: [],
      unreadableFiles: [],
    })
    renderOverview()
    await waitFor(() => expect(list).toHaveBeenCalled())
    await screen.findByTestId('sandboxes-table')
    expect(screen.queryByTestId('overview-runs')).not.toBeInTheDocument()
  })
})
