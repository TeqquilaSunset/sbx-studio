// Тесты диалога переключения профиля на новую версию выпуска (T-3.14.10,
// FR-REG-17, FR-SBX-17): последствия для песочницы, предупреждение о данных
// агента по документу образа, вызов операции и автозапуск после пересоздания.

import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, describe, expect, it, vi } from 'vitest'

import '@/app/i18n-namespaces'
import { i18n } from '@/app/i18n'
import { ApiError, api } from '@/shared/api'
import type {
  DocumentEnvelope,
  Operation,
  OperationStep,
  Profile,
  ProfileView,
} from '@/shared/api/contracts'

import { LaunchContext, type LaunchController } from './launch-context'
import {
  SwitchReleaseDialog,
  type SwitchReleaseTarget,
} from './SwitchReleaseDialog'

const AGENT_VOLUME_PATH = '/home/agent/.local/share/opencode'

function profile(
  overrides: Partial<Profile> = {},
  sandbox: ProfileView['sandbox'] = null,
): ProfileView {
  return {
    profile: {
      schema: 1,
      id: 'demo',
      title: 'Мой профиль',
      image: 'dotnet10',
      imageVersion: '1.0.0',
      autostart: false,
      sandbox: {
        name: 'dotnet-1',
        mode: 'server',
        workspaces: { primary: null, additional: [] },
        resources: { cpus: null, memory: null },
        env: {},
        ports: [],
        skills: null,
        clone: false,
        ephemeral: false,
      },
      ...overrides,
    },
    sandbox,
    address: null,
  }
}

function step(
  id: string,
  status: OperationStep['status'],
  detail: Record<string, unknown> = {},
): OperationStep {
  return {
    id,
    title: { code: `step.switch.${id}`, params: {} },
    status,
    detail,
    startedAt: '2026-12-16T10:00:00.000Z',
    finishedAt:
      status === 'running' || status === 'pending'
        ? null
        : '2026-12-16T10:00:01.000Z',
  }
}

function switchOperation(
  id: string,
  sandboxRemoved: boolean,
  overrides: Partial<Operation> = {},
): Operation {
  return {
    id,
    type: 'profile.switch_release',
    status: 'succeeded',
    title: { code: 'op.profile.switch_release', params: {} },
    object: 'dotnet-1',
    queueClass: 'sandbox:dotnet-1',
    createdAt: '2026-12-16T10:00:00.000Z',
    startedAt: '2026-12-16T10:00:00.000Z',
    finishedAt: '2026-12-16T10:00:01.000Z',
    steps: [
      step('profile', 'succeeded', { id: 'demo', version: '2.0.0' }),
      sandboxRemoved
        ? step('sandbox', 'succeeded', { sandbox: 'dotnet-1', removed: true })
        : step('sandbox', 'skipped', { sandbox: 'dotnet-1', reason: 'absent' }),
    ],
    progress: null,
    cancellable: false,
    logSize: 0,
    logLines: 0,
    error: null,
    ...overrides,
  }
}

function imageDoc(volumes: unknown[]): DocumentEnvelope {
  return {
    document: { schema: 1, title: 'Dotnet', version: '2.0.0', volumes },
    hash: 'h-image',
    modifiedAt: '2026-12-16T10:00:00.000Z',
  }
}

function fakeLaunch(): LaunchController {
  return {
    current: null,
    profile: null,
    active: false,
    busyId: null,
    launch: vi.fn().mockResolvedValue(undefined),
    relaunch: vi.fn(),
    retry: vi.fn(),
    cancel: vi.fn(),
    close: vi.fn(),
  } as unknown as LaunchController
}

function renderDialog(
  targets: SwitchReleaseTarget[],
  options: {
    onClose?: () => void
    launch?: LaunchController
  } = {},
) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: 60_000 } },
  })
  const onClose = options.onClose ?? vi.fn()
  const launch = options.launch ?? fakeLaunch()
  render(
    <QueryClientProvider client={client}>
      <LaunchContext.Provider value={launch}>
        <SwitchReleaseDialog open targets={targets} onClose={onClose} />
      </LaunchContext.Provider>
    </QueryClientProvider>,
  )
  return { client, onClose, launch }
}

afterEach(async () => {
  vi.restoreAllMocks()
  await i18n.changeLanguage('ru')
})

