// Тесты формы профиля в режиме сотрудника (T-3.14.12, FR-PRF-02, FR-REG-15):
// показ только настроек поверх образа, сохранение скрытых полей, ключ
// провайдера поверх формы, разрешения сети и сохранение с запуском.

import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { RouterProvider, createMemoryHistory } from '@tanstack/react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'

import '@/app/i18n-namespaces'
import { i18n } from '@/app/i18n'
import { createAppRouter } from '@/app/router'
import { api } from '@/shared/api'
import type { Operation, Profile, ProfileRequest } from '@/shared/api/contracts'
import { resetMockSettings } from '@/shared/api/mock/mock-api'
import {
  __resetDraftStorageForTests,
  writeDraft,
} from '@/shared/lib/draft-store'

function renderAt(path: string) {
  const history = createMemoryHistory({ initialEntries: [path] })
  const router = createAppRouter(history)
  render(<RouterProvider router={router} />)
  return router
}

async function employeeSettings() {
  vi.spyOn(api, 'getSettings').mockResolvedValue({
    ...(await api.getSettings()),
    simpleInterface: true,
  })
}

function succeededOperation(id: string, type: string): Operation {
  return {
    id,
    type,
    status: 'succeeded',
    title: { code: `op.${type}`, params: {} },
    object: 'DEMO_CLOUD_API_KEY',
    queueClass: null,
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

afterEach(async () => {
  await i18n.changeLanguage('ru')
  resetMockSettings()
  window.sessionStorage.clear()
  __resetDraftStorageForTests()
  vi.restoreAllMocks()
})

describe('ProfileForm в режиме сотрудника', () => {
  it('показывает только настройки поверх образа, остальные поля скрыты', async () => {
    await employeeSettings()
    renderAt('/runs/demo-opencode')
    await screen.findByRole('heading', { name: 'Профиль: OpenCode' })

    // Видимые блоки: папка проекта, провайдер и ключ, переменные, порты,
    // ресурсы, разрешения сети
    expect(screen.getByLabelText('Папка проекта')).toBeInTheDocument()
    expect(screen.getByLabelText('Провайдер')).toBeInTheDocument()
    expect(await screen.findByTestId('profile-key-state')).toBeInTheDocument()
    expect(screen.getByLabelText('CPU')).toBeInTheDocument()
    expect(screen.getByLabelText('Память')).toBeInTheDocument()
    expect(screen.getByLabelText('Новый хост')).toBeInTheDocument()
    expect(
      screen.getByRole('button', { name: 'Добавить переменную' }),
    ).toBeInTheDocument()
    expect(
      screen.getByRole('button', { name: 'Добавить порт' }),
    ).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Ресурсы' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Сеть' })).toBeInTheDocument()
    expect(screen.getByTestId('profile-employee-image')).toHaveTextContent(
      /Образ: OpenCode \(opencode\)/,
    )

    // Скрытые поля полного режима
    expect(screen.queryByLabelText('Название')).toBeNull()
    expect(screen.queryByLabelText('Идентификатор')).toBeNull()
    expect(screen.queryByLabelText(/^Образ/)).toBeNull()
    expect(screen.queryByLabelText('Версия образа')).toBeNull()
    expect(screen.queryByLabelText('Библиотека')).toBeNull()
    expect(screen.queryByLabelText('Имя песочницы')).toBeNull()
    expect(screen.queryByLabelText('Режим')).toBeNull()
    expect(screen.queryByLabelText('Доступ к навыкам')).toBeNull()
    expect(screen.queryByText('Дополнительные папки')).toBeNull()
    expect(screen.queryByText('Дополнительно — необязательно')).toBeNull()
    expect(screen.queryByLabelText('Открыть клиента')).toBeNull()
    expect(screen.queryByLabelText('Порт сервера')).toBeNull()
    expect(screen.queryByText(/общая настройка приложения/)).toBeNull()
    expect(screen.queryByRole('heading', { name: 'Пароль сервера' })).toBeNull()
  })

  it('сохраняет скрытые поля при правке и правит разрешения сети', async () => {
    const user = userEvent.setup()
    await employeeSettings()
    const base = await api.readProfile('demo-opencode')
    const rich: Profile = {
      ...base.profile,
      title: 'Богатый профиль',
      imageVersion: '1.2.3',
      provider: 'demo-cloud',
      sandbox: {
        ...base.profile.sandbox,
        name: 'rich-sandbox',
        mode: 'terminal',
        workspaces: {
          primary: '',
          additional: [
            { path: 'C:/lib', target: '/home/agent/lib', readOnly: true },
          ],
        },
        resources: { cpus: 2, memory: '4g' },
        env: { KEEP: 'yes' },
        ports: [{ sandbox: 5000, host: 5050 }],
        skills: 'readwrite',
        clone: true,
        ephemeral: true,
      },
      network: { extraAllow: ['api.example.com'] },
      launch: {
        ...base.profile.launch,
        buildIfMissing: false,
        openClient: 'none',
        workspaceLink: false,
      },
      server: { port: 4098 },
      autostart: true,
    }
    vi.spyOn(api, 'readProfile').mockResolvedValue({
      ...base,
      profile: rich,
    })
    const update = vi
      .spyOn(api, 'updateProfile')
      .mockResolvedValue({ ...base, profile: rich })
    renderAt('/runs/demo-opencode')
    await screen.findByRole('heading', { name: 'Профиль: Богатый профиль' })

    expect(screen.getByLabelText('Ключ переменной 1')).toHaveValue('KEEP')
    await user.type(screen.getByLabelText('Папка проекта'), 'C:/work/new')
    await user.type(screen.getByLabelText('Новый хост'), 'new.example.com')
    await user.click(screen.getByRole('button', { name: 'Добавить хост' }))
    expect(screen.getByText('new.example.com')).toBeInTheDocument()

    const save = screen.getByRole('button', { name: 'Сохранить' })
    await waitFor(() => expect(save).toBeEnabled())
    await user.click(save)
    await waitFor(() => expect(update).toHaveBeenCalledTimes(1))
    const [, request] = update.mock.calls[0] ?? []
    expect(request).toMatchObject({
      id: 'demo-opencode',
      title: 'Богатый профиль',
      image: 'opencode',
      imageVersion: '1.2.3',
      library: base.profile.library,
      provider: 'demo-cloud',
      sandbox: {
        name: 'rich-sandbox',
        mode: 'terminal',
        workspaces: {
          primary: 'C:/work/new',
          additional: [
            { path: 'C:/lib', target: '/home/agent/lib', readOnly: true },
          ],
        },
        resources: { cpus: 2, memory: '4g' },
        env: { KEEP: 'yes' },
        ports: [{ sandbox: 5000, host: 5050 }],
        skills: 'readwrite',
        clone: true,
        ephemeral: true,
      },
      network: { extraAllow: ['api.example.com', 'new.example.com'] },
      launch: {
        buildIfMissing: false,
        openClient: 'none',
        workspaceLink: false,
      },
      server: { port: 4098 },
      autostart: true,
    })
  })

  it('новый профиль по ?image= получает название и идентификатор из образа', async () => {
    const user = userEvent.setup()
    await employeeSettings()
    const base = await api.readProfile('demo-opencode')
    const create = vi.spyOn(api, 'createProfile').mockResolvedValue(base)
    renderAt('/runs/new?image=opencode')
    await screen.findByRole('heading', { name: 'Новый профиль запуска' })

    expect(
      await screen.findByTestId('profile-employee-image'),
    ).toHaveTextContent(/Образ: OpenCode \(opencode\)/)
    expect(screen.queryByLabelText('Название')).toBeNull()
    expect(screen.queryByLabelText(/^Образ/)).toBeNull()
    // Нетронутая форма чиста: «Сохранить» включается только после правки
    expect(screen.getByRole('button', { name: 'Сохранить' })).toBeDisabled()

    await user.type(screen.getByLabelText('Папка проекта'), 'C:/work/proj')
    const save = screen.getByRole('button', { name: 'Сохранить' })
    await waitFor(() => expect(save).toBeEnabled())
    await user.click(save)
    await waitFor(() => expect(create).toHaveBeenCalledTimes(1))
    const request = create.mock.calls[0]?.[0] as ProfileRequest
    expect(request).toMatchObject({
      id: 'opencode',
      title: 'OpenCode',
      image: 'opencode',
      sandbox: {
        name: 'opencode',
        mode: 'server',
        workspaces: { primary: 'C:/work/proj' },
      },
    })
  })

  it('«Сохранить и запустить» работает в режиме сотрудника', async () => {
    const user = userEvent.setup()
    await employeeSettings()
    const base = await api.readProfile('demo-opencode')
    const create = vi
      .spyOn(api, 'createProfile')
      .mockImplementation(async (request) => ({
        ...base,
        profile: {
          ...base.profile,
          id: request.id ?? '',
          title: request.title,
        },
      }))
    const launch = vi
      .spyOn(api, 'launchProfile')
      .mockResolvedValue(succeededOperation('op-launch', 'profile.launch'))
    const router = renderAt('/runs/new?image=opencode&launch=1')
    await screen.findByRole('heading', { name: 'Новый профиль запуска' })

    await user.type(screen.getByLabelText('Папка проекта'), 'C:/work/proj')
    const button = screen.getByRole('button', {
      name: 'Сохранить и запустить',
    })
    await waitFor(() => expect(button).toBeEnabled())
    await user.click(button)
    await waitFor(() => expect(create).toHaveBeenCalledTimes(1))
    const request = create.mock.calls[0]?.[0] as ProfileRequest
    await waitFor(() => expect(launch).toHaveBeenCalledWith(request.id))
    await waitFor(() =>
      expect(router.state.location.pathname).toBe(`/runs/${request.id}`),
    )
  })

  it('показывает состояние ключа, вводит ключ поверх формы и перечитывает состояние', async () => {
    const user = userEvent.setup()
    await employeeSettings()
    const providers = await api.listProviders()
    let keyPresent = false
    const listProviders = vi
      .spyOn(api, 'listProviders')
      .mockImplementation(async () =>
        providers.map((provider) =>
          provider.name === 'demo-cloud'
            ? { ...provider, keyPresent }
            : provider,
        ),
      )
    const operation = succeededOperation('op-secret', 'secret.set')
    vi.spyOn(api, 'setSecret').mockImplementation(async () => {
      keyPresent = true
      return operation
    })
    vi.spyOn(api, 'getOperation').mockResolvedValue(operation)
    renderAt('/runs/demo-opencode')
    await screen.findByRole('heading', { name: 'Профиль: OpenCode' })

    await user.selectOptions(screen.getByLabelText('Провайдер'), 'demo-cloud')
    await waitFor(() =>
      expect(screen.getByTestId('profile-key-state')).toHaveTextContent(
        'Ключ не задан',
      ),
    )
    await user.click(
      await screen.findByRole('button', { name: 'Добавить ключ' }),
    )
    const dialog = await screen.findByRole('dialog', { name: 'Ключ модели' })
    await waitFor(() =>
      expect(within(dialog).getByLabelText('Провайдер')).toHaveDisplayValue(
        'Демо-облако (demo-cloud)',
      ),
    )
    expect(within(dialog).getByLabelText('Домен API')).toHaveValue(
      'api.demo-cloud.test',
    )
    expect(within(dialog).getByLabelText('Переменная ключа')).toHaveValue(
      'DEMO_CLOUD_API_KEY',
    )
    await user.type(within(dialog).getByLabelText('Значение ключа'), 'sk-test')
    await user.click(
      within(dialog).getByRole('button', { name: 'Сохранить ключ' }),
    )

    await waitFor(() =>
      expect(
        screen.queryByRole('dialog', { name: 'Ключ модели' }),
      ).not.toBeInTheDocument(),
    )
    await waitFor(() =>
      expect(screen.getByTestId('profile-key-state')).toHaveTextContent(
        'Ключ задан',
      ),
    )
    expect(
      screen.getByRole('button', { name: 'Ввести ключ' }),
    ).toBeInTheDocument()
    // Форма не ушла, провайдер остался выбран, список провайдеров перечитан
    expect(screen.getByLabelText('Провайдер')).toHaveValue('demo-cloud')
    expect(listProviders.mock.calls.length).toBeGreaterThanOrEqual(2)

    // При смене провайдера подсказка о ключе обновляется
    await user.selectOptions(screen.getByLabelText('Провайдер'), 'demo-local')
    await waitFor(() =>
      expect(screen.getByTestId('profile-key-state')).toHaveTextContent(
        'Провайдеру ключ не нужен',
      ),
    )
  })

  it('черновик без образа на /runs/new позволяет выбрать готовый образ', async () => {
    await employeeSettings()
    renderAt('/runs/new')
    await screen.findByRole('heading', { name: 'Новый профиль запуска' })
    // Без ?image= выбор образа остаётся единственным полем «основы»
    const image = screen.getByLabelText(/^Образ/)
    expect(image).toBeInTheDocument()
    expect(screen.queryByLabelText('Название')).toBeNull()
    expect(screen.queryByLabelText('Идентификатор')).toBeNull()
  })

  it('черновик профиля с образом в режиме сотрудника показывает форму настроек', async () => {
    await employeeSettings()
    writeDraft('lib-1a2b3c4d', 'profile:new', {
      title: '',
      image: 'opencode',
      sandboxName: 'opencode',
    })
    renderAt('/runs/new')
    await screen.findByRole('heading', { name: 'Новый профиль запуска' })
    expect(await screen.findByLabelText(/^Образ/)).toHaveValue('opencode')
    expect(screen.queryByLabelText('Название')).toBeNull()
    expect(screen.queryByLabelText('Идентификатор')).toBeNull()
    expect(screen.getByLabelText('Папка проекта')).toBeInTheDocument()
  })
})
