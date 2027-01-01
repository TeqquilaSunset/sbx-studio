// Тесты формы профиля запуска: первое поле — название, идентификатор из
// названия, две колонки, «Дополнительно», ошибки после ввода, полоса
// действий, черновик, три клиента после запуска; сохранены сценарии
// предупреждений о папках, занятости имени и портов, провайдеров и образов.
// Требование: FR-PRF-14 — «Сохранить и запустить».

import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { RouterProvider, createMemoryHistory } from '@tanstack/react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'

import '@/app/i18n-namespaces'
import { i18n } from '@/app/i18n'
import { createAppRouter } from '@/app/router'
import { api } from '@/shared/api'
import type { Operation, ProfileRequest } from '@/shared/api/contracts'
import type {
  PortMapping,
  SandboxSummary,
} from '@/shared/api/domains/sandboxes'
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

function launchOperation(): Operation {
  return {
    id: 'op-launch',
    type: 'profile.launch',
    status: 'succeeded',
    title: { code: 'op.profile.launch', params: { id: 'zapusk' } },
    object: 'zapusk',
    queueClass: 'sandbox:zapusk',
    createdAt: '2026-12-28T10:00:00.000Z',
    startedAt: '2026-12-28T10:00:00.000Z',
    finishedAt: '2026-12-28T10:00:01.000Z',
    steps: [],
    progress: null,
    cancellable: false,
    logSize: 0,
    logLines: 0,
    error: null,
  }
}

function extraDetails(): HTMLElement {
  const summary = screen.getByText('Дополнительно — необязательно')
  const details = summary.closest('details')
  if (details === null) throw new Error('Раздел «Дополнительно» не найден')
  return details
}

async function openExtra(user: ReturnType<typeof userEvent.setup>) {
  if (!extraDetails().hasAttribute('open')) {
    await user.click(screen.getByText('Дополнительно — необязательно'))
  }
}

afterEach(async () => {
  await i18n.changeLanguage('ru')
  resetMockSettings()
  window.sessionStorage.clear()
  __resetDraftStorageForTests()
  vi.restoreAllMocks()
})

