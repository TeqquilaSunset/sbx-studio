// Тесты раздела «Навыки агентов»: список, баннер экспериментальности,
// обновление, удаление с подтверждением, диалог добавления из репозитория
// (включая выбор доступных навыков при ошибке) и импорт с предпросмотром.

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
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import '@/app/i18n'
import '@/app/i18n-namespaces'
import { ApiError, api } from '@/shared/api'
import type {
  ErrorBody,
  Operation,
  SkillsImportPreview,
  SkillsView,
  SystemStatus,
} from '@/shared/api/contracts'
import type {
  EnvironmentHealth,
  HealthCheck,
} from '@/shared/api/domains/diagnostics'

import { SkillsSection } from './SkillsSection'

function status(overrides: Partial<SystemStatus> = {}): SystemStatus {
  return {
    version: '0.1.0',
    demo: false,
    pid: 1,
    port: 52341,
    startedAt: '2026-12-17T10:00:00.000Z',
    sbx: {
      clientVersion: 'v0.57.0',
      serverVersion: 'v0.57.0',
      daemonState: 'running',
    },
    warning: null,
    devOrigin: null,
    ...overrides,
  }
}

function health(): EnvironmentHealth {
  const check = (id: string): HealthCheck => ({
    id,
    status: 'ok',
    detail: { code: 'health.detail.auth_ok', params: {} },
    problem: null,
    action: null,
    diagnoseId: null,
  })
  return {
    checkedAt: '2026-12-17T10:00:00.000Z',
    cached: false,
    sbx: {
      found: true,
      path: 'C:/tools/sbx.exe',
      clientVersion: 'v0.57.0',
      daemonState: 'running',
      daemonVersion: 'v0.57.0',
      verified: true,
      verifiedRange: '0.55.2-0.57.0',
    },
    checks: [check('daemon'), check('auth')],
    summary: { ok: 2, warn: 0, fail: 0, unknown: 0, skipped: 0 },
  }
}

function view(overrides: Partial<SkillsView> = {}): SkillsView {
  return {
    store:
      'C:\\Users\\User\\AppData\\Local\\DockerSandboxes\\state\\agent-skills',
    skills: [{ name: 'pdf' }, { name: 'docx' }],
    experimental: true,
    ...overrides,
  }
}

function preview(
  overrides: Partial<SkillsImportPreview> = {},
): SkillsImportPreview {
  return {
    directories: [
      { path: 'C:\\Users\\User\\.agents\\skills', found: true },
      { path: 'C:\\Users\\User\\.claude\\skills', found: false },
    ],
    items: [{ name: 'example-skill-a', source: 'agents' }],
    total: 1,
    ...overrides,
  }
}

function operation(
  type: string,
  titleCode: string,
  params: Record<string, string>,
  options: {
    status?: 'succeeded' | 'failed'
    error?: ErrorBody | null
    steps?: string[]
  } = {},
): Operation {
  const now = '2026-12-17T10:00:00.000Z'
  const failed = options.status === 'failed'
  const stepIds = options.steps ?? ['verify']
  return {
    id: `op-${type}`,
    type,
    status: failed ? 'failed' : 'succeeded',
    title: { code: titleCode, params },
    object: params.name ?? params.repository ?? null,
    queueClass: null,
    createdAt: now,
    startedAt: now,
    finishedAt: now,
    steps: stepIds.map((id) => ({
      id,
      title: {
        code: id === 'verify' ? 'step.skills.verify' : `step.${type}`,
        params: {},
      },
      status: 'succeeded' as const,
      detail: {},
      startedAt: now,
      finishedAt: now,
    })),
    progress: null,
    cancellable: false,
    logSize: 0,
    logLines: 0,
    error: options.error ?? null,
  }
}

