// Тесты блока ресурсов и блока сети формы профиля (T-3.14.13, T-3.14.12):
// рекомендации образа и компании, плейсхолдеры цепочки, строка машины и
// занятости, предупреждение о нехватке ресурсов, редактор network.extraAllow
// и сообщение об ошибке 400 ядра.

import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { RouterProvider, createMemoryHistory } from '@tanstack/react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'

import '@/app/i18n-namespaces'
import { i18n } from '@/app/i18n'
import { createAppRouter } from '@/app/router'
import { ApiError, api } from '@/shared/api'
import type {
  DocumentEnvelope,
  ProfileRequest,
  SystemResources,
} from '@/shared/api/contracts'
import { resetMockSettings } from '@/shared/api/mock/mock-api'
import { __resetDraftStorageForTests } from '@/shared/lib/draft-store'

const GIB = 1024 ** 3

const SYSTEM: SystemResources = {
  machine: { cpus: 8, memoryBytes: 16 * GIB },
  used: { cpus: 4, memoryBytes: 8 * GIB, sandboxes: 1 },
}

function renderAt(path: string) {
  const history = createMemoryHistory({ initialEntries: [path] })
  const router = createAppRouter(history)
  render(<RouterProvider router={router} />)
  return router
}

async function mockImageResources(
  resources: { cpus: number | null; memory: string | null } | null,
) {
  const envelope = await api.readImage('opencode')
  const next: DocumentEnvelope = {
    ...envelope,
    document: { ...envelope.document, resources },
  }
  vi.spyOn(api, 'readImage').mockResolvedValue(next)
}

afterEach(async () => {
  await i18n.changeLanguage('ru')
  resetMockSettings()
  window.sessionStorage.clear()
  __resetDraftStorageForTests()
  vi.restoreAllMocks()
})

