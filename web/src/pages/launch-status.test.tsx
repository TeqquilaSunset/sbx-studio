// Страница хода запуска в окне прогресса оболочки (FR-PRF-09, T-3.13.79):
// без каркаса, шаги операции, успех с кнопками «Открыть sbx-studio» и
// «Закрыть», самозакрытие через 5 секунд без действий, неудача с причиной и
// «Открыть журнал операций».

import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { RouterProvider, createMemoryHistory } from '@tanstack/react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'

import '@/app/i18n-namespaces'
import { i18n } from '@/app/i18n'
import { createAppRouter } from '@/app/router'
import { api } from '@/shared/api'
import type {
  ErrorBody,
  Operation,
  OperationStep,
  Profile,
  ProfileView,
} from '@/shared/api/contracts'

const STEP_IDS = ['check', 'template', 'sandbox', 'done'] as const

function step(
  id: string,
  status: OperationStep['status'],
  detail?: OperationStep['detail'],
): OperationStep {
  return {
    id,
    title: { code: `step.launch.${id}`, params: {} },
    status,
    detail: detail ?? {},
    startedAt: '2026-12-16T10:00:00.000Z',
    finishedAt: status === 'pending' ? null : '2026-12-16T10:00:01.000Z',
  }
}

function operation(overrides: Partial<Operation> = {}): Operation {
  return {
    id: 'op-launch-1',
    type: 'profile.launch',
    status: 'running',
    title: {
      code: 'op.profile.launch',
      params: { id: 'demo', title: 'OpenCode' },
    },
    object: 'demo',
    queueClass: 'sandbox:demo',
    createdAt: '2026-12-16T10:00:00.000Z',
    startedAt: '2026-12-16T10:00:00.000Z',
    finishedAt: null,
    steps: STEP_IDS.map((id) => step(id, 'pending')),
    progress: null,
    cancellable: true,
    logSize: 0,
    logLines: 0,
    error: null,
    ...overrides,
  }
}

const PROFILE: Profile = {
  schema: 1,
  id: 'demo',
  title: 'OpenCode',
  library: 'lib-1',
  image: 'opencode',
  imageVersion: null,
  sandbox: {
    name: 'demo-opencode',
    mode: 'server',
    workspaces: { primary: 'C:/work/demo', additional: [] },
    resources: { cpus: null, memory: null },
    env: {},
    ports: [],
    skills: null,
    clone: false,
    ephemeral: false,
  },
  provider: null,
  launch: {
    buildIfMissing: true,
    openClient: 'browser',
    desktopApp: null,
    workspaceLink: true,
  },
  server: { port: 4096 },
  autostart: false,
}

const VIEW: ProfileView = { profile: PROFILE, sandbox: null, address: null }

function renderPage(
  path = '/launch-status?profile=demo&operation=op-launch-1',
) {
  const history = createMemoryHistory({ initialEntries: [path] })
  const router = createAppRouter(history)
  return render(<RouterProvider router={router} />)
}

function installBridge() {
  const bridge = {
    version: '0.2.0',
    platform: 'win32',
    electronVersion: '45.0.0',
    selectDirectory: vi.fn(),
    showMainWindow: vi.fn(),
    openOperationLog: vi.fn(),
  }
  Object.defineProperty(window, 'sbxDesktop', {
    value: bridge,
    configurable: true,
  })
  return bridge
}

afterEach(async () => {
  await i18n.changeLanguage('ru')
  document.title = 'sbx-studio'
  delete window.sbxDesktop
  vi.restoreAllMocks()
})

