// Тесты формы профиля запуска: создание со всеми полями ProfileRequest,
// правка, проверка на лету, выбор папки, выключенный провайдер без списка.

import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { RouterProvider, createMemoryHistory } from '@tanstack/react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'

import '@/app/i18n-namespaces'
import { i18n } from '@/app/i18n'
import { createAppRouter } from '@/app/router'
import { api } from '@/shared/api'
import type { ProfileRequest } from '@/shared/api/contracts'
import { resetMockSettings } from '@/shared/api/mock/mock-api'

function renderAt(path: string) {
  const history = createMemoryHistory({ initialEntries: [path] })
  const router = createAppRouter(history)
  render(<RouterProvider router={router} />)
  return router
}

afterEach(async () => {
  await i18n.changeLanguage('ru')
  resetMockSettings()
  vi.restoreAllMocks()
})

describe('ProfileForm', () => {
  it('создаёт профиль со всеми полями и переходит к списку запусков', async () => {
    const user = userEvent.setup()
    const base = await api.readProfile('demo-opencode')
    const create = vi.spyOn(api, 'createProfile').mockResolvedValue(base)
    const router = renderAt('/runs/new')

    expect(
      await screen.findByRole('heading', { name: 'Новый профиль запуска' }),
    ).toBeInTheDocument()
    const save = screen.getByRole('button', { name: 'Сохранить' })
    expect(save).toBeDisabled()

    const idInput = screen.getByLabelText('Идентификатор')
    await user.type(idInput, 'Bad_ID')
    expect(
      await screen.findByText(
        'Неверный идентификатор профиля: нужны 2–63 символа из латинских букв в нижнем регистре, цифр и дефисов',
      ),
    ).toBeInTheDocument()
    expect(save).toBeDisabled()
    await user.clear(idInput)
    await user.type(idInput, 'my-profile')

    await user.type(screen.getByLabelText('Название'), 'Мой профиль')
    await user.selectOptions(screen.getByLabelText('Образ'), 'opencode')
    expect(screen.getByLabelText('Имя песочницы')).toHaveValue('opencode')
    await user.type(screen.getByLabelText('Версия образа'), '1.2.3')
    await user.selectOptions(screen.getByLabelText('Провайдер'), 'demo-cloud')

    const mode = screen.getByLabelText('Режим')
    expect(mode).toHaveValue('server')
    expect(
      (mode as HTMLSelectElement).querySelector('option[value="terminal"]'),
    ).not.toBeDisabled()

    // Папка выбирается браузером каталогов
    await user.click(screen.getByRole('button', { name: 'Выбрать папку' }))
    const picker = await screen.findByRole('dialog', { name: 'Выбор папки' })
    await user.click(await within(picker).findByRole('button', { name: 'C:' }))
    await user.click(
      within(picker).getByRole('button', { name: 'Выбрать эту папку' }),
    )
    await waitFor(() =>
      expect(screen.getByLabelText('Основная папка')).toHaveValue('C:/'),
    )
    await user.clear(screen.getByLabelText('Основная папка'))
    await user.type(screen.getByLabelText('Основная папка'), 'C:/work/my')

    await user.click(screen.getByRole('button', { name: 'Добавить папку' }))
    await user.type(screen.getByLabelText('Папка 1'), 'C:/work/lib')
    await user.type(
      screen.getByLabelText('Путь внутри песочницы 1'),
      '/home/agent/lib',
    )
    await user.click(screen.getByRole('checkbox', { name: 'Только чтение' }))

    await user.type(screen.getByLabelText('CPU'), '2')
    await user.type(screen.getByLabelText('Память'), '2g')

    await user.click(
      screen.getByRole('button', { name: 'Добавить переменную' }),
    )
    await user.type(screen.getByLabelText('Ключ переменной 1'), 'KEY')
    await user.type(screen.getByLabelText('Значение переменной 1'), 'val')

    expect(
      screen.getByText(
        'Публикация портов на 127.0.0.1. Другой порт хоста нужен, когда порт образа занят второй песочницей.',
      ),
    ).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Добавить порт' }))
    await user.type(screen.getByLabelText('Порт песочницы 1'), '4096')
    await user.type(screen.getByLabelText('Порт хоста 1'), '4097')

    await user.selectOptions(
      screen.getByLabelText('Доступ к навыкам'),
      'readwrite',
    )
    await user.selectOptions(screen.getByLabelText('Открыть клиента'), 'none')
    await user.click(
      screen.getByRole('checkbox', {
        name: 'Собрать образ, если нет шаблона',
      }),
    )

    await user.type(screen.getByLabelText('Порт сервера'), '4098')
    await user.selectOptions(screen.getByLabelText('Хранение пароля'), 'file')
    expect(
      await screen.findByText(
        'Режим «Файл профиля» хранит пароль сервера в файле профиля на диске.',
      ),
    ).toBeInTheDocument()

    await waitFor(() => expect(save).toBeEnabled())
    await user.click(save)
    await waitFor(() => expect(create).toHaveBeenCalledTimes(1))
    const request = create.mock.calls[0]?.[0] as ProfileRequest
    expect(request).toMatchObject({
      schema: 1,
      id: 'my-profile',
      title: 'Мой профиль',
      image: 'opencode',
      imageVersion: '1.2.3',
      provider: 'demo-cloud',
      sandbox: {
        name: 'opencode',
        mode: 'server',
        skills: 'readwrite',
        workspaces: {
          primary: 'C:/work/my',
          additional: [
            {
              path: 'C:/work/lib',
              target: '/home/agent/lib',
              readOnly: true,
            },
          ],
        },
        resources: { cpus: 2, memory: '2g' },
        env: { KEY: 'val' },
        ports: [{ sandbox: 4096, host: 4097 }],
      },
      launch: {
        buildIfMissing: false,
        openClient: 'none',
        workspaceLink: true,
      },
      server: { port: 4098, credentialRef: 'file' },
      autostart: false,
    })
    expect(request.library).not.toBeNull()
    await waitFor(() => expect(router.state.location.pathname).toBe('/runs'))
  })

  it('правит профиль: идентификатор неизменяем, сохраняется PUT с тем же id', async () => {
    const user = userEvent.setup()
    const base = await api.readProfile('demo-opencode')
    const update = vi.spyOn(api, 'updateProfile').mockResolvedValue(base)
    const router = renderAt('/runs/demo-opencode')

    expect(
      await screen.findByRole('heading', { name: 'Профиль: OpenCode' }),
    ).toBeInTheDocument()
    expect(
      await screen.findByRole('heading', { name: 'Пароль сервера' }),
    ).toBeInTheDocument()
    const idInput = screen.getByLabelText('Идентификатор')
    expect(idInput).toBeDisabled()
    expect(idInput).toHaveValue('demo-opencode')

    const title = screen.getByLabelText('Название')
    await user.clear(title)
    await user.type(title, 'Новое имя')
    await user.click(screen.getByRole('button', { name: 'Сохранить' }))
    await waitFor(() => expect(update).toHaveBeenCalledTimes(1))
    const [profileId, request] = update.mock.calls[0] ?? []
    expect(profileId).toBe('demo-opencode')
    expect(request).toMatchObject({
      id: 'demo-opencode',
      title: 'Новое имя',
      image: 'opencode',
    })
    await waitFor(() => expect(router.state.location.pathname).toBe('/runs'))
  })

  it('режим и клиент «Терминал с агентом» сохраняются в запросе', async () => {
    const user = userEvent.setup()
    const base = await api.readProfile('demo-opencode')
    const create = vi.spyOn(api, 'createProfile').mockResolvedValue(base)
    renderAt('/runs/new')
    await screen.findByRole('heading', { name: 'Новый профиль запуска' })

    await user.type(screen.getByLabelText('Идентификатор'), 'term-profile')
    await user.selectOptions(screen.getByLabelText('Образ'), 'opencode')

    const mode = screen.getByLabelText('Режим')
    await user.selectOptions(mode, 'terminal')
    expect(mode).toHaveValue('terminal')

    const openClient = screen.getByLabelText('Открыть клиента')
    expect(
      (openClient as HTMLSelectElement).querySelector(
        'option[value="terminal"]',
      ),
    ).not.toBeDisabled()
    await user.selectOptions(openClient, 'terminal')
    expect(openClient).toHaveValue('terminal')
    expect(
      screen.getByText(
        'После готовности сервера открывается внешнее окно терминала с агентом.',
      ),
    ).toBeInTheDocument()

    const save = screen.getByRole('button', { name: 'Сохранить' })
    await waitFor(() => expect(save).toBeEnabled())
    await user.click(save)
    await waitFor(() => expect(create).toHaveBeenCalledTimes(1))
    const request = create.mock.calls[0]?.[0] as ProfileRequest
    expect(request).toMatchObject({
      sandbox: { mode: 'terminal' },
      launch: { openClient: 'terminal' },
    })
  })

  it('без провайдеров выбор выключен с пояснением', async () => {
    // GET /providers недоступен: форма берёт имена из дерева файлов
    vi.spyOn(api, 'listProviders').mockRejectedValue(new Error('no core'))
    vi.spyOn(api, 'libraryFiles').mockResolvedValue({
      name: 'library',
      path: '',
      kind: 'dir',
      children: [
        {
          name: 'providers',
          path: 'providers',
          kind: 'dir',
          children: [],
        },
      ],
    })
    renderAt('/runs/new')
    expect(
      await screen.findByRole('heading', { name: 'Новый профиль запуска' }),
    ).toBeInTheDocument()
    const provider = screen.getByLabelText('Провайдер')
    await waitFor(() => expect(provider).toBeDisabled())
    expect(
      screen.getByText('В библиотеке нет провайдеров — выбор недоступен'),
    ).toBeInTheDocument()
  })

  it('ошибки полей показываются на лету и блокируют сохранение', async () => {
    const user = userEvent.setup()
    renderAt('/runs/new')
    await screen.findByRole('heading', { name: 'Новый профиль запуска' })

    await user.type(screen.getByLabelText('Идентификатор'), 'my-profile')
    await user.type(screen.getByLabelText('CPU'), '0')
    expect(
      await screen.findByText('CPU — целое число больше нуля'),
    ).toBeInTheDocument()
    await user.type(screen.getByLabelText('Память'), '256m')
    expect(await screen.findByText('Память не меньше 512m')).toBeInTheDocument()
    await user.type(screen.getByLabelText('Порт сервера'), '70000')
    expect(
      await screen.findByText('Порт — целое число от 1 до 65535'),
    ).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Сохранить' })).toBeDisabled()
  })
})