describe('ProfileForm', () => {
  it('на только что открытой форме нет ошибок, «Сохранить» выключена без изменений', async () => {
    renderAt('/runs/new')
    expect(
      await screen.findByRole('heading', { name: 'Новый профиль запуска' }),
    ).toBeInTheDocument()

    const save = screen.getByRole('button', { name: 'Сохранить' })
    expect(save).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Назад' })).toBeInTheDocument()
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.queryByRole('button', { name: /^Ошибк/ })).toBeNull()
  })

  it('первое поле — «Название»; идентификатор складывается из названия и правится вручную', async () => {
    const user = userEvent.setup()
    renderAt('/runs/new')
    await screen.findByRole('heading', { name: 'Новый профиль запуска' })

    const title = screen.getByLabelText('Название')
    const id = screen.getByLabelText('Идентификатор')
    expect(
      title.compareDocumentPosition(id) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy()
    expect(
      screen.getByText(/Имя файла профиля\. Складывается из названия/),
    ).toBeInTheDocument()

    await user.type(title, 'Мой профиль')
    expect(id).toHaveValue('moi-profil')

    await user.clear(id)
    await user.type(id, 'my-own')
    expect(id).toHaveValue('my-own')
    await user.type(title, ' другой')
    expect(id).toHaveValue('my-own')
  })

  it('занятый идентификатор получает суффикс -2', async () => {
    const user = userEvent.setup()
    renderAt('/runs/new')
    await screen.findByRole('heading', { name: 'Новый профиль запуска' })

    await user.type(screen.getByLabelText('Название'), 'Demo Opencode')
    const id = screen.getByLabelText('Идентификатор')
    await waitFor(() => expect(id).toHaveValue('demo-opencode-2'))
  })

  it('«Дополнительно» свёрнуто на новой форме', async () => {
    renderAt('/runs/new')
    await screen.findByRole('heading', { name: 'Новый профиль запуска' })
    expect(extraDetails()).not.toHaveAttribute('open')
  })

  it('импортирует переменные из файла с предпросмотром и поясняет момент применения', async () => {
    const user = userEvent.setup()
    renderAt('/runs/new')
    await screen.findByRole('heading', { name: 'Новый профиль запуска' })
    await openExtra(user)

    expect(
      screen.getByText(
        'Переменные применяются при создании песочницы; для существующей — после пересоздания.',
      ),
    ).toBeInTheDocument()
    await user.click(
      screen.getByRole('button', { name: 'Добавить переменную' }),
    )
    await user.type(screen.getByLabelText('Ключ переменной 1'), 'EXISTING')
    await user.type(screen.getByLabelText('Значение переменной 1'), 'old')

    await user.click(
      screen.getByRole('button', { name: 'Импортировать из файла…' }),
    )
    const dialog = await screen.findByRole('dialog', {
      name: 'Импорт переменных из файла',
    })
    const content = `FOO=bar
EXISTING=new
# comment
BROKEN
`
    const file = new File([content], '.env', { type: 'text/plain' })
    Object.defineProperty(file, 'text', { value: async () => content })
    await user.upload(
      within(dialog).getByLabelText('Выбрать файл…') as HTMLInputElement,
      file,
    )
    expect(
      await within(dialog).findByText('Выбран файл: .env'),
    ).toBeInTheDocument()
    expect(
      within(dialog).getByText('Строк к добавлению: 2'),
    ).toBeInTheDocument()
    expect(within(dialog).getByText('FOO')).toBeInTheDocument()
    expect(within(dialog).getByText('bar')).toBeInTheDocument()

    await user.click(
      within(dialog).getByRole('button', { name: 'Добавить в таблицу' }),
    )
    await waitFor(() =>
      expect(
        screen.queryByRole('dialog', {
          name: 'Импорт переменных из файла',
        }),
      ).not.toBeInTheDocument(),
    )
    expect(screen.getByLabelText('Ключ переменной 1')).toHaveValue('EXISTING')
    expect(screen.getByLabelText('Значение переменной 1')).toHaveValue('new')
    expect(screen.getByLabelText('Ключ переменной 2')).toHaveValue('FOO')
    expect(screen.getByLabelText('Значение переменной 2')).toHaveValue('bar')
    expect(screen.queryByText('Переменная «EXISTING» уже задана')).toBeNull()
  })

  it('Ctrl+Enter в импорте переменных применяет строки, только когда они есть', async () => {
    const user = userEvent.setup()
    renderAt('/runs/new')
    await screen.findByRole('heading', { name: 'Новый профиль запуска' })
    await openExtra(user)
    await user.click(
      screen.getByRole('button', { name: 'Импортировать из файла…' }),
    )
    const dialog = await screen.findByRole('dialog', {
      name: 'Импорт переменных из файла',
    })
    dialog.focus()
    await user.keyboard('{Control>}{Enter}{/Control}')
    expect(
      screen.getByRole('dialog', { name: 'Импорт переменных из файла' }),
    ).toBeInTheDocument()

    const content = 'FOO=bar\n'
    const file = new File([content], '.env', { type: 'text/plain' })
    Object.defineProperty(file, 'text', { value: async () => content })
    await user.upload(
      within(dialog).getByLabelText('Выбрать файл…') as HTMLInputElement,
      file,
    )
    await within(dialog).findByText('Строк к добавлению: 1')
    dialog.focus()
    await user.keyboard('{Control>}{Enter}{/Control}')
    await waitFor(() =>
      expect(
        screen.queryByRole('dialog', { name: 'Импорт переменных из файла' }),
      ).not.toBeInTheDocument(),
    )
    expect(screen.getByLabelText('Ключ переменной 1')).toHaveValue('FOO')
  })

  it('«Дополнительно» раскрывается, если у профиля задана переменная', async () => {
    const base = await api.readProfile('demo-opencode')
    vi.spyOn(api, 'readProfile').mockResolvedValue({
      ...base,
      profile: {
        ...base.profile,
        sandbox: {
          ...base.profile.sandbox,
          mode: 'server',
          env: { KEY: 'value' },
          clone: false,
          ephemeral: false,
        },
      },
    })
    renderAt('/runs/demo-opencode')
    await screen.findByRole('heading', { name: 'Профиль: OpenCode' })
    expect(extraDetails()).toHaveAttribute('open')
    expect(await screen.findByLabelText('Значение переменной 1')).toHaveValue(
      'value',
    )
  })

  it('«Дополнительно» раскрывается, если у профиля задан порт', async () => {
    const base = await api.readProfile('demo-opencode')
    vi.spyOn(api, 'readProfile').mockResolvedValue({
      ...base,
      profile: {
        ...base.profile,
        sandbox: {
          ...base.profile.sandbox,
          mode: 'server',
          ports: [{ sandbox: 4096, host: 4097 }],
          clone: false,
          ephemeral: false,
        },
      },
    })
    renderAt('/runs/demo-opencode')
    await screen.findByRole('heading', { name: 'Профиль: OpenCode' })
    expect(extraDetails()).toHaveAttribute('open')
    expect(await screen.findByLabelText('Порт песочницы 1')).toHaveValue('4096')
  })

  it('ошибка появляется после ввода неверного CPU; в полосе — «Ошибка: 1», клик ведёт к полю', async () => {
    const user = userEvent.setup()
    renderAt('/runs/new')
    await screen.findByRole('heading', { name: 'Новый профиль запуска' })

    expect(screen.queryByText('CPU — целое число больше нуля')).toBeNull()
    const cpu = screen.getByLabelText('CPU')
    await user.type(cpu, 'abc')
    expect(
      await screen.findByText('CPU — целое число больше нуля'),
    ).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Сохранить' })).toBeDisabled()

    const errorButton = screen.getByRole('button', { name: 'Ошибка: 1' })
    await user.click(errorButton)
    expect(cpu).toHaveFocus()
  })

  it('ошибки полей показываются на лету и блокируют сохранение', async () => {
    const user = userEvent.setup()
    renderAt('/runs/new')
    await screen.findByRole('heading', { name: 'Новый профиль запуска' })
    await openExtra(user)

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
    expect(
      screen.getByRole('button', { name: 'Ошибки: 3' }),
    ).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Сохранить' })).toBeDisabled()
  })

  it('клик по ошибке в «Дополнительно» раскрывает раздел и фокусирует поле', async () => {
    const user = userEvent.setup()
    renderAt('/runs/new')
    await screen.findByRole('heading', { name: 'Новый профиль запуска' })
    await openExtra(user)

    await user.click(screen.getByRole('button', { name: 'Добавить порт' }))
    const sandboxPort = screen.getByLabelText('Порт песочницы 1')
    await user.type(sandboxPort, '70000')
    await user.click(screen.getByRole('button', { name: 'Ошибка: 1' }))
    await waitFor(() => expect(sandboxPort).toHaveFocus())
    expect(extraDetails()).toHaveAttribute('open')
  })

  it('создаёт профиль со всеми полями и остаётся в форме профиля', async () => {
    const user = userEvent.setup()
    const base = await api.readProfile('demo-opencode')
    const create = vi.spyOn(api, 'createProfile').mockResolvedValue(base)
    const router = renderAt('/runs/new')

    expect(
      await screen.findByRole('heading', { name: 'Новый профиль запуска' }),
    ).toBeInTheDocument()
    const save = screen.getByRole('button', { name: 'Сохранить' })
    expect(save).toBeDisabled()

    await user.type(screen.getByLabelText('Название'), 'Мой профиль')
    const idInput = screen.getByLabelText('Идентификатор')
    expect(idInput).toHaveValue('moi-profil')
    await user.clear(idInput)
    await user.type(idInput, 'my-profile')

    await user.selectOptions(screen.getByLabelText(/^Образ/), 'opencode')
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

    await openExtra(user)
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
    // Место пароля сервера — настройка приложения (T-3.11.14): в профиле его не выбирают
    expect(screen.queryByLabelText('Хранение пароля')).toBeNull()
    expect(
      screen.getByText(
        'Пароль сервера агента генерируется при первом запуске и хранится в хранилище учётных данных ОС — это общая настройка приложения.',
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
      server: { port: 4098 },
      autostart: false,
    })
    expect(request.server).toEqual({ port: 4098 })
    expect(request.library).not.toBeNull()
    // Действие сохранения не уводит со страницы (FR-NAV-05): новый профиль
    // открывается по своему адресу заменой записи; в полосе — «Сохранено»
    await waitFor(() =>
      expect(router.state.location.pathname).toBe('/runs/demo-opencode'),
    )
    expect(await screen.findByText('Сохранено')).toBeInTheDocument()
  })

  it('«Сохранить и запустить» создаёт профиль, подаёт запуск и ведёт на карточку', async () => {
    const user = userEvent.setup()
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
      .mockResolvedValue(launchOperation())
    const router = renderAt('/runs/new')
    await screen.findByRole('heading', { name: 'Новый профиль запуска' })

    await user.type(screen.getByLabelText('Название'), 'Запуск')
    await user.selectOptions(screen.getByLabelText(/^Образ/), 'opencode')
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

  it('с ?launch=1 основное действие — «Сохранить и запустить», «Сохранить» остаётся', async () => {
    const user = userEvent.setup()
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
    const launch = vi.spyOn(api, 'launchProfile')
    const router = renderAt('/runs/new?launch=1')
    await screen.findByRole('heading', { name: 'Новый профиль запуска' })

    expect(
      screen.getByRole('button', { name: 'Сохранить и запустить' }),
    ).toBeInTheDocument()
    await user.type(screen.getByLabelText('Название'), 'Запуск')
    await user.selectOptions(screen.getByLabelText(/^Образ/), 'opencode')
    const save = screen.getByRole('button', { name: 'Сохранить' })
    await waitFor(() => expect(save).toBeEnabled())
    await user.click(save)

    await waitFor(() => expect(create).toHaveBeenCalledTimes(1))
    const request = create.mock.calls[0]?.[0] as ProfileRequest
    expect(launch).not.toHaveBeenCalled()
    await waitFor(() =>
      expect(router.state.location.pathname).toBe(`/runs/${request.id}`),
    )
  })

  it('черновик переживает уход со страницы и исчезает после сохранения', async () => {
    const user = userEvent.setup()
    const base = await api.readProfile('demo-opencode')
    const create = vi.spyOn(api, 'createProfile').mockResolvedValue(base)
    const router = renderAt('/runs/new')
    await screen.findByRole('heading', { name: 'Новый профиль запуска' })

    await user.type(screen.getByLabelText('Название'), 'Мой профиль')
    expect(screen.getByLabelText('Идентификатор')).toHaveValue('moi-profil')

    await user.click(screen.getByRole('button', { name: 'Назад' }))
    await waitFor(() => expect(router.state.location.pathname).toBe('/runs'))

    await router.navigate({ to: '/runs/new' })
    await screen.findByRole('heading', { name: 'Новый профиль запуска' })
    await waitFor(() =>
      expect(screen.getByLabelText('Название')).toHaveValue('Мой профиль'),
    )
    expect(screen.getByLabelText('Идентификатор')).toHaveValue('moi-profil')

    await user.selectOptions(screen.getByLabelText(/^Образ/), 'opencode')
    const save = screen.getByRole('button', { name: 'Сохранить' })
    await waitFor(() => expect(save).toBeEnabled())
    await user.click(save)
    await waitFor(() => expect(create).toHaveBeenCalledTimes(1))
    await waitFor(() =>
      expect(router.state.location.pathname).toBe('/runs/demo-opencode'),
    )

    await router.navigate({ to: '/runs/new' })
    await screen.findByRole('heading', { name: 'Новый профиль запуска' })
    await waitFor(() =>
      expect(screen.getByLabelText('Название')).toHaveValue(''),
    )
    expect(screen.getByLabelText('Идентификатор')).toHaveValue('')
  })

  it('место пароля — настройка приложения: файл профиля сопровождается предупреждением', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'getSettings').mockResolvedValue({
      ...(await api.getSettings()),
      serverPasswordStore: 'file',
    })
    const base = await api.readProfile('demo-opencode')
    const create = vi.spyOn(api, 'createProfile').mockResolvedValue(base)
    renderAt('/runs/new')

    await screen.findByRole('heading', { name: 'Новый профиль запуска' })
    await openExtra(user)
    expect(
      await screen.findByText(
        'Пароль сервера агента генерируется при первом запуске и хранится в файле профиля — это общая настройка приложения.',
      ),
    ).toBeInTheDocument()
    expect(
      await screen.findByText(
        'Место хранения «Файл профиля» записывает пароль сервера в файл профиля на диске.',
      ),
    ).toHaveAttribute('role', 'alert')
    // Настройка меняется в «Настройках» — оттуда же ведёт ссылка
    expect(screen.getByRole('link', { name: 'Изменить' })).toHaveAttribute(
      'href',
      '/settings',
    )

    await user.type(screen.getByLabelText('Идентификатор'), 'file-profile')
    await user.selectOptions(screen.getByLabelText(/^Образ/), 'opencode')
    await user.type(screen.getByLabelText('Порт сервера'), '4098')
    const save = screen.getByRole('button', { name: 'Сохранить' })
    await waitFor(() => expect(save).toBeEnabled())
    await user.click(save)
    await waitFor(() => expect(create).toHaveBeenCalledTimes(1))
    const request = create.mock.calls[0]?.[0] as ProfileRequest
    // В запросе профиля места хранения нет — его знает настройка
    expect(request.server).toEqual({ port: 4098 })
  })

  it('при правке профиля с существующей песочницей предупреждает, когда применятся изменения', async () => {
    const base = await api.readProfile('demo-opencode')
    vi.spyOn(api, 'readProfile').mockResolvedValue(base)
    vi.spyOn(api, 'listSandboxes').mockResolvedValue([
      {
        name: 'demo-opencode',
        id: 'sbx-demo',
        agent: 'opencode',
        status: 'stopped',
        lastUsedAt: '2026-12-20T20:29:06Z',
        mounts: [],
        workspaces: [],
        createdAt: '2026-12-20T14:57:23Z',
        detached: false,
        cpus: null,
        memory: null,
        memoryMib: null,
      },
    ])
    renderAt('/runs/demo-opencode')
    await screen.findByRole('heading', { name: 'Профиль: OpenCode' })

    const banner = await screen.findByTestId('profile-sandbox-banner')
    expect(
      within(banner).getByText(
        'Изменения применятся при следующем создании песочницы. Чтобы применить их сейчас, удалите песочницу demo-opencode и запустите профиль заново.',
      ),
    ).toBeInTheDocument()
    expect(
      within(banner).getByText(
        /пароль и порт сервера — после перезапуска песочницы/,
      ),
    ).toBeInTheDocument()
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
    const save = screen.getByRole('button', { name: 'Сохранить' })
    await waitFor(() => expect(save).toBeEnabled())
    await user.click(save)
    await waitFor(() => expect(update).toHaveBeenCalledTimes(1))
    const [profileId, request] = update.mock.calls[0] ?? []
    expect(profileId).toBe('demo-opencode')
    expect(request).toMatchObject({
      id: 'demo-opencode',
      title: 'Новое имя',
      image: 'opencode',
    })
    // Правка существующего профиля остаётся на форме и показывает «Сохранено»
    await waitFor(() =>
      expect(screen.getByText('Сохранено')).toBeInTheDocument(),
    )
    expect(router.state.location.pathname).toBe('/runs/demo-opencode')
  })

  it('режим и клиент «Терминал с агентом» сохраняются в запросе', async () => {
    const user = userEvent.setup()
    const base = await api.readProfile('demo-opencode')
    const create = vi.spyOn(api, 'createProfile').mockResolvedValue(base)
    renderAt('/runs/new')
    await screen.findByRole('heading', { name: 'Новый профиль запуска' })

    await user.type(screen.getByLabelText('Идентификатор'), 'term-profile')
    await user.selectOptions(screen.getByLabelText(/^Образ/), 'opencode')

    const mode = screen.getByLabelText('Режим')
    await user.selectOptions(mode, 'terminal')
    expect(mode).toHaveValue('terminal')

    await openExtra(user)
    const openClient = screen.getByLabelText('Открыть клиента')
    expect(
      (openClient as HTMLSelectElement).querySelector(
        'option[value="terminal"]',
      ),
    ).not.toBeDisabled()
    await user.selectOptions(openClient, 'terminal')
    expect(openClient).toHaveValue('terminal')
    expect(
      screen.getByText(/После готовности сервера открывается/),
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

  it('в выборе «Открыть клиента» три пункта и нет обещаний следующей версии', async () => {
    const user = userEvent.setup()
    renderAt('/runs/new')
    await screen.findByRole('heading', { name: 'Новый профиль запуска' })
    await openExtra(user)

    const openClient = screen.getByLabelText('Открыть клиента')
    const options = within(openClient).getAllByRole('option')
    expect(options.map((option) => option.getAttribute('value'))).toEqual([
      'browser',
      'terminal',
      'none',
    ])
    expect(options.map((option) => option.textContent)).toEqual([
      'Браузер',
      'Терминал с агентом',
      'Не открывать',
    ])
    expect(screen.queryByText(/следующей версии/)).toBeNull()
  })

  it('удалённый клиент сохранённого профиля показывается как «Не открывать» и сохраняется как none', async () => {
    const user = userEvent.setup()
    const base = await api.readProfile('demo-opencode')
    vi.spyOn(api, 'readProfile').mockResolvedValue({
      ...base,
      profile: {
        ...base.profile,
        launch: {
          ...base.profile.launch,
          buildIfMissing: true,
          workspaceLink: true,
          openClient: 'embedded',
        },
      },
    })
    const update = vi.spyOn(api, 'updateProfile').mockResolvedValue(base)
    renderAt('/runs/demo-opencode')
    await screen.findByRole('heading', { name: 'Профиль: OpenCode' })

    expect(screen.getByLabelText('Открыть клиента')).toHaveValue('none')
    await user.type(screen.getByLabelText('Название'), '!')
    const save = screen.getByRole('button', { name: 'Сохранить' })
    await waitFor(() => expect(save).toBeEnabled())
    await user.click(save)
    await waitFor(() => expect(update).toHaveBeenCalledTimes(1))
    const [, request] = update.mock.calls[0] ?? []
    expect(request?.launch?.openClient).toBe('none')
  })

  it('подсказка версии без числа до выбора образа и с версией после выбора', async () => {
    const user = userEvent.setup()
    renderAt('/runs/new')
    await screen.findByRole('heading', { name: 'Новый профиль запуска' })

    expect(
      screen.getByText(/^Необязательно\. Пусто — версия из образа\.$/),
    ).toBeInTheDocument()
    expect(screen.queryByText(/версия из образа \(/)).toBeNull()

    await user.selectOptions(screen.getByLabelText(/^Образ/), 'dotnet10')
    await waitFor(() =>
      expect(
        screen.getByText(/Пусто — версия из образа \(1\.0\.0\)\./),
      ).toBeInTheDocument(),
    )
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
      screen.getByText(/В библиотеке нет провайдеров — выбор недоступен/),
    ).toBeInTheDocument()
  })

  it('проверяет имя песочницы на лету и не даёт сохранить недопустимое', async () => {
    const user = userEvent.setup()
    renderAt('/runs/new')
    await screen.findByRole('heading', { name: 'Новый профиль запуска' })

    await user.type(screen.getByLabelText('Название'), 'Мой профиль')
    await user.selectOptions(screen.getByLabelText(/^Образ/), 'opencode')
    const sandboxName = screen.getByLabelText('Имя песочницы')
    await user.clear(sandboxName)
    await user.type(sandboxName, 'bad name')
    expect(
      await screen.findByText(
        'В имени допустимы только ASCII-буквы, цифры, дефисы и точки',
      ),
    ).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Сохранить' })).toBeDisabled()
    expect(
      screen.getByRole('button', { name: 'Ошибка: 1' }),
    ).toBeInTheDocument()

    await user.clear(sandboxName)
    await user.type(sandboxName, 'default')
    expect(
      await screen.findByText(
        'Имя зарезервировано (default или имя устройства Windows)',
      ),
    ).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Сохранить' })).toBeDisabled()

    await user.clear(sandboxName)
    await user.type(sandboxName, 'my-sandbox')
    expect(
      screen.queryByText(
        'Имя зарезервировано (default или имя устройства Windows)',
      ),
    ).toBeNull()
    expect(screen.getByRole('button', { name: 'Сохранить' })).toBeEnabled()
  })

  it('предупреждает о сетевой и облачной папках и требует продолжения', async () => {
    const user = userEvent.setup()
    const base = await api.readProfile('demo-opencode')
    const create = vi.spyOn(api, 'createProfile').mockResolvedValue(base)
    renderAt('/runs/new')
    await screen.findByRole('heading', { name: 'Новый профиль запуска' })
    await user.type(screen.getByLabelText('Название'), 'Warn Profile')
    await user.selectOptions(screen.getByLabelText(/^Образ/), 'opencode')

    await user.type(
      screen.getByLabelText('Основная папка'),
      '\\\\server\\share',
    )
    expect(await screen.findByText('Сетевая папка')).toBeInTheDocument()
    expect(screen.getByText(/находится на сетевом диске/)).toBeInTheDocument()
    const save = screen.getByRole('button', { name: 'Сохранить' })
    expect(save).toBeDisabled()
    await user.click(screen.getByRole('button', { name: 'Продолжить' }))
    await waitFor(() =>
      expect(screen.queryByText('Сетевая папка')).not.toBeInTheDocument(),
    )
    await waitFor(() => expect(save).toBeEnabled())

    await user.clear(screen.getByLabelText('Основная папка'))
    await user.type(
      screen.getByLabelText('Основная папка'),
      'C:/work/OneDrive/proj',
    )
    expect(
      await screen.findByText('Папка в облачной синхронизации'),
    ).toBeInTheDocument()
    expect(screen.getByText(/синхронизируется с облаком/)).toBeInTheDocument()
    expect(save).toBeDisabled()
    await user.click(screen.getByRole('button', { name: 'Продолжить' }))
    await waitFor(() => expect(save).toBeEnabled())

    await user.click(save)
    await waitFor(() => expect(create).toHaveBeenCalledTimes(1))
    const request = create.mock.calls[0]?.[0] as ProfileRequest
    expect(request.id).toBe('warn-profile')
    expect(request.sandbox?.workspaces?.primary).toBe('C:/work/OneDrive/proj')
  })

  it('подсказывает о занятом имени песочницы и не блокирует сохранение', async () => {
    const user = userEvent.setup()
    const base = await api.readProfile('demo-opencode')
    const create = vi.spyOn(api, 'createProfile').mockResolvedValue(base)
    // Занятое имя совпадает с именем по умолчанию (имя образа)
    vi.spyOn(api, 'listSandboxes').mockResolvedValue([
      {
        name: 'opencode',
        id: 'sbx-oc',
        agent: 'opencode',
        status: 'stopped',
        lastUsedAt: '2026-12-20T20:29:06Z',
        mounts: [],
        workspaces: [],
        createdAt: '2026-12-20T14:57:23Z',
        detached: false,
        cpus: null,
        memory: null,
        memoryMib: null,
      },
    ])
    vi.spyOn(api, 'listSandboxPorts').mockResolvedValue([])
    renderAt('/runs/new')
    await screen.findByRole('heading', { name: 'Новый профиль запуска' })

    await user.type(screen.getByLabelText('Идентификатор'), 'taken-profile')
    await user.selectOptions(screen.getByLabelText(/^Образ/), 'opencode')
    expect(screen.getByLabelText('Имя песочницы')).toHaveValue('opencode')
    expect(
      await screen.findByText('Песочница «opencode» уже есть'),
    ).toBeInTheDocument()
    // Подсказка некритичная: сохранение доступно
    const save = screen.getByRole('button', { name: 'Сохранить' })
    await waitFor(() => expect(save).toBeEnabled())

    // Свободное имя убирает подсказку
    await user.type(screen.getByLabelText('Имя песочницы'), '{selectAll}own')
    await waitFor(() =>
      expect(
        screen.queryByText('Песочница «opencode» уже есть'),
      ).not.toBeInTheDocument(),
    )
    await user.click(save)
    await waitFor(() => expect(create).toHaveBeenCalledTimes(1))
  })

  describe('занятость порта хоста', () => {
    // Работающая песочница «busy» с опубликованным портом 4096: источник
    // подсказок о занятости порта
    function mockOccupied() {
      const busy: SandboxSummary = {
        name: 'busy',
        id: 'sbx-busy',
        agent: 'shell',
        status: 'running',
        lastUsedAt: '2026-12-20T20:29:06Z',
        mounts: [],
        workspaces: [],
        createdAt: '2026-12-20T14:57:23Z',
        detached: false,
        cpus: null,
        memory: null,
        memoryMib: null,
      }
      const ports: PortMapping[] = [
        {
          hostIp: '127.0.0.1',
          hostPort: 4096,
          sandboxPort: 4096,
          protocol: 'tcp4',
          inactive: false,
        },
      ]
      vi.spyOn(api, 'listSandboxes').mockResolvedValue([busy])
      vi.spyOn(api, 'listSandboxPorts').mockResolvedValue(ports)
    }

    it('называет песочницу, занявшую порт хоста: строка портов и порт сервера', async () => {
      const user = userEvent.setup()
      const base = await api.readProfile('demo-opencode')
      vi.spyOn(api, 'createProfile').mockResolvedValue(base)
      mockOccupied()
      renderAt('/runs/new')
      await screen.findByRole('heading', { name: 'Новый профиль запуска' })
      await user.type(screen.getByLabelText('Название'), 'Busy Port')
      await user.selectOptions(screen.getByLabelText(/^Образ/), 'opencode')
      await openExtra(user)

      await user.click(screen.getByRole('button', { name: 'Добавить порт' }))
      await user.type(screen.getByLabelText('Порт песочницы 1'), '4096')
      expect(
        await screen.findByText(
          'Порт 4096 на этой машине уже занят песочницей «busy»',
        ),
      ).toBeInTheDocument()

      await user.type(screen.getByLabelText('Порт сервера'), '4096')
      expect(
        screen.getAllByText(
          'Порт 4096 на этой машине уже занят песочницей «busy»',
        ),
      ).toHaveLength(2)
      // Подсказки некритичные: сохранение доступно
      await waitFor(() =>
        expect(screen.getByRole('button', { name: 'Сохранить' })).toBeEnabled(),
      )
    })
  })

  it('образ из ?image= применяется к черновику без образа', async () => {
    writeDraft('lib-1a2b3c4d', 'profile:new', {
      title: 'Мой черновик',
      image: '',
      sandboxName: '',
    })
    renderAt('/runs/new?image=opencode')
    await screen.findByRole('heading', { name: 'Новый профиль запуска' })

    expect(await screen.findByLabelText('Название')).toHaveValue('Мой черновик')
    await waitFor(() =>
      expect(screen.getByLabelText(/^Образ/)).toHaveValue('opencode'),
    )
    expect(screen.getByLabelText('Имя песочницы')).toHaveValue('opencode')
    expect(screen.queryByTestId('profile-image-conflict')).toBeNull()
  })

  it('черновик с другим образом: баннер «Черновик содержит другой образ» и выбор', async () => {
    const user = userEvent.setup()
    writeDraft('lib-1a2b3c4d', 'profile:new', {
      title: 'Мой черновик',
      image: 'dotnet10',
      sandboxName: 'dotnet10',
    })
    renderAt('/runs/new?image=opencode')
    await screen.findByRole('heading', { name: 'Новый профиль запуска' })

    const banner = await screen.findByTestId('profile-image-conflict')
    expect(
      within(banner).getByText('Черновик содержит другой образ'),
    ).toBeInTheDocument()
    await waitFor(() =>
      expect(screen.getByLabelText(/^Образ/)).toHaveValue('dotnet10'),
    )
    expect(screen.getByLabelText('Название')).toHaveValue('Мой черновик')

    await user.click(
      within(banner).getByRole('button', {
        name: 'Использовать образ из ссылки (opencode)',
      }),
    )
    expect(screen.getByLabelText(/^Образ/)).toHaveValue('opencode')
    expect(screen.getByLabelText('Имя песочницы')).toHaveValue('opencode')
    expect(screen.queryByTestId('profile-image-conflict')).toBeNull()
  })

  it('без образов библиотеки подсказка ведёт в «Образы» — создать образ', async () => {
    vi.spyOn(api, 'listImages').mockResolvedValue([])
    renderAt('/runs/new')

    const link = await screen.findByRole('link', { name: 'Создать образ' })
    expect(link).toHaveAttribute('href', '/images')
    expect(screen.getByText('В библиотеке нет образов.')).toBeInTheDocument()
    expect(screen.getByLabelText(/^Образ/)).toBeDisabled()
  })

  it('без образов в упрощённом режиме подсказка ведёт в хранилища: раздел «Образы» скрыт', async () => {
    vi.spyOn(api, 'getSettings').mockResolvedValue({
      ...(await api.getSettings()),
      simpleInterface: true,
    })
    vi.spyOn(api, 'listImages').mockResolvedValue([])
    renderAt('/runs/new')

    const link = await screen.findByRole('link', { name: 'Открыть хранилища' })
    expect(link).toHaveAttribute('href', '/distribution/stores')
    expect(screen.queryByRole('link', { name: 'Создать образ' })).toBeNull()
    expect(screen.queryByText(/разделе «Образы»/)).toBeNull()
  })
})
