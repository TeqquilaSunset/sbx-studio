// Тесты экрана запусков: карточка профиля, пустое состояние и подтверждение
// удаления класса 2 с перечнем того, что пропадёт.

import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { RouterProvider, createMemoryHistory } from '@tanstack/react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'

import '@/app/i18n-namespaces'
import { i18n } from '@/app/i18n'
import { createAppRouter } from '@/app/router'
import { api } from '@/shared/api'
import type {
  Operation,
  ProfileExport,
  ProfileImportResult,
  ProfileView,
} from '@/shared/api/contracts'
import { resetMockSettings } from '@/shared/api/mock/mock-api'

const downloadText = vi.hoisted(() => vi.fn())
vi.mock('@/shared/lib/download-text', () => ({ downloadText }))

function renderRuns() {
  const history = createMemoryHistory({ initialEntries: ['/runs'] })
  const router = createAppRouter(history)
  render(<RouterProvider router={router} />)
  return router
}

afterEach(async () => {
  await i18n.changeLanguage('ru')
  resetMockSettings()
  vi.restoreAllMocks()
  downloadText.mockReset()
})

describe('RunsPage', () => {
  it('карточка профиля: образ, папки, режим, провайдер, состояние и действия', async () => {
    const user = userEvent.setup()
    const del = vi.spyOn(api, 'deleteProfile').mockResolvedValue(undefined)
    renderRuns()

    const card = await screen.findByTestId('profile-card')
    expect(card).toHaveAttribute('data-profile-id', 'demo-opencode')
    expect(
      within(card).getByRole('heading', { name: 'OpenCode' }),
    ).toBeInTheDocument()
    expect(within(card).getByText('opencode')).toBeInTheDocument()
    expect(within(card).getByText('C:/work/demo')).toBeInTheDocument()
    expect(within(card).getByText('Сервер и клиент')).toBeInTheDocument()
    expect(within(card).getByText('из образа')).toBeInTheDocument()
    expect(within(card).getByText('не создана')).toBeInTheDocument()
    expect(
      within(card).getByRole('button', { name: 'Запустить' }),
    ).toBeInTheDocument()
    expect(
      within(card).getByRole('button', { name: 'Изменить' }),
    ).toBeInTheDocument()
    expect(
      within(card).queryByRole('link', { name: 'Открыть клиента' }),
    ).not.toBeInTheDocument()

    await user.click(within(card).getByRole('button', { name: /^Ещё: / }))
    await user.click(within(card).getByRole('menuitem', { name: 'Удалить…' }))
    const dialog = await screen.findByRole('dialog', {
      name: 'Удалить профиль «OpenCode»?',
    })
    expect(
      within(dialog).getByText('Профиль запуска «OpenCode» и его настройки'),
    ).toBeInTheDocument()
    expect(
      within(dialog).getByText('Сохранённый пароль сервера этого профиля'),
    ).toBeInTheDocument()
    expect(
      within(dialog).getByText('Песочница «demo-opencode» не удаляется'),
    ).toBeInTheDocument()
    await user.click(within(dialog).getByRole('button', { name: 'Удалить' }))
    await waitFor(() => expect(del).toHaveBeenCalledWith('demo-opencode'))
    await waitFor(() =>
      expect(
        screen.queryByRole('dialog', {
          name: 'Удалить профиль «OpenCode»?',
        }),
      ).not.toBeInTheDocument(),
    )
  })

  it('пустое состояние ведёт к созданию профиля', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'listProfiles').mockResolvedValue({
      profiles: [],
      unreadableFiles: [],
    })
    const router = renderRuns()

    expect(
      await screen.findByText('Профилей запуска пока нет'),
    ).toBeInTheDocument()
    const createButton = screen.getByRole('button', {
      name: 'Создать профиль',
    })
    await user.click(createButton)
    await waitFor(() =>
      expect(router.state.location.pathname).toBe('/runs/new'),
    )
  })

  it('работающий профиль показывает адрес и кнопку открытия клиента', async () => {
    const view: ProfileView = {
      profile: (await api.readProfile('demo-opencode')).profile,
      sandbox: { name: 'demo-opencode', state: 'running', agent: 'opencode' },
      address: 'http://127.0.0.1:4096',
    }
    vi.spyOn(api, 'listProfiles').mockResolvedValue({
      profiles: [view],
      unreadableFiles: [],
    })
    renderRuns()

    const card = await screen.findByTestId('profile-card')
    expect(within(card).getByText('работает')).toBeInTheDocument()
    const link = within(card).getByRole('link', {
      name: 'http://127.0.0.1:4096',
    })
    expect(link).toHaveAttribute('href', 'http://127.0.0.1:4096')
    expect(
      within(card).getByRole('link', { name: 'Открыть клиента' }),
    ).toHaveAttribute('target', '_blank')
  })

  it('карточка: дублирование, экспорт в sbxenv.yaml и экспорт профиля', async () => {
    const user = userEvent.setup()
    const base = await api.readProfile('demo-opencode')
    const duplicate = vi.spyOn(api, 'duplicateProfile').mockResolvedValue({
      ...base,
      profile: { ...base.profile, id: 'copy', title: 'Копия' },
    })
    const sbxenv = vi.spyOn(api, 'profileSbxenv').mockResolvedValue({
      yaml: "schemaVersion: '1'\nname: demo-opencode\n",
      limitations: [
        { code: 'profile.sbxenv.limit.password', params: {} },
        { code: 'profile.sbxenv.limit.ports', params: {} },
      ],
    })
    const exported: ProfileExport = {
      schema: 1,
      exportedAt: '2026-12-17T10:00:00.000Z',
      appVersion: '0.1.0.dev0',
      library: null,
      profile: base.profile,
    }
    const exportProfile = vi
      .spyOn(api, 'exportProfile')
      .mockResolvedValue(exported)
    renderRuns()

    const card = await screen.findByTestId('profile-card')
    await user.click(within(card).getByRole('button', { name: /^Ещё: / }))
    expect(
      within(card).getByRole('menuitem', { name: 'Дублировать…' }),
    ).toBeInTheDocument()
    expect(
      within(card).getByRole('menuitem', {
        name: 'Файл окружения sbxenv.yaml',
      }),
    ).toBeInTheDocument()
    expect(
      within(card).getByRole('menuitem', { name: 'Файл профиля' }),
    ).toBeInTheDocument()

    await user.click(
      within(card).getByRole('menuitem', { name: 'Дублировать…' }),
    )
    const duplicateDialog = await screen.findByRole('dialog', {
      name: 'Дублировать профиль «OpenCode»?',
    })
    const confirm = within(duplicateDialog).getByRole('button', {
      name: 'Дублировать',
    })
    expect(confirm).toBeDisabled()
    expect(
      within(duplicateDialog).getByText('Укажите идентификатор копии'),
    ).toBeInTheDocument()
    await user.type(
      within(duplicateDialog).getByLabelText('Новый идентификатор'),
      'copy',
    )
    await user.type(within(duplicateDialog).getByLabelText('Название'), 'Копия')
    await user.click(confirm)
    await waitFor(() =>
      expect(duplicate).toHaveBeenCalledWith('demo-opencode', {
        id: 'copy',
        title: 'Копия',
      }),
    )
    await waitFor(() =>
      expect(
        screen.queryByRole('dialog', {
          name: 'Дублировать профиль «OpenCode»?',
        }),
      ).not.toBeInTheDocument(),
    )

    await user.click(within(card).getByRole('button', { name: /^Ещё: / }))
    await user.click(
      within(card).getByRole('menuitem', {
        name: 'Файл окружения sbxenv.yaml',
      }),
    )
    const sbxenvDialog = await screen.findByRole('dialog', {
      name: 'Экспорт в sbxenv.yaml',
    })
    expect(
      await within(sbxenvDialog).findByText('Что файл не передаёт'),
    ).toBeInTheDocument()
    expect(
      within(sbxenvDialog).getByText(
        'Пароль сервера и защита паролем не передаются в sbxenv.yaml',
      ),
    ).toBeInTheDocument()
    expect(
      within(sbxenvDialog).getByText(
        'Проверка занятости портов на хосте не передаётся в sbxenv.yaml',
      ),
    ).toBeInTheDocument()
    await user.click(
      within(sbxenvDialog).getByRole('button', { name: 'Скачать файл' }),
    )
    expect(downloadText).toHaveBeenCalledWith(
      'sbxenv.yaml',
      "schemaVersion: '1'\nname: demo-opencode\n",
      'application/yaml',
    )
    await user.click(
      within(sbxenvDialog).getByRole('button', { name: 'Отмена' }),
    )
    expect(sbxenv).toHaveBeenCalledWith('demo-opencode')

    await user.click(within(card).getByRole('button', { name: /^Ещё: / }))
    await user.click(
      within(card).getByRole('menuitem', { name: 'Файл профиля' }),
    )
    await waitFor(() =>
      expect(exportProfile).toHaveBeenCalledWith('demo-opencode'),
    )
    await waitFor(() =>
      expect(downloadText).toHaveBeenCalledWith(
        'demo-opencode.sbxprofile.json',
        expect.stringContaining('"schema": 1'),
        'application/json',
      ),
    )
  })

  it('карточка: три кнопки-действия, остальное — в меню «Ещё»', async () => {
    const user = userEvent.setup()
    const base = await api.readProfile('demo-opencode')
    const exported: ProfileExport = {
      schema: 1,
      exportedAt: '2026-12-17T10:00:00.000Z',
      appVersion: '0.1.0.dev0',
      library: null,
      profile: base.profile,
    }
    vi.spyOn(api, 'exportProfile').mockResolvedValue(exported)
    renderRuns()

    const card = await screen.findByTestId('profile-card')
    const actionButtons = within(card)
      .getAllByRole('button')
      .map((button) => button.textContent)
    expect(actionButtons).toEqual(['Запустить', 'Изменить', 'Ещё'])
    expect(
      within(card).queryByRole('button', { name: 'Дублировать…' }),
    ).not.toBeInTheDocument()
    expect(
      within(card).queryByRole('button', { name: 'Удалить…' }),
    ).not.toBeInTheDocument()
    expect(
      within(card).queryByRole('menuitem', { name: 'Дублировать…' }),
    ).not.toBeInTheDocument()

    await user.click(within(card).getByRole('button', { name: /^Ещё: / }))
    await user.click(
      within(card).getByRole('menuitem', { name: 'Файл профиля' }),
    )
    await waitFor(() =>
      expect(downloadText).toHaveBeenCalledWith(
        'demo-opencode.sbxprofile.json',
        expect.stringContaining('"schema": 1'),
        'application/json',
      ),
    )
  })

  it('импорт профиля из файла: предупреждения и переход на профиль', async () => {
    const user = userEvent.setup()
    const base = await api.readProfile('demo-opencode')
    const document = {
      schema: 1,
      exportedAt: '2026-12-17T10:00:00.000Z',
      appVersion: '0.1.0.dev0',
      library: null,
      profile: { ...base.profile, id: 'imported' },
    }
    const result: ProfileImportResult = {
      view: {
        ...base,
        profile: { ...base.profile, id: 'imported', title: 'Импорт' },
      },
      warnings: [
        {
          code: 'profile.import.library_missing',
          params: { name: 'Чужая библиотека' },
        },
      ],
    }
    const importProfile = vi
      .spyOn(api, 'importProfile')
      .mockResolvedValue(result)
    vi.spyOn(api, 'readProfile').mockResolvedValue(result.view)
    vi.spyOn(api, 'listProfiles').mockResolvedValue({
      profiles: [result.view],
      unreadableFiles: [],
    })
    const router = renderRuns()

    const input = await screen.findByLabelText('Файл профиля')
    const file = new File(
      [JSON.stringify(document)],
      'imported.sbxprofile.json',
      {
        type: 'application/json',
      },
    )
    Object.defineProperty(file, 'text', {
      value: async () => JSON.stringify(document),
    })
    await user.upload(input as HTMLInputElement, file)

    await waitFor(() =>
      expect(importProfile).toHaveBeenCalledWith({ document }),
    )
    await waitFor(() =>
      expect(router.state.location.pathname).toBe('/runs/imported'),
    )
    expect(
      await screen.findByText('Профиль импортирован с предупреждениями'),
    ).toBeInTheDocument()
    expect(
      screen.getByText(
        'Библиотека «Чужая библиотека» из файла не подключена на этой машине — профиль будет использовать текущую библиотеку',
      ),
    ).toBeInTheDocument()
  })

  it('импорт профиля: битый JSON показывает ошибку и не отправляется', async () => {
    const user = userEvent.setup()
    const importProfile = vi.spyOn(api, 'importProfile')
    renderRuns()

    const input = await screen.findByLabelText('Файл профиля')
    const file = new File(['not json'], 'broken.sbxprofile.json', {
      type: 'application/json',
    })
    Object.defineProperty(file, 'text', {
      value: async () => 'not json',
    })
    await user.upload(input as HTMLInputElement, file)

    expect(
      await screen.findByText('Файл не содержит корректный JSON профиля'),
    ).toBeInTheDocument()
    expect(importProfile).not.toHaveBeenCalled()
  })

  it('нечитаемый файл профиля — строкой с кодом ошибки, остальные профили видны', async () => {
    const base = await api.readProfile('demo-opencode')
    vi.spyOn(api, 'listProfiles').mockResolvedValue({
      profiles: [base],
      unreadableFiles: [{ file: 'broken.yaml', code: 'profile.file_invalid' }],
    })
    renderRuns()

    const alert = await screen.findByTestId('profiles-unreadable')
    expect(
      within(alert).getByText('Профиль не читается: broken.yaml'),
    ).toBeInTheDocument()
    expect(within(alert).getByText('profile.file_invalid')).toBeInTheDocument()
    expect(screen.getByTestId('profile-card')).toBeInTheDocument()
  })

  it('показывает предупреждение о нечитаемых файлах библиотеки со ссылкой на «Библиотеку»', async () => {
    const base = await api.currentLibrary()
    vi.spyOn(api, 'currentLibrary').mockResolvedValue({
      ...base,
      brokenCount: 3,
    })
    renderRuns()

    expect(
      await screen.findByText('3 файла библиотеки не читаются'),
    ).toBeInTheDocument()
    expect(
      screen.getByRole('link', { name: 'Открыть «Библиотеку»' }),
    ).toHaveAttribute('href', '/library')
  })

  it('доступна новая версия: пометка на карточке, переключение и автозапуск после пересоздания', async () => {
    const user = userEvent.setup()
    const base = await api.readProfile('demo-opencode')
    const view: ProfileView = {
      profile: { ...base.profile, imageVersion: '1.0.0' },
      sandbox: { name: 'demo-opencode', state: 'running', agent: 'opencode' },
      address: null,
    }
    vi.spyOn(api, 'listProfiles').mockResolvedValue({
      profiles: [view],
      unreadableFiles: [],
    })
    vi.spyOn(api, 'listStores').mockResolvedValue([
      {
        id: 'corp-nexus',
        title: 'Корпоративный Nexus',
        kind: 'oci',
        endpoint: 'nexus.corp.local:8443',
        namespace: 'sbx',
        pathPrefix: null,
        auth: { method: 'anonymous' },
        baseHash: 'h-nexus',
        ca: null,
        file: null,
        publicationCount: 1,
        credentialPresent: false,
      },
    ])
    const item = (version: string) => ({
      image: 'opencode',
      version,
      title: 'OpenCode',
      size: 1000,
      createdAt: '2026-12-10T10:00:00.000Z',
      digest: `sha256:${version}`,
      reference: `nexus.corp.local:8443/sbx/opencode:${version}`,
      present: false,
      published: false,
    })
    vi.spyOn(api, 'catalog').mockResolvedValue({
      store: 'corp-nexus',
      checkedAt: '2026-12-16T10:00:00.000Z',
      items: [item('1.0.0'), item('2.0.0')],
    })
    vi.spyOn(api, 'readImage').mockResolvedValue({
      document: {
        schema: 1,
        title: 'OpenCode',
        version: '2.0.0',
        volumes: [{ path: '/home/agent/.local/share/opencode', size: '2g' }],
      },
      hash: 'h-image',
      modifiedAt: '2026-12-16T10:00:00.000Z',
    })
    const timestamp = '2026-12-16T10:00:00.000Z'
    const switchOp: Operation = {
      id: 'op-switch',
      type: 'profile.switch_release',
      status: 'succeeded',
      title: {
        code: 'op.profile.switch_release',
        params: { id: 'demo-opencode', title: 'OpenCode' },
      },
      object: 'demo-opencode',
      queueClass: 'sandbox:demo-opencode',
      createdAt: timestamp,
      startedAt: timestamp,
      finishedAt: timestamp,
      steps: [
        {
          id: 'profile',
          title: { code: 'step.switch.profile', params: {} },
          status: 'succeeded',
          detail: { id: 'demo-opencode', version: '2.0.0' },
          startedAt: timestamp,
          finishedAt: timestamp,
        },
        {
          id: 'sandbox',
          title: { code: 'step.switch.sandbox', params: {} },
          status: 'succeeded',
          detail: { sandbox: 'demo-opencode', removed: true },
          startedAt: timestamp,
          finishedAt: timestamp,
        },
      ],
      progress: null,
      cancellable: false,
      logSize: 0,
      logLines: 0,
      error: null,
    }
    const launchOp: Operation = {
      ...switchOp,
      id: 'op-launch-after-switch',
      type: 'profile.launch',
      title: {
        code: 'op.profile.launch',
        params: { id: 'demo-opencode', title: 'OpenCode' },
      },
      steps: [],
    }
    const switchSpy = vi
      .spyOn(api, 'switchProfileRelease')
      .mockResolvedValue(switchOp)
    const launchSpy = vi.spyOn(api, 'launchProfile').mockResolvedValue(launchOp)
    vi.spyOn(api, 'getOperation').mockImplementation(async (id) =>
      id === switchOp.id ? switchOp : launchOp,
    )
    renderRuns()

    const card = await screen.findByTestId('profile-card')
    const notice = await within(card).findByTestId('profile-release-update')
    expect(notice).toHaveTextContent('Доступна версия 2.0.0')
    await user.click(within(card).getByRole('button', { name: 'Переключить' }))

    const dialog = await screen.findByRole('dialog', {
      name: 'Переключить профиль «OpenCode»?',
    })
    expect(
      await within(dialog).findByTestId('switch-agent-data-kept'),
    ).toBeInTheDocument()
    expect(
      within(dialog).getByText(
        'Песочница «demo-opencode» будет удалена и пересоздана на новой версии.',
      ),
    ).toBeInTheDocument()
    await user.click(
      within(dialog).getByRole('button', { name: 'Переключить' }),
    )

    await waitFor(() =>
      expect(switchSpy).toHaveBeenCalledWith('demo-opencode', {
        version: '2.0.0',
      }),
    )
    await waitFor(() => expect(launchSpy).toHaveBeenCalledWith('demo-opencode'))
  })
})