function renderPage() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  const rootRoute = createRootRoute({
    component: () => (
      <QueryClientProvider client={client}>
        <SkillsSection />
      </QueryClientProvider>
    ),
  })
  const routes = [
    '/operations/$id',
    '/onboarding',
    '/diagnostics',
    '/login',
  ].map((path) =>
    createRoute({
      getParentRoute: () => rootRoute,
      path,
      component: () => null,
    }),
  )
  const router = createRouter({
    routeTree: rootRoute.addChildren(routes),
    history: createMemoryHistory({ initialEntries: ['/environment/skills'] }),
  })
  render(<RouterProvider router={router} />)
  return { client, router }
}

beforeEach(() => {
  vi.spyOn(api, 'systemStatus').mockResolvedValue(status())
  vi.spyOn(api, 'getHealth').mockResolvedValue(health())
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('SkillsSection', () => {
  it('показывает баннер экспериментальности, список навыков и действия', async () => {
    vi.spyOn(api, 'listSkills').mockResolvedValue(view())
    renderPage()

    expect(
      await screen.findByRole('heading', { name: 'Навыки агентов', level: 1 }),
    ).toBeInTheDocument()
    const note = await screen.findByTitle(
      'Команда sbx skills помечена как экспериментальная: поведение может измениться в новых версиях.',
    )
    expect(note).toHaveTextContent('Экспериментально · Хранилище:')
    expect(note).toHaveTextContent(/agent-skills/)
    expect(await screen.findByText('pdf')).toBeInTheDocument()
    expect(screen.getByText('docx')).toBeInTheDocument()
    expect(screen.getByText(/agent-skills/)).toBeInTheDocument()
    expect(
      screen.queryByText(/Команда sbx skills помечена как экспериментальная/),
    ).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Обновить все' })).toBeEnabled()
    expect(
      screen.getByRole('button', { name: 'Добавить из репозитория…' }),
    ).toBeEnabled()
    expect(
      screen.getByRole('button', { name: 'Импортировать с компьютера…' }),
    ).toBeEnabled()
    expect(screen.getAllByRole('button', { name: 'Обновить' })).toHaveLength(2)
    expect(screen.getAllByRole('button', { name: 'Удалить' })).toHaveLength(2)
  })

  it('при пустом списке пустое состояние не повторяет подзаголовок', async () => {
    vi.spyOn(api, 'listSkills').mockResolvedValue(view({ skills: [] }))
    renderPage()

    expect(await screen.findByText('Навыков пока нет')).toBeInTheDocument()
    expect(
      screen.queryByText(
        /Добавьте навык из репозитория или импортируйте с компьютера/,
      ),
    ).not.toBeInTheDocument()
    expect(
      screen.getByText(/Экспериментально · Хранилище:/),
    ).toBeInTheDocument()
  })

  it('обновляет один навык и все навыки, затем перечитывает список', async () => {
    const user = userEvent.setup()
    const list = vi.spyOn(api, 'listSkills').mockResolvedValue(view())
    const update = vi.spyOn(api, 'updateSkills').mockResolvedValue(
      operation(
        'skills.update',
        'op.skills.update',
        { names: 'pdf' },
        {
          steps: ['update', 'verify'],
        },
      ),
    )
    renderPage()
    await screen.findByText('pdf')

    await user.click(screen.getAllByRole('button', { name: 'Обновить' })[0]!)
    await waitFor(() =>
      expect(update).toHaveBeenCalledWith({ skills: ['pdf'] }),
    )
    expect(
      await screen.findByText('Обновление навыков: pdf'),
    ).toBeInTheDocument()
    await waitFor(() =>
      expect(list.mock.calls.length).toBeGreaterThanOrEqual(2),
    )

    await user.click(screen.getByRole('button', { name: 'Обновить все' }))
    await waitFor(() => expect(update).toHaveBeenCalledWith({ skills: [] }))
  })

  it('удаляет навык только после подтверждения', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'listSkills').mockResolvedValue(view())
    const remove = vi.spyOn(api, 'removeSkill').mockResolvedValue(
      operation(
        'skills.remove',
        'op.skills.remove',
        { name: 'pdf' },
        {
          steps: ['remove', 'verify'],
        },
      ),
    )
    renderPage()
    await screen.findByText('pdf')

    await user.click(screen.getAllByRole('button', { name: 'Удалить' })[0]!)
    const dialog = await screen.findByRole('dialog', {
      name: 'Удалить навык «pdf»?',
    })
    expect(
      within(dialog).getByText(/Навык будет удалён из общего хранилища/),
    ).toBeInTheDocument()
    expect(remove).not.toHaveBeenCalled()

    await user.click(within(dialog).getByRole('button', { name: 'Удалить' }))
    await waitFor(() => expect(remove).toHaveBeenCalledWith('pdf'))
    expect(await screen.findByText('Навык «pdf» удалён')).toBeInTheDocument()
  })

  it('добавляет из репозитория и закрывает диалог после успеха', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'listSkills').mockResolvedValue(view())
    const add = vi
      .spyOn(api, 'addSkills')
      .mockResolvedValue(
        operation(
          'skills.add',
          'op.skills.add',
          { repository: 'anthropics/skills' },
          { steps: ['add', 'verify'] },
        ),
      )
    renderPage()
    await screen.findByText('pdf')

    await user.click(
      screen.getByRole('button', { name: 'Добавить из репозитория…' }),
    )
    const dialog = await screen.findByRole('dialog', {
      name: 'Добавить навыки из репозитория',
    })
    await user.type(
      within(dialog).getByLabelText('Репозиторий'),
      'anthropics/skills',
    )
    await user.type(within(dialog).getByLabelText('Навыки'), 'docx')
    await user.click(within(dialog).getByRole('button', { name: 'Добавить' }))

    await waitFor(() =>
      expect(add).toHaveBeenCalledWith({
        repository: 'anthropics/skills',
        skills: ['docx'],
        force: false,
      }),
    )
    await waitFor(() =>
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument(),
    )
    expect(
      await screen.findByText(
        'Навыки добавлены из репозитория anthropics/skills',
      ),
    ).toBeInTheDocument()
  })

  it('при ошибке skills.not_in_repository показывает доступные навыки и даёт выбрать', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'listSkills').mockResolvedValue(view())
    const failed = operation(
      'skills.add',
      'op.skills.add',
      { repository: 'anthropics/skills' },
      {
        status: 'failed',
        steps: ['add', 'verify'],
        error: {
          code: 'skills.not_in_repository',
          params: { skill: 'nosuch', available: 'pdf, docx, xlsx' },
          technical: 'not found',
          details: [],
          hints: [],
          output: '',
        },
      },
    )
    const add = vi.spyOn(api, 'addSkills').mockResolvedValue(failed)
    renderPage()
    await screen.findByText('pdf')

    await user.click(
      screen.getByRole('button', { name: 'Добавить из репозитория…' }),
    )
    const dialog = await screen.findByRole('dialog', {
      name: 'Добавить навыки из репозитория',
    })
    await user.type(
      within(dialog).getByLabelText('Репозиторий'),
      'anthropics/skills',
    )
    await user.type(within(dialog).getByLabelText('Навыки'), 'nosuch')
    await user.click(within(dialog).getByRole('button', { name: 'Добавить' }))
    await waitFor(() => expect(add).toHaveBeenCalledTimes(1))

    expect(
      (
        await within(dialog).findAllByText(
          /Навык «nosuch» не найден в репозитории/,
        )
      ).length,
    ).toBeGreaterThan(0)
    const choose = within(dialog).getByRole('button', {
      name: 'Выбрать навык docx',
    })
    await user.click(choose)
    expect(within(dialog).getByLabelText('Навыки')).toHaveValue('nosuch, docx')
    expect(dialog).toBeInTheDocument()
  })

  it('показывает ошибку адреса репозитория из ответа API', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'listSkills').mockResolvedValue(view())
    vi.spyOn(api, 'addSkills').mockRejectedValue(
      new ApiError(409, {
        code: 'skills.repository_invalid',
        params: { repository: 'bad' },
        technical: 'invalid',
        details: [],
        hints: [],
        output: '',
      }),
    )
    renderPage()
    await screen.findByText('pdf')

    await user.click(
      screen.getByRole('button', { name: 'Добавить из репозитория…' }),
    )
    const dialog = await screen.findByRole('dialog', {
      name: 'Добавить навыки из репозитория',
    })
    await user.type(within(dialog).getByLabelText('Репозиторий'), 'bad')
    await user.click(within(dialog).getByRole('button', { name: 'Добавить' }))

    expect(
      await within(dialog).findByText(/Адрес репозитория «bad» не подходит/),
    ).toBeInTheDocument()
    expect(dialog).toBeInTheDocument()
  })

  it('предпросмотр импорта помечает уже установленные навыки и обновление при замене', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'listSkills').mockResolvedValue(view())
    vi.spyOn(api, 'previewSkillsImport').mockResolvedValue(
      preview({
        items: [
          { name: 'pdf', source: 'claude' },
          { name: 'example-skill-a', source: 'agents' },
        ],
        total: 2,
      }),
    )
    renderPage()
    await screen.findByText('pdf')

    await user.click(
      screen.getByRole('button', { name: 'Импортировать с компьютера…' }),
    )
    const dialog = await screen.findByRole('dialog', {
      name: 'Импортировать навыки с компьютера',
    })
    const installedRow = (await within(dialog).findByText('pdf')).closest(
      'tr',
    ) as HTMLElement
    expect(installedRow).toHaveTextContent('уже установлен (без изменений)')
    const newRow = within(dialog)
      .getByText('example-skill-a')
      .closest('tr') as HTMLElement
    expect(newRow).toHaveTextContent('будет добавлен')

    await user.click(
      within(dialog).getByRole('switch', { name: 'Заменить существующие' }),
    )
    expect(installedRow).toHaveTextContent('будет обновлён')
  })

  it('импортирует с компьютера после предпросмотра и переключателя замены', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'listSkills').mockResolvedValue(view())
    const previewSpy = vi
      .spyOn(api, 'previewSkillsImport')
      .mockResolvedValue(preview())
    const importSpy = vi.spyOn(api, 'importSkills').mockResolvedValue(
      operation(
        'skills.import',
        'op.skills.import',
        {},
        {
          steps: ['import', 'verify'],
        },
      ),
    )
    renderPage()
    await screen.findByText('pdf')

    await user.click(
      screen.getByRole('button', { name: 'Импортировать с компьютера…' }),
    )
    const dialog = await screen.findByRole('dialog', {
      name: 'Импортировать навыки с компьютера',
    })
    expect(previewSpy).toHaveBeenCalledTimes(1)
    expect(
      await within(dialog).findByText('example-skill-a'),
    ).toBeInTheDocument()
    expect(within(dialog).getByText('.agents')).toBeInTheDocument()
    expect(within(dialog).getByText('Найдено навыков: 1')).toBeInTheDocument()
    expect(
      within(dialog).getByText('C:\\Users\\User\\.agents\\skills'),
    ).toBeInTheDocument()
    expect(within(dialog).getByText('найдена')).toBeInTheDocument()

    await user.click(
      within(dialog).getByRole('switch', { name: 'Заменить существующие' }),
    )
    await user.click(
      within(dialog).getByRole('button', { name: 'Импортировать' }),
    )
    await waitFor(() => expect(importSpy).toHaveBeenCalledWith({ force: true }))
    await waitFor(() =>
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument(),
    )
    expect(
      await screen.findByText('Навыки импортированы с компьютера'),
    ).toBeInTheDocument()
  })
})