describe('ProfileForm — ресурсы', () => {
  it('показывает рекомендацию образа, плейсхолдеры и строку машины без предупреждения', async () => {
    await mockImageResources({ cpus: 2, memory: '4g' })
    vi.spyOn(api, 'systemResources').mockResolvedValue(SYSTEM)
    renderAt('/runs/new?image=opencode')
    await screen.findByRole('heading', { name: 'Новый профиль запуска' })

    expect(await screen.findByTestId('resources-image-hint')).toHaveTextContent(
      /Рекомендовано образом: 2 CPU, 4\sГБ/,
    )
    expect(screen.getByLabelText('CPU')).toHaveAttribute('placeholder', '2')
    expect(screen.getByLabelText('Память')).toHaveAttribute('placeholder', '4g')
    expect(
      screen.getByText(/Пусто — по умолчанию по порядку: рекомендация образа/),
    ).toBeInTheDocument()
    expect(await screen.findByTestId('resources-machine')).toHaveTextContent(
      /Машина: 8 CPU, 16\sГБ · работающие песочницы занимают: 4 CPU, 8\sГБ, песочниц: 1/,
    )
    expect(screen.queryByTestId('profile-resources-warning')).toBeNull()
  })

  it('показывает умолчания компании, если у образа рекомендаций нет', async () => {
    await mockImageResources(null)
    vi.spyOn(api, 'getSettings').mockResolvedValue({
      ...(await api.getSettings()),
      defaultResources: { cpus: 3, memory: '6g' },
    })
    vi.spyOn(api, 'systemResources').mockResolvedValue({
      machine: { cpus: 8, memoryBytes: 16 * GIB },
      used: null,
    })
    renderAt('/runs/new?image=opencode')
    await screen.findByRole('heading', { name: 'Новый профиль запуска' })

    expect(
      await screen.findByTestId('resources-company-hint'),
    ).toHaveTextContent(/По умолчанию компании: 3 CPU, 6\sГБ/)
    expect(screen.queryByTestId('resources-image-hint')).toBeNull()
    expect(screen.getByLabelText('CPU')).toHaveAttribute('placeholder', '3')
    expect(screen.getByLabelText('Память')).toHaveAttribute('placeholder', '6g')
    expect(await screen.findByTestId('resources-machine')).toHaveTextContent(
      /Машина: 8 CPU, 16\sГБ · занятость неизвестна/,
    )
  })

  it('без рекомендаций и умолчаний компании плейсхолдеры — половина машины', async () => {
    await mockImageResources(null)
    vi.spyOn(api, 'systemResources').mockResolvedValue(SYSTEM)
    renderAt('/runs/new?image=opencode')
    await screen.findByRole('heading', { name: 'Новый профиль запуска' })

    await screen.findByTestId('resources-machine')
    expect(screen.getByLabelText('CPU')).toHaveAttribute('placeholder', '4')
    expect(screen.getByLabelText('Память')).toHaveAttribute('placeholder', '8g')
  })

  it('предупреждает о превышении машины и суммы с работающими песочницами, не блокируя сохранение', async () => {
    const user = userEvent.setup()
    await mockImageResources(null)
    vi.spyOn(api, 'systemResources').mockResolvedValue(SYSTEM)
    renderAt('/runs/new?image=opencode')
    await screen.findByRole('heading', { name: 'Новый профиль запуска' })
    await screen.findByTestId('resources-machine')

    const cpus = screen.getByLabelText('CPU')
    await user.type(cpus, '10')
    const warning = await screen.findByTestId('profile-resources-warning')
    expect(warning).toHaveTextContent(/Может не хватить ресурсов машины/)
    expect(warning).toHaveTextContent(
      /Запрошено CPU: 10 — больше, чем на машине \(8\)/,
    )
    // Предупреждение не блокирует сохранение
    await user.type(screen.getByLabelText('Название'), 'Мощный')
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Сохранить' })).toBeEnabled(),
    )

    await user.clear(cpus)
    await user.type(cpus, '6')
    expect(
      await screen.findByTestId('profile-resources-warning'),
    ).toHaveTextContent(
      /С работающими песочницами нужно CPU: 10 \(занято 4, запрошено 6\) — больше, чем на машине \(8\)/,
    )

    await user.clear(cpus)
    await user.type(cpus, '2')
    await waitFor(() =>
      expect(screen.queryByTestId('profile-resources-warning')).toBeNull(),
    )

    const memory = screen.getByLabelText('Память')
    await user.type(memory, '20g')
    expect(
      await screen.findByTestId('profile-resources-warning'),
    ).toHaveTextContent(
      /Запрошено памяти: 20\sГБ — больше, чем на машине \(16\sГБ\)/,
    )

    await user.clear(memory)
    await user.type(memory, '12g')
    expect(
      await screen.findByTestId('profile-resources-warning'),
    ).toHaveTextContent(
      /С работающими песочницами нужно памяти: 20\sГБ \(занято 8\sГБ, запрошено 12\sГБ\) — больше, чем на машине \(16\sГБ\)/,
    )
  })

  it('без памяти машины и без занятости — строка без памяти и без ложных предупреждений', async () => {
    const user = userEvent.setup()
    await mockImageResources(null)
    vi.spyOn(api, 'systemResources').mockResolvedValue({
      machine: { cpus: 8, memoryBytes: null },
      used: null,
    })
    renderAt('/runs/new?image=opencode')
    await screen.findByRole('heading', { name: 'Новый профиль запуска' })

    expect(await screen.findByTestId('resources-machine')).toHaveTextContent(
      /^Машина: 8 CPU · занятость неизвестна$/,
    )
    expect(screen.getByLabelText('Память')).not.toHaveAttribute('placeholder')

    await user.type(screen.getByLabelText('Память'), '100g')
    expect(screen.queryByTestId('profile-resources-warning')).toBeNull()

    await user.type(screen.getByLabelText('CPU'), '9')
    expect(
      await screen.findByTestId('profile-resources-warning'),
    ).toHaveTextContent(/Запрошено CPU: 9 — больше, чем на машине \(8\)/)
  })
})

