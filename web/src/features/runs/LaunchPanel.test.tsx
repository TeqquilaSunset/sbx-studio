// Тесты панели прогресса запуска: шаги и подробности, полоса ожидания,
// успех с адресом и буфером, сбой с причиной и действием, отмена, журнал,
// предупреждение о защите и пояснение про терминал.

import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, describe, expect, it, vi } from 'vitest'

import '@/app/i18n'
import '@/app/i18n-namespaces'
import { i18n } from '@/app/i18n'
import { ApiError, api, wireEvents } from '@/shared/api'
import type {
  ErrorBody,
  Operation,
  OperationStep,
  Profile,
} from '@/shared/api/contracts'
import { BridgeContext } from '@/shared/api/bridge-context'

import { LaunchProvider } from './LaunchProvider'
import { useLaunch } from './launch-context'

const STEP_IDS = [
  'check',
  'template',
  'sandbox',
  'link',
  'rules',
  'password',
  'server',
  'wait',
  'guard',
  'open',
  'done',
] as const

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

function Harness({ profile = PROFILE }: { profile?: Profile }) {
  const controller = useLaunch()
  return (
    <button
      type="button"
      onClick={() => {
        void controller.launch(profile)
      }}
    >
      Запустить тест
    </button>
  )
}

function renderHarness(profile: Profile = PROFILE) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  const bridge = wireEvents(api, queryClient)
  const view = render(
    <QueryClientProvider client={queryClient}>
      <BridgeContext.Provider value={bridge}>
        <LaunchProvider>
          <Harness profile={profile} />
        </LaunchProvider>
      </BridgeContext.Provider>
    </QueryClientProvider>,
  )
  return { ...view, queryClient, bridge }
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