describe('LaunchStatusPage (T-3.13.79)', () => {
  it('без каркаса: ход операции и отмена идущего запуска', async () => {
    const user = userEvent.setup()
    const running = operation({
      steps: [
        step('check', 'succeeded', { template: true, tar: false }),
        step('template', 'skipped'),
        step('sandbox', 'running'),
        step('done', 'pending'),
      ],
    })
    vi.spyOn(api, 'getOperation').mockResolvedValue(running)
    vi.spyOn(api, 'readProfile').mockResolvedValue(VIEW)
    const cancelling = operation({ status: 'cancelling', cancellable: false })
    const cancel = vi
      .spyOn(api, 'cancelOperation')
      .mockResolvedValue(cancelling)

    renderPage()

    const panel = await screen.findByRole('region', {
      name: 'Запуск: OpenCode',
    })
    expect(screen.queryByRole('navigation')).not.toBeInTheDocument()
    expect(
      within(panel).getByText('Пропущено: шаблон уже в хранилище'),
    ).toBeInTheDocument()
    expect(document.title).toBe('Запуск sbx-studio')

    await user.click(within(panel).getByRole('button', { name: 'Отменить' }))
    expect(cancel).toHaveBeenCalledWith('op-launch-1')
  })

  it('успех: «Запущено», кнопки «Открыть sbx-studio» и «Закрыть», самозакрытие через 5 с', async () => {
    const bridge = installBridge()
    const closeSpy = vi.spyOn(window, 'close').mockImplementation(() => {})
    const succeeded = operation({
      status: 'succeeded',
      cancellable: false,
      finishedAt: '2026-12-16T10:00:03.000Z',
      steps: STEP_IDS.map((id) => step(id, 'succeeded')),
    })
    vi.spyOn(api, 'getOperation').mockResolvedValue(succeeded)
    vi.spyOn(api, 'readProfile').mockResolvedValue(VIEW)

    const realSetTimeout = globalThis.setTimeout
    let autoClose: (() => void) | null = null
    vi.spyOn(globalThis, 'setTimeout').mockImplementation(((
      handler: TimerHandler,
      delay?: number,
      ...args: unknown[]
    ) => {
      if (delay === 5_000 && typeof handler === 'function') {
        autoClose = () => {
          handler(...args)
        }
        return 0 as unknown as ReturnType<typeof setTimeout>
      }
      return realSetTimeout(handler, delay, ...args)
    }) as typeof setTimeout)

    const user = userEvent.setup()
    renderPage()

    expect(await screen.findByText('Запущено')).toBeInTheDocument()
    const open = screen.getByRole('button', { name: 'Открыть sbx-studio' })
    const close = screen.getByRole('button', { name: 'Закрыть' })
    await user.click(open)
    expect(bridge.showMainWindow).toHaveBeenCalledTimes(1)
    expect(closeSpy).toHaveBeenCalledTimes(1)
    await user.click(close)
    expect(closeSpy).toHaveBeenCalledTimes(2)
    // Кнопки нажали — самозакрытие отменено.
    expect(autoClose).not.toBeNull()
    expect(closeSpy).toHaveBeenCalledTimes(2)
  })

  it('успех без действий: окно закрывается само через 5 секунд', async () => {
    installBridge()
    const closeSpy = vi.spyOn(window, 'close').mockImplementation(() => {})
    const succeeded = operation({
      status: 'succeeded',
      cancellable: false,
      finishedAt: '2026-12-16T10:00:03.000Z',
    })
    vi.spyOn(api, 'getOperation').mockResolvedValue(succeeded)
    vi.spyOn(api, 'readProfile').mockResolvedValue(VIEW)

    const realSetTimeout = globalThis.setTimeout
    let autoClose: (() => void) | null = null
    vi.spyOn(globalThis, 'setTimeout').mockImplementation(((
      handler: TimerHandler,
      delay?: number,
      ...args: unknown[]
    ) => {
      if (delay === 5_000 && typeof handler === 'function') {
        autoClose = () => {
          handler(...args)
        }
        return 0 as unknown as ReturnType<typeof setTimeout>
      }
      return realSetTimeout(handler, delay, ...args)
    }) as typeof setTimeout)

    renderPage()
    expect(await screen.findByText('Запущено')).toBeInTheDocument()
    await waitFor(() => expect(autoClose).not.toBeNull())
    act(() => {
      autoClose?.()
    })
    expect(closeSpy).toHaveBeenCalledTimes(1)
  })

  it('неудача: причина карточкой и «Открыть журнал операций», окно остаётся открытым', async () => {
    const bridge = installBridge()
    const user = userEvent.setup()
    const error: ErrorBody = {
      code: 'launch.folder_not_found',
      params: { path: 'C:/work/proj' },
      technical: 'folder not found',
      details: [],
      hints: [],
      output: '',
    }
    const failed = operation({
      status: 'failed',
      cancellable: false,
      finishedAt: '2026-12-16T10:00:01.000Z',
      error,
      steps: [step('check', 'failed', { path: 'C:/work/proj' })],
    })
    vi.spyOn(api, 'getOperation').mockResolvedValue(failed)
    vi.spyOn(api, 'readProfile').mockResolvedValue(VIEW)

    renderPage()

    expect(await screen.findByText('Запуск не выполнен')).toBeInTheDocument()
    expect(
      screen.getByText('Рабочая папка профиля не найдена: C:/work/proj'),
    ).toBeInTheDocument()
    await user.click(
      screen.getByRole('button', { name: 'Открыть журнал операций' }),
    )
    expect(bridge.openOperationLog).toHaveBeenCalledWith('op-launch-1')
    expect(bridge.showMainWindow).not.toHaveBeenCalled()
  })

  it('без профиля или операции в адресе — понятное сообщение', async () => {
    renderPage('/launch-status')
    expect(
      await screen.findByText('В адресе нет профиля или операции запуска'),
    ).toBeInTheDocument()
  })

  it('нужен ключ: панель в окне, запись ключа, повторный запуск и проверка', async () => {
    installBridge()
    const user = userEvent.setup()
    const keyError: ErrorBody = {
      code: 'provider.key_missing',
      params: { provider: 'corp', env: 'CORP_API_KEY' },
      technical: 'no secret',
      details: [],
      hints: ['provider.hint.add_key'],
      output: '',
    }
    const failed = operation({
      status: 'failed',
      cancellable: false,
      finishedAt: '2026-12-16T10:00:01.000Z',
      error: keyError,
      steps: [
        step('check', 'failed', { provider: 'corp', env: 'CORP_API_KEY' }),
      ],
    })
    const relaunched = operation({
      id: 'op-launch-2',
      status: 'succeeded',
      cancellable: false,
      finishedAt: '2026-12-16T10:00:04.000Z',
      steps: [
        step('check', 'succeeded'),
        step('sandbox', 'succeeded'),
        step('done', 'succeeded', { sandbox: 'demo-opencode' }),
      ],
    })
    vi.spyOn(api, 'getOperation').mockImplementation(async (id) =>
      id === 'op-launch-2' ? relaunched : failed,
    )
    vi.spyOn(api, 'readProfile').mockResolvedValue(VIEW)
    const launch = vi.spyOn(api, 'launchProfile').mockResolvedValue(relaunched)
    vi.spyOn(api, 'listProviders').mockResolvedValue([
      {
        name: 'corp',
        title: 'Corp Provider',
        endpoint: 'https://corp.example.test/v1',
        local: false,
        secretEnv: 'CORP_API_KEY',
        keyPresent: false,
        defaultModel: null,
        models: [],
        images: [],
        certificates: [],
      },
    ])
    vi.spyOn(api, 'readProvider').mockResolvedValue({
      document: {
        schema: 1,
        title: 'Corp Provider',
        endpoint: 'https://corp.example.test/v1',
        auth: { secret: { host: 'corp.example.test', env: 'CORP_API_KEY' } },
      },
      hash: 'h-provider',
      modifiedAt: '2026-12-16T10:00:00.000Z',
    })
    const setSecret = vi
      .spyOn(api, 'setSecret')
      .mockResolvedValue(operation({ id: 'op-secret', status: 'succeeded' }))
    const checkKey = vi.spyOn(api, 'checkKey').mockResolvedValue(
      operation({
        id: 'op-check',
        status: 'succeeded',
        steps: [step('verdict', 'succeeded', { verdict: 'ok', httpCode: 200 })],
      }),
    )

    renderPage()
    expect(await screen.findByTestId('key-needed-panel')).toBeInTheDocument()
    const input = await screen.findByLabelText('Значение ключа')
    await user.type(input, 'key-marker')
    await user.click(
      screen.getByRole('button', { name: 'Записать и запустить' }),
    )

    await waitFor(() => expect(setSecret).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(launch).toHaveBeenCalledWith('demo'))
    await waitFor(() =>
      expect(checkKey).toHaveBeenCalledWith('demo-opencode', {
        provider: 'corp',
      }),
    )
    expect(await screen.findByTestId('key-needed-verdict')).toHaveTextContent(
      'Ключ работает',
    )
  })
})