describe('ProfileForm — сеть профиля (network.extraAllow)', () => {
  it('в полной форме добавляет, проверяет, не дублирует и удаляет хосты; сохраняет в запросе', async () => {
    const user = userEvent.setup()
    const base = await api.readProfile('demo-opencode')
    const create = vi.spyOn(api, 'createProfile').mockResolvedValue(base)
    renderAt('/runs/new?image=opencode')
    await screen.findByRole('heading', { name: 'Новый профиль запуска' })

    expect(
      await screen.findByRole('heading', { name: 'Сеть' }),
    ).toBeInTheDocument()
    expect(screen.getByText('Запомненных хостов нет')).toBeInTheDocument()
    const input = screen.getByLabelText('Новый хост')
    const add = screen.getByRole('button', { name: 'Добавить хост' })

    await user.type(input, '  api.example.com:443  ')
    await user.click(add)
    expect(screen.getByText('api.example.com:443')).toBeInTheDocument()
    expect(input).toHaveValue('')

    // Дубль не добавляется
    await user.type(input, 'api.example.com:443')
    await user.click(add)
    expect(
      await screen.findByText('Хост «api.example.com:443» уже в списке'),
    ).toBeInTheDocument()
    expect(screen.getAllByText('api.example.com:443')).toHaveLength(1)

    // Неверная запись — ошибка правил ядра, хост не добавляется
    await user.clear(input)
    await user.type(input, 'https://bad.example')
    await user.click(add)
    expect(
      await screen.findByText(
        'Схема в записи не нужна: «https://bad.example» — пишите только домен или адрес',
      ),
    ).toBeInTheDocument()
    expect(screen.queryByText('https://bad.example')).toBeNull()

    // Второй хост и удаление первого
    await user.clear(input)
    await user.type(input, '*.corp.local')
    await user.click(add)
    expect(screen.getByText('*.corp.local')).toBeInTheDocument()
    await user.click(
      screen.getByRole('button', { name: 'Убрать хост api.example.com:443' }),
    )
    expect(screen.queryByText('api.example.com:443')).toBeNull()

    await user.type(screen.getByLabelText('Название'), 'Сеть')
    const save = screen.getByRole('button', { name: 'Сохранить' })
    await waitFor(() => expect(save).toBeEnabled())
    await user.click(save)
    await waitFor(() => expect(create).toHaveBeenCalledTimes(1))
    const request = create.mock.calls[0]?.[0] as ProfileRequest
    expect(request.network).toEqual({ extraAllow: ['*.corp.local'] })
  })

  it('показывает сообщение ядра при ошибке 400 сохранения', async () => {
    const user = userEvent.setup()
    const base = await api.readProfile('demo-opencode')
    vi.spyOn(api, 'readProfile').mockResolvedValue(base)
    const update = vi.spyOn(api, 'updateProfile').mockRejectedValue(
      new ApiError(400, {
        code: 'request.invalid',
        params: {},
        technical: 'request validation failed',
        details: [
          {
            key: 'network.extraAllow.0',
            code: 'request.invalid_field',
            params: { reason: 'value_error', message: 'invalid host' },
          },
        ],
        hints: [],
        output: '',
      }),
    )
    renderAt('/runs/demo-opencode')
    await screen.findByRole('heading', { name: 'Профиль: OpenCode' })

    await user.type(screen.getByLabelText('Название'), '!')
    const save = screen.getByRole('button', { name: 'Сохранить' })
    await waitFor(() => expect(save).toBeEnabled())
    await user.click(save)
    await waitFor(() => expect(update).toHaveBeenCalledTimes(1))

    expect(await screen.findByText('Профиль не сохранён')).toBeInTheDocument()
    expect(
      await screen.findByText('Запрос заполнен неверно'),
    ).toBeInTheDocument()
    expect(screen.getByText(/Поле «.*» заполнено неверно/)).toBeInTheDocument()
  })
})