describe('SwitchReleaseDialog', () => {
  it('без тома данных агента предупреждает о потере и называет пересоздание песочницы', async () => {
    vi.spyOn(api, 'readImage').mockResolvedValue(imageDoc([]))
    const view = profile(
      {},
      { name: 'dotnet-1', state: 'running', agent: 'opencode' },
    )
    renderDialog([{ profile: view, version: '2.0.0' }])

    expect(
      await screen.findByRole('dialog', {
        name: 'Переключить профиль «Мой профиль»?',
      }),
    ).toBeInTheDocument()
    expect(
      screen.getByText(
        'Песочница «dotnet-1» будет удалена и пересоздана на новой версии.',
      ),
    ).toBeInTheDocument()
    expect(
      await screen.findByTestId('switch-agent-data-lost'),
    ).toHaveTextContent(
      'История и настройки агента в песочнице будут потеряны: образ не объявляет том данных агента.',
    )
    expect(screen.queryByTestId('switch-agent-data-kept')).toBeNull()
  })

  it('том данных агента в образе показывает сохранение; без песочницы — изменение версии', async () => {
    vi.spyOn(api, 'readImage').mockResolvedValue(
      imageDoc([{ path: AGENT_VOLUME_PATH, size: '2g' }]),
    )
    renderDialog([{ profile: profile(), version: '2.0.0' }])

    expect(
      await screen.findByTestId('switch-agent-data-kept'),
    ).toHaveTextContent(
      'Данные агента сохраняются: в образе объявлен том данных агента.',
    )
    expect(
      screen.getByText(
        'Версия профиля будет изменена; песочница создастся при следующем запуске.',
      ),
    ).toBeInTheDocument()
    expect(screen.queryByTestId('switch-agent-data-lost')).toBeNull()
  })

  it('ошибка чтения образа считается отсутствием тома данных агента', async () => {
    vi.spyOn(api, 'readImage').mockRejectedValue(
      new ApiError(404, {
        code: 'render.image_not_found',
        params: { name: 'dotnet10' },
        technical: 'not found',
        details: [],
        hints: [],
        output: '',
      }),
    )
    renderDialog([{ profile: profile(), version: '2.0.0' }])

    expect(
      await screen.findByTestId('switch-agent-data-lost'),
    ).toBeInTheDocument()
  })

  it('подтверждение вызывает операцию и после пересоздания песочницы запускает профиль', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'readImage').mockResolvedValue(imageDoc([]))
    const operation = switchOperation('op-switch-1', true)
    const switchRelease = vi
      .spyOn(api, 'switchProfileRelease')
      .mockResolvedValue(operation)
    const launch = fakeLaunch()
    const onClose = vi.fn()
    const view = profile(
      {},
      { name: 'dotnet-1', state: 'running', agent: 'opencode' },
    )
    renderDialog([{ profile: view, version: '2.0.0' }], { launch, onClose })

    await user.click(await screen.findByRole('button', { name: 'Переключить' }))

    await waitFor(() =>
      expect(switchRelease).toHaveBeenCalledWith('demo', { version: '2.0.0' }),
    )
    await waitFor(() => expect(onClose).toHaveBeenCalled())
    expect(launch.launch).toHaveBeenCalledWith(view.profile)
  })

  it('без песочницы после переключения показывает итог и не запускает профиль', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'readImage').mockResolvedValue(imageDoc([]))
    vi.spyOn(api, 'switchProfileRelease').mockResolvedValue(
      switchOperation('op-switch-2', false),
    )
    const launch = fakeLaunch()
    renderDialog([{ profile: profile(), version: '2.0.0' }], { launch })

    await user.click(await screen.findByRole('button', { name: 'Переключить' }))

    expect(
      await screen.findByText(
        'Профиль «Мой профиль» переключён на версию 2.0.0',
      ),
    ).toBeInTheDocument()
    expect(launch.launch).not.toHaveBeenCalled()
  })

  it('ошибка подачи операции показывается карточкой', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'readImage').mockResolvedValue(imageDoc([]))
    vi.spyOn(api, 'switchProfileRelease').mockRejectedValue(
      new ApiError(400, {
        code: 'profile.version_same',
        params: { id: 'demo', version: '2.0.0' },
        technical: 'same version',
        details: [],
        hints: [],
        output: '',
      }),
    )
    renderDialog([{ profile: profile(), version: '2.0.0' }])

    await user.click(await screen.findByRole('button', { name: 'Переключить' }))

    expect(
      await screen.findByText('Профиль «demo» уже закреплён за версией 2.0.0'),
    ).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Переключить' })).toBeEnabled()
  })

  it('несколько профилей на версии — выбор профиля в диалоге', async () => {
    vi.spyOn(api, 'readImage').mockResolvedValue(imageDoc([]))
    const first = profile({ id: 'first', title: 'Первый' })
    const second = profile({ id: 'second', title: 'Второй' })
    renderDialog([
      { profile: first, version: '2.0.0' },
      { profile: second, version: '2.0.0' },
    ])

    const select = await screen.findByLabelText('Профиль')
    expect(select).toHaveValue('first')
    await userEvent.setup().selectOptions(select, 'second')
    expect(
      screen.getByRole('dialog', { name: 'Переключить профиль «Второй»?' }),
    ).toBeInTheDocument()
  })
})