describe('LaunchPanel', () => {
  it('успех: шаги с подробностями, адрес, копирование пароля и команды', async () => {
    const user = userEvent.setup()
    const clipboardWrite = mockClipboard()
    const succeeded = operation({
      status: 'succeeded',
      finishedAt: '2026-12-16T10:00:03.000Z',
      cancellable: false,
      steps: [
        step('check', 'succeeded', { template: true, tar: false }),
        step('template', 'skipped'),
        step('sandbox', 'succeeded', { existing: false, state: 'running' }),
        step('link', 'succeeded', { target: '/home/agent/ws' }),
        step('rules', 'succeeded', { added: 4, total: 4 }),
        step('password', 'succeeded', { source: 'keyring', generated: true }),
        step('server', 'succeeded', { port: 4096 }),
        step('wait', 'succeeded', { seconds: 0.03 }),
        step('guard', 'succeeded', { protected: true, passwordSet: true }),
        step('open', 'succeeded', { client: 'browser' }),
        step('done', 'succeeded', {
          address: 'http://127.0.0.1:4096',
          sandbox: 'demo-opencode',
          protected: true,
        }),
      ],
    })
    vi.spyOn(api, 'launchProfile').mockResolvedValue(succeeded)
    vi.spyOn(api, 'getOperation').mockResolvedValue(succeeded)
    vi.spyOn(api, 'showPassword').mockResolvedValue({
      value: 'secret-value',
      source: 'keyring',
    })
    renderHarness()

    await user.click(screen.getByRole('button', { name: 'Запустить тест' }))
    const dialog = await screen.findByRole('dialog', {
      name: 'Запуск: OpenCode',
    })
    expect(within(dialog).getByText('Правил: 4 из 4')).toBeInTheDocument()
    expect(
      within(dialog).getByText('Сервер ответил за 0,03 с'),
    ).toBeInTheDocument()
    expect(
      within(dialog).getByText('Пропущено: шаблон уже в хранилище'),
    ).toBeInTheDocument()
    const addressLink = within(dialog).getByRole('link', {
      name: 'http://127.0.0.1:4096',
    })
    expect(addressLink).toHaveAttribute('href', 'http://127.0.0.1:4096')
    expect(
      within(dialog).getByRole('link', { name: 'Открыть' }),
    ).toHaveAttribute('target', '_blank')
    expect(
      within(dialog).getByRole('button', { name: 'Копировать адрес' }),
    ).toBeInTheDocument()
    expect(
      within(dialog).getByRole('button', { name: 'Копировать пароль' }),
    ).toBeInTheDocument()
    expect(
      within(dialog).getByText('sbx run --name demo-opencode'),
    ).toBeInTheDocument()

    // Пароль автоматически копируется после успешного запуска (FR-CLI-01)
    await waitFor(() =>
      expect(clipboardWrite).toHaveBeenCalledWith('secret-value'),
    )
    expect(
      await within(dialog).findByText('Пароль скопирован в буфер'),
    ).toBeInTheDocument()

    await user.click(
      within(dialog).getByRole('button', {
        name: 'Копировать команду подключения',
      }),
    )
    await waitFor(() =>
      expect(clipboardWrite).toHaveBeenCalledWith(
        'sbx run --name demo-opencode',
      ),
    )
    expect(
      await within(dialog).findByText(
        'Команда подключения скопирована в буфер',
      ),
    ).toBeInTheDocument()

    const closeButtons = within(dialog).getAllByRole('button', {
      name: 'Закрыть',
    })
    await user.click(closeButtons[closeButtons.length - 1] as HTMLElement)
    expect(
      screen.queryByRole('dialog', { name: 'Запуск: OpenCode' }),
    ).not.toBeInTheDocument()
  })

  it('сбой: причина, действие и «Повторить» / «Закрыть»', async () => {
    const user = userEvent.setup()
    const error: ErrorBody = {
      code: 'launch.folder_not_found',
      params: { path: 'C:/work/proj' },
      technical: 'folder not found',
      details: [],
      hints: ['launch.hint.build'],
      output: '',
    }
    const failed = operation({
      status: 'failed',
      finishedAt: '2026-12-16T10:00:01.000Z',
      cancellable: false,
      error,
      steps: [
        step('check', 'failed', { path: 'C:/work/proj' }),
        ...STEP_IDS.slice(1).map((id) => step(id, 'pending')),
      ],
    })
    const launch = vi.spyOn(api, 'launchProfile').mockResolvedValue(failed)
    vi.spyOn(api, 'getOperation').mockResolvedValue(failed)
    renderHarness()

    await user.click(screen.getByRole('button', { name: 'Запустить тест' }))
    const dialog = await screen.findByRole('dialog', {
      name: 'Запуск: OpenCode',
    })
    expect(within(dialog).getByText('Запуск не выполнен')).toBeInTheDocument()
    expect(
      within(dialog).getByText(
        'Рабочая папка профиля не найдена: C:/work/proj',
      ),
    ).toBeInTheDocument()
    expect(
      within(dialog).getByText(
        'Соберите образ в разделе «Образы» — после сборки появится шаблон',
      ),
    ).toBeInTheDocument()
    expect(
      within(dialog).getByRole('button', { name: 'Повторить' }),
    ).toBeInTheDocument()
    expect(
      within(dialog).getByRole('button', { name: 'Закрыть' }),
    ).toBeInTheDocument()

    await user.click(within(dialog).getByRole('button', { name: 'Повторить' }))
    await waitFor(() => expect(launch).toHaveBeenCalledTimes(2))
  })

  it('отмена: кнопка вызывает отмену операции и показывает «Прерывается…»', async () => {
    const user = userEvent.setup()
    const running = operation({
      steps: [
        step('check', 'running'),
        ...STEP_IDS.slice(1).map((id) => step(id, 'pending')),
      ],
    })
    const cancelling = operation({
      status: 'cancelling',
      cancellable: false,
      steps: running.steps,
    })
    vi.spyOn(api, 'launchProfile').mockResolvedValue(running)
    vi.spyOn(api, 'getOperation').mockResolvedValue(running)
    const cancel = vi
      .spyOn(api, 'cancelOperation')
      .mockResolvedValue(cancelling)
    renderHarness()

    await user.click(screen.getByRole('button', { name: 'Запустить тест' }))
    const dialog = await screen.findByRole('dialog', {
      name: 'Запуск: OpenCode',
    })
    await user.click(within(dialog).getByRole('button', { name: 'Отменить' }))
    expect(cancel).toHaveBeenCalledWith('op-launch-1')
    expect(
      await within(dialog).findByRole('button', { name: /Прерывается/ }),
    ).toBeDisabled()
  })

  it('полоса прогресса шага ожидания и предупреждения защиты и терминала', async () => {
    const user = userEvent.setup()
    const running = operation({
      progress: { done: 3, total: 10, unit: 'tick' },
      steps: [
        step('check', 'succeeded', { template: true, tar: false }),
        step('template', 'skipped'),
        step('sandbox', 'succeeded', { existing: false, state: 'running' }),
        step('link', 'succeeded', { target: '/home/agent/ws' }),
        step('rules', 'succeeded', { added: 4, total: 4 }),
        step('password', 'succeeded', { source: 'memory', generated: false }),
        step('server', 'succeeded', { port: 4096 }),
        step('wait', 'running'),
        step('guard', 'pending'),
        step('open', 'pending'),
        step('done', 'pending'),
      ],
    })
    vi.spyOn(api, 'launchProfile').mockResolvedValue(running)
    vi.spyOn(api, 'getOperation').mockResolvedValue(running)
    const first = renderHarness()
    await user.click(screen.getByRole('button', { name: 'Запустить тест' }))
    const dialog = await screen.findByRole('dialog', {
      name: 'Запуск: OpenCode',
    })
    const progress = within(dialog).getByRole('progressbar')
    expect(progress).toHaveAttribute('aria-valuenow', '30')
    expect(
      within(dialog).getByText('Ожидание сервера: 3 из 10'),
    ).toBeInTheDocument()
    expect(within(dialog).getByText(/пароль задан/i)).toBeInTheDocument()
    first.unmount()

    const succeeded = operation({
      status: 'succeeded',
      finishedAt: '2026-12-16T10:00:03.000Z',
      cancellable: false,
      steps: [
        step('check', 'succeeded', { template: true, tar: false }),
        step('template', 'skipped'),
        step('sandbox', 'succeeded', { existing: false, state: 'running' }),
        step('link', 'succeeded', { target: '/home/agent/ws' }),
        step('rules', 'succeeded', { added: 4, total: 4 }),
        step('password', 'succeeded', { source: 'keyring', generated: true }),
        step('server', 'succeeded', { port: 4096 }),
        step('wait', 'succeeded', { seconds: 0.03 }),
        step('guard', 'succeeded', { protected: false, passwordSet: null }),
        step('open', 'skipped', { client: 'terminal', reason: 'demo' }),
        step('done', 'succeeded', {
          address: 'http://127.0.0.1:4096',
          sandbox: 'demo-opencode',
          protected: false,
        }),
      ],
    })
    vi.spyOn(api, 'launchProfile').mockResolvedValue(succeeded)
    vi.spyOn(api, 'getOperation').mockResolvedValue(succeeded)
    vi.spyOn(api, 'showPassword').mockResolvedValue({
      value: 'secret-value',
      source: 'keyring',
    })
    const second = renderHarness()
    await user.click(screen.getByRole('button', { name: 'Запустить тест' }))
    const dialog2 = await screen.findByRole('dialog', {
      name: 'Запуск: OpenCode',
    })
    expect(
      within(dialog2).getByText(
        'Сервер отвечает и без пароля: защита паролем не подтверждена.',
      ),
    ).toBeInTheDocument()
    expect(
      within(dialog2).getByText('Терминал не открывается в демо-режиме'),
    ).toBeInTheDocument()
    expect(
      within(dialog2).getByText(
        'Терминал не открывается: в демо-режиме нет настоящего sbx.',
      ),
    ).toBeInTheDocument()
    second.unmount()
  })

  it('шаг open с терминалом: сеанс, вид окна и итог открытого окна', async () => {
    const user = userEvent.setup()
    const succeeded = operation({
      status: 'succeeded',
      finishedAt: '2026-12-16T10:00:03.000Z',
      cancellable: false,
      steps: [
        step('check', 'succeeded', { template: true, tar: false }),
        step('template', 'skipped'),
        step('sandbox', 'succeeded', { existing: true, state: 'running' }),
        step('link', 'succeeded', { target: '/home/agent/ws' }),
        step('rules', 'succeeded', { added: 4, total: 4 }),
        step('password', 'skipped'),
        step('server', 'skipped'),
        step('wait', 'skipped'),
        step('guard', 'skipped'),
        step('open', 'succeeded', {
          client: 'terminal',
          kind: 'windows_terminal',
          session: 'agent',
        }),
        step('done', 'succeeded', { sandbox: 'demo-opencode' }),
      ],
    })
    vi.spyOn(api, 'launchProfile').mockResolvedValue(succeeded)
    vi.spyOn(api, 'getOperation').mockResolvedValue(succeeded)
    const terminalProfile: Profile = {
      ...PROFILE,
      sandbox: {
        ...PROFILE.sandbox,
        mode: 'terminal',
        clone: false,
        ephemeral: false,
      },
    }
    renderHarness(terminalProfile)

    await user.click(screen.getByRole('button', { name: 'Запустить тест' }))
    const dialog = await screen.findByRole('dialog', {
      name: 'Запуск: OpenCode',
    })
    expect(
      within(dialog).getByText(
        'Открыто окно терминала · сеанс агента · Windows Terminal',
      ),
    ).toBeInTheDocument()
    expect(
      within(dialog).getByText('Окно терминала открыто: сеанс агента'),
    ).toBeInTheDocument()
    expect(
      within(dialog).queryByText(/Терминал не открывается/),
    ).not.toBeInTheDocument()
  })

  it('переключатель «Журнал» открывает живой журнал операции', async () => {
    const user = userEvent.setup()
    const succeeded = operation({
      status: 'succeeded',
      finishedAt: '2026-12-16T10:00:01.000Z',
      cancellable: false,
      steps: STEP_IDS.map((id) =>
        step(
          id,
          id === 'template' ? 'skipped' : 'succeeded',
          id === 'done'
            ? {
                address: 'http://127.0.0.1:4096',
                sandbox: 'demo-opencode',
                protected: true,
              }
            : undefined,
        ),
      ),
    })
    vi.spyOn(api, 'launchProfile').mockResolvedValue(succeeded)
    vi.spyOn(api, 'getOperation').mockResolvedValue(succeeded)
    vi.spyOn(api, 'showPassword').mockResolvedValue({
      value: 'secret-value',
      source: 'keyring',
    })
    const logPage = vi.spyOn(api, 'logPage').mockResolvedValue({
      lines: [
        {
          line: 1,
          ts: '2026-12-16T10:00:00.000Z',
          stream: 'stdout',
          level: 'info',
          text: 'launch log line',
        },
      ],
      next: 0,
    })
    renderHarness()

    await user.click(screen.getByRole('button', { name: 'Запустить тест' }))
    const dialog = await screen.findByRole('dialog', {
      name: 'Запуск: OpenCode',
    })
    expect(
      within(dialog).queryByRole('region', { name: 'Журнал операции' }),
    ).not.toBeInTheDocument()
    await user.click(within(dialog).getByRole('switch', { name: 'Журнал' }))
    expect(
      await within(dialog).findByRole('region', { name: 'Журнал операции' }),
    ).toBeInTheDocument()
    await waitFor(() => expect(logPage).toHaveBeenCalled())
  })

  it('после запуска песочницы отмена недоступна: вместо кнопки сообщение', async () => {
    const user = userEvent.setup()
    const running = operation({
      cancellable: false,
      steps: STEP_IDS.map((id) =>
        step(id, id === 'check' ? 'succeeded' : 'pending'),
      ),
    })
    vi.spyOn(api, 'launchProfile').mockResolvedValue(running)
    vi.spyOn(api, 'getOperation').mockResolvedValue(running)
    renderHarness()

    await user.click(screen.getByRole('button', { name: 'Запустить тест' }))
    const dialog = await screen.findByRole('dialog', {
      name: 'Запуск: OpenCode',
    })
    expect(
      within(dialog).queryByRole('button', { name: 'Отменить' }),
    ).not.toBeInTheDocument()
    expect(
      within(dialog).getByText('Песочница запущена — запуск продолжается'),
    ).toBeInTheDocument()
  })

  it('сбой отмены запуска: «Не удалось отменить запуск» с причиной', async () => {
    const user = userEvent.setup()
    const running = operation({
      steps: [
        step('check', 'running'),
        ...STEP_IDS.slice(1).map((id) => step(id, 'pending')),
      ],
    })
    vi.spyOn(api, 'launchProfile').mockResolvedValue(running)
    vi.spyOn(api, 'getOperation').mockResolvedValue(running)
    vi.spyOn(api, 'cancelOperation').mockRejectedValue(
      new ApiError(409, {
        code: 'operation.not_cancellable',
        params: { id: 'op-launch-1' },
        technical: 'operation cannot be cancelled',
        details: [],
        hints: [],
        output: '',
      }),
    )
    renderHarness()

    await user.click(screen.getByRole('button', { name: 'Запустить тест' }))
    const dialog = await screen.findByRole('dialog', {
      name: 'Запуск: OpenCode',
    })
    await user.click(within(dialog).getByRole('button', { name: 'Отменить' }))
    expect(
      await screen.findByText('Не удалось отменить запуск'),
    ).toBeInTheDocument()
    expect(
      await screen.findByText(
        'Операцию op-launch-1 отменить нельзя: она уже завершена',
      ),
    ).toBeInTheDocument()
  })

  it('фокус в панели при открытии, Tab не выходит из неё, Escape закрывает', async () => {
    const user = userEvent.setup()
    const succeeded = operation({
      status: 'succeeded',
      finishedAt: '2026-12-16T10:00:03.000Z',
      cancellable: false,
      steps: STEP_IDS.map((id) =>
        step(
          id,
          id === 'done' ? 'succeeded' : 'skipped',
          id === 'done'
            ? {
                address: 'http://127.0.0.1:4096',
                sandbox: 'demo-opencode',
                protected: true,
              }
            : undefined,
        ),
      ),
    })
    vi.spyOn(api, 'launchProfile').mockResolvedValue(succeeded)
    vi.spyOn(api, 'getOperation').mockResolvedValue(succeeded)
    vi.spyOn(api, 'showPassword').mockResolvedValue({
      value: 'secret-value',
      source: 'keyring',
    })
    renderHarness()

    const trigger = screen.getByRole('button', { name: 'Запустить тест' })
    await user.click(trigger)
    const dialog = await screen.findByRole('dialog', {
      name: 'Запуск: OpenCode',
    })
    expect(document.activeElement).toBe(dialog)
    await user.tab()
    expect(dialog.contains(document.activeElement)).toBe(true)
    await user.tab()
    expect(dialog.contains(document.activeElement)).toBe(true)

    await user.keyboard('{Escape}')
    await waitFor(() =>
      expect(
        screen.queryByRole('dialog', { name: 'Запуск: OpenCode' }),
      ).not.toBeInTheDocument(),
    )
    expect(document.activeElement).toBe(trigger)
  })

  it('шаг реестрового шаблона и пометка запуска из кеша при недоступном реестре', async () => {
    const user = userEvent.setup()
    const templateStep: OperationStep = {
      ...step('template', 'succeeded', {
        templateSource: 'registry',
        store: 'corp',
        storeTitle: 'Corp Nexus',
        reference: 'nexus.corp.local:8443/sbx/opencode:0.1.0',
        digest: 'sha256:abc',
        cache: true,
        registryAvailable: false,
        reason: 'store.unreachable',
      }),
      title: {
        code: 'step.launch.template_registry',
        params: { reference: 'opencode:0.1.0', store: 'Corp Nexus' },
      },
    }
    const succeeded = operation({
      status: 'succeeded',
      finishedAt: '2026-12-16T10:00:03.000Z',
      cancellable: false,
      steps: STEP_IDS.map((id) => {
        if (id === 'template') return templateStep
        return step(
          id,
          'succeeded',
          id === 'done'
            ? {
                address: 'http://127.0.0.1:4096',
                sandbox: 'demo-opencode',
                protected: true,
                templateSource: 'registry',
                store: 'corp',
                cache: true,
                registryAvailable: false,
              }
            : undefined,
        )
      }),
    })
    vi.spyOn(api, 'launchProfile').mockResolvedValue(succeeded)
    vi.spyOn(api, 'getOperation').mockResolvedValue(succeeded)
    vi.spyOn(api, 'showPassword').mockResolvedValue({
      value: 'secret-value',
      source: 'keyring',
    })
    renderHarness()

    await user.click(screen.getByRole('button', { name: 'Запустить тест' }))
    const dialog = await screen.findByRole('dialog', {
      name: 'Запуск: OpenCode',
    })
    expect(
      within(dialog).getByText(
        'Тяну шаблон opencode:0.1.0 из хранилища Corp Nexus',
      ),
    ).toBeInTheDocument()
    expect(
      within(dialog).getByText('Из кеша: реестр Corp Nexus недоступен'),
    ).toBeInTheDocument()
    expect(
      within(dialog).getByTestId('launch-cache-warning'),
    ).toHaveTextContent('Запущено из кеша — реестр недоступен')
  })

  it('provider.key_missing с add_key: панель «Нужен ключ», запись ключа и проверка после запуска', async () => {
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
      finishedAt: '2026-12-16T10:00:01.000Z',
      cancellable: false,
      error: keyError,
      steps: [
        step('check', 'failed', { provider: 'corp', env: 'CORP_API_KEY' }),
        ...STEP_IDS.slice(1).map((id) => step(id, 'pending')),
      ],
    })
    const relaunched = operation({
      id: 'op-launch-2',
      status: 'succeeded',
      finishedAt: '2026-12-16T10:00:04.000Z',
      cancellable: false,
      steps: STEP_IDS.map((id) =>
        step(
          id,
          'succeeded',
          id === 'done'
            ? {
                address: 'http://127.0.0.1:4096',
                sandbox: 'demo-opencode',
                protected: true,
              }
            : undefined,
        ),
      ),
    })
    const launch = vi
      .spyOn(api, 'launchProfile')
      .mockResolvedValueOnce(failed)
      .mockResolvedValueOnce(relaunched)
    vi.spyOn(api, 'getOperation').mockImplementation(async (id) =>
      id === 'op-launch-2' ? relaunched : failed,
    )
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
      hash: 'h',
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
    vi.spyOn(api, 'showPassword').mockResolvedValue({
      value: 'secret-value',
      source: 'keyring',
    })
    renderHarness()

    await user.click(screen.getByRole('button', { name: 'Запустить тест' }))
    const dialog = await screen.findByRole('dialog', {
      name: 'Запуск: OpenCode',
    })
    expect(within(dialog).getByTestId('key-needed-panel')).toBeInTheDocument()
    expect(
      within(dialog).queryByText('Запуск не выполнен'),
    ).not.toBeInTheDocument()
    expect(
      within(dialog).queryByRole('button', { name: 'Повторить' }),
    ).not.toBeInTheDocument()

    const input = await within(dialog).findByLabelText('Значение ключа')
    await user.type(input, 'key-marker')
    await user.click(
      within(dialog).getByRole('button', { name: 'Записать и запустить' }),
    )

    await waitFor(() => expect(setSecret).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(launch).toHaveBeenCalledTimes(2))
    await waitFor(() =>
      expect(checkKey).toHaveBeenCalledWith('demo-opencode', {
        provider: 'corp',
      }),
    )
    expect(
      await within(dialog).findByTestId('key-needed-verdict'),
    ).toHaveTextContent('Ключ работает')
    expect(
      await within(dialog).findByTestId('launch-success'),
    ).toBeInTheDocument()
  })

  it('login.required: карточка «Войти и продолжить» вместо ошибки, после входа запуск повторяется', async () => {
    const user = userEvent.setup()
    const loginError: ErrorBody = {
      code: 'login.required',
      params: { args: ['template', 'ls'], exitCode: 1 },
      technical: 'template ls: sbx exited with code 1',
      details: [{ code: 'cli.docker_login_expired.cause', params: {} }],
      hints: ['cli.docker_login_expired.action'],
      output: 'error: not signed in to Docker',
    }
    const failed = operation({
      status: 'failed',
      finishedAt: '2026-12-16T10:00:01.000Z',
      cancellable: false,
      error: loginError,
      steps: [
        step('check', 'failed'),
        ...STEP_IDS.slice(1).map((id) => step(id, 'pending')),
      ],
    })
    const relaunched = operation({
      id: 'op-launch-2',
      status: 'succeeded',
      finishedAt: '2026-12-16T10:00:04.000Z',
      cancellable: false,
      steps: STEP_IDS.map((id) =>
        step(
          id,
          'succeeded',
          id === 'done'
            ? {
                address: 'http://127.0.0.1:4096',
                sandbox: 'demo-opencode',
                protected: true,
              }
            : undefined,
        ),
      ),
    })
    const launch = vi
      .spyOn(api, 'launchProfile')
      .mockResolvedValueOnce(failed)
      .mockResolvedValueOnce(relaunched)
    vi.spyOn(api, 'getOperation').mockImplementation(async (id) =>
      id === 'op-launch-2' ? relaunched : failed,
    )
    vi.spyOn(api, 'showPassword').mockResolvedValue({
      value: 'secret-value',
      source: 'keyring',
    })
    vi.spyOn(api, 'getLoginSession').mockResolvedValue(null)
    const startLogin = vi.spyOn(api, 'startLogin').mockResolvedValue({
      id: 'login-1',
      status: 'pending',
      authUrl: null,
      startedAt: '2026-12-16T10:00:00.000Z',
      expiresAt: '2026-12-16T10:05:00.000Z',
      finishedAt: null,
      error: null,
      tail: [],
    })
    vi.spyOn(api, 'sendLoginInput').mockResolvedValue(undefined)
    vi.spyOn(api, 'resizeLogin').mockResolvedValue(undefined)
    vi.spyOn(api, 'cancelLogin').mockResolvedValue({
      id: 'login-1',
      status: 'cancelled',
      authUrl: null,
      startedAt: '2026-12-16T10:00:00.000Z',
      expiresAt: '2026-12-16T10:05:00.000Z',
      finishedAt: null,
      error: null,
      tail: [],
    })
    vi.spyOn(api, 'refreshHealth').mockResolvedValue({
      checkedAt: '2026-12-16T10:00:00.000Z',
      cached: false,
      sbx: null,
      checks: [],
      summary: { ok: 0, warn: 0, fail: 0, unknown: 0, skipped: 0 },
    })
    const { bridge } = renderHarness()

    await user.click(screen.getByRole('button', { name: 'Запустить тест' }))
    const dialog = await screen.findByRole('dialog', {
      name: 'Запуск: OpenCode',
    })
    expect(
      await within(dialog).findByTestId('login-required-panel'),
    ).toBeInTheDocument()
    expect(
      within(dialog).queryByText('Запуск не выполнен'),
    ).not.toBeInTheDocument()
    expect(
      within(dialog).queryByRole('button', { name: 'Повторить' }),
    ).not.toBeInTheDocument()

    await user.click(
      within(dialog).getByRole('button', { name: 'Войти и продолжить' }),
    )
    await screen.findByRole('dialog', { name: 'Вход в Docker' })
    expect(startLogin).toHaveBeenCalledTimes(1)
    act(() => {
      bridge.loginBus.publish({
        session: {
          id: 'login-1',
          status: 'authenticated',
          authUrl: null,
          startedAt: '2026-12-16T10:00:00.000Z',
          expiresAt: '2026-12-16T10:05:00.000Z',
          finishedAt: '2026-12-16T10:00:05.000Z',
          error: null,
          tail: [],
        },
      })
    })

    await waitFor(() => expect(launch).toHaveBeenCalledTimes(2))
    expect(await screen.findByTestId('launch-success')).toBeInTheDocument()
  })
})
