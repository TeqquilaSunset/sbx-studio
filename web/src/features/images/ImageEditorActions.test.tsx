// Тесты редактора образа версии 0.2 (T-3.9.5/6/2/4): баннер расхождения
// с повышением версии и переходом к сборке, действия дублирования,
// переименования и удаления из шапки редактора.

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
import { api } from '@/shared/api'
import type {
  DocumentEnvelope,
  ImageState,
  Operation,
  PreflightReport,
  PublicationView,
} from '@/shared/api/contracts'
import { resetMockLibrary } from '@/shared/api/mock/world'
import { __resetDraftStorageForTests } from '@/shared/lib/draft-store'

import { ImageEditor } from './ImageEditor'

function state(patch: Partial<ImageState> = {}): ImageState {
  return {
    id: 'dotnet10',
    version: '1.0.0',
    built: true,
    outdated: false,
    changedInputs: [],
    lastBuiltAt: '2026-12-16T10:00:00.000Z',
    report: null,
    references: { profiles: [], sandboxes: [], tars: [], templates: [] },
    ...patch,
  }
}

function envelope(id: string): DocumentEnvelope {
  return {
    document: { schema: 1, title: id, version: '1.0.0' },
    hash: 'hash-1',
    modifiedAt: '2026-12-16T10:00:00.000Z',
  }
}

function renderEditor(
  props: {
    onBack?: () => void
    onOpenBuild?: (imageId: string, operationId: string) => void
    onRenamed?: (newId: string) => void
  } = {},
  initialPath = '/images?image=dotnet10',
) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  const rootRoute = createRootRoute({
    component: () => (
      <QueryClientProvider client={client}>
        <ImageEditor
          id="dotnet10"
          onBack={props.onBack ?? (() => {})}
          onOpenBuild={props.onOpenBuild}
          onRenamed={props.onRenamed}
        />
      </QueryClientProvider>
    ),
  })
  const imagesRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/images',
    validateSearch: (
      search: Record<string, unknown>,
    ): { image?: string; build?: string; tab?: string } => {
      const result: { image?: string; build?: string; tab?: string } = {}
      if (typeof search.image === 'string' && search.image !== '') {
        result.image = search.image
      }
      if (typeof search.build === 'string' && search.build !== '') {
        result.build = search.build
      }
      if (typeof search.tab === 'string' && search.tab !== '') {
        result.tab = search.tab
      }
      return result
    },
    component: () => null,
  })
  const router = createRouter({
    routeTree: rootRoute.addChildren([imagesRoute]),
    history: createMemoryHistory({ initialEntries: [initialPath] }),
  })
  render(<RouterProvider router={router} />)
  return router
}

async function openActions(
  user: ReturnType<typeof userEvent.setup>,
  itemName: string,
) {
  await user.click(screen.getByRole('button', { name: /^Ещё: / }))
  await user.click(screen.getByRole('menuitem', { name: itemName }))
}

beforeEach(() => {
  __resetDraftStorageForTests()
  window.sessionStorage.clear()
  resetMockLibrary()
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('ImageEditor — расхождение с прежней сборкой (T-3.9.5/6)', () => {
  it('баннер предлагает повысить версию кнопками «Патч», «Минор», «Мажор» и ведёт к сборке', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'listImageStates').mockResolvedValue([
      state({ outdated: true, changedInputs: ['image', 'group:nuget'] }),
    ])
    const onOpenBuild = vi.fn()
    renderEditor({ onOpenBuild })
    await screen.findByLabelText(/^Название/)

    const bannerTitle = await screen.findByText('Образ изменён после сборки')
    const banner = bannerTitle.closest('section') as HTMLElement
    expect(banner).not.toBeNull()
    expect(
      within(banner).getByText(
        /Состав образа изменён после сборки: image, group:nuget/,
      ),
    ).toBeInTheDocument()

    const version = screen.getByLabelText(/^Версия/)
    expect(version).toHaveValue('1.0.0')
    await user.click(within(banner).getByRole('button', { name: 'Минор' }))
    expect(version).toHaveValue('1.1.0')
    await user.click(within(banner).getByRole('button', { name: 'Патч' }))
    expect(version).toHaveValue('1.1.1')
    await user.click(within(banner).getByRole('button', { name: 'Мажор' }))
    expect(version).toHaveValue('2.0.0')

    await user.click(within(banner).getByRole('button', { name: 'Собрать' }))
    expect(
      await screen.findByRole('dialog', { name: 'Проверка перед сборкой' }),
    ).toBeInTheDocument()
    expect(onOpenBuild).not.toHaveBeenCalled()
  })

  it('без расхождения баннера нет', async () => {
    vi.spyOn(api, 'listImageStates').mockResolvedValue([state()])
    renderEditor()
    await screen.findByLabelText(/^Название/)
    await waitFor(() =>
      expect(
        screen.queryByText('Образ изменён после сборки'),
      ).not.toBeInTheDocument(),
    )
    // Список состояний уже прочитан: баннер не появится
    expect(api.listImageStates).toHaveBeenCalled()
  })
})

describe('ImageEditor — действия с образом (T-3.9.2…4)', () => {
  it('меню «Ещё» открывает пункты действий с доступным именем по заголовку', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'listImageStates').mockResolvedValue([])
    renderEditor()
    await screen.findByLabelText(/^Название/)

    await user.click(
      screen.getByRole('button', {
        name: 'Ещё: Действия с образом «.NET 10 SDK + OpenCode»',
      }),
    )
    const menu = screen.getByRole('menu', {
      name: 'Действия с образом «.NET 10 SDK + OpenCode»',
    })
    expect(
      within(menu).getByRole('menuitem', {
        name: 'Опубликовать в хранилище…',
      }),
    ).toBeInTheDocument()
    expect(
      within(menu).getByRole('menuitem', { name: 'Дублировать…' }),
    ).toBeInTheDocument()
    expect(
      within(menu).getByRole('menuitem', { name: 'Переименовать…' }),
    ).toBeInTheDocument()
    expect(
      within(menu).getByRole('menuitem', { name: 'Удалить…' }),
    ).toBeInTheDocument()
  })

  it('«Дублировать» открывает диалог с идентификатором и заголовком', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'listImageStates').mockResolvedValue([])
    renderEditor()
    await screen.findByLabelText(/^Название/)

    await openActions(user, 'Дублировать…')
    const dialog = await screen.findByRole('dialog', {
      name: 'Дублировать образ dotnet10?',
    })
    expect(within(dialog).getByLabelText('Идентификатор')).toBeInTheDocument()
    expect(within(dialog).getByLabelText('Заголовок')).toHaveValue(
      '.NET 10 SDK + OpenCode',
    )
  })

  it('«Переименовать» после успеха открывает новый идентификатор', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'listImageStates').mockResolvedValue([])
    const rename = vi
      .spyOn(api, 'renameImage')
      .mockResolvedValue(envelope('dotnet11'))
    const onRenamed = vi.fn()
    renderEditor({ onRenamed })
    await screen.findByLabelText(/^Название/)

    await openActions(user, 'Переименовать…')
    const dialog = await screen.findByRole('dialog', {
      name: 'Переименовать образ dotnet10?',
    })
    await user.type(
      within(dialog).getByLabelText('Новое имя файла'),
      'dotnet11',
    )
    await user.click(
      within(dialog).getByRole('button', { name: 'Переименовать' }),
    )

    await waitFor(() =>
      expect(rename).toHaveBeenCalledWith('dotnet10', { id: 'dotnet11' }),
    )
    expect(onRenamed).toHaveBeenCalledWith('dotnet11')
  })

  it('«Удалить» после подтверждения идентификатором возвращает к списку', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'listImageStates').mockResolvedValue([])
    vi.spyOn(api, 'readImageState').mockResolvedValue(state())
    const remove = vi.spyOn(api, 'deleteImage').mockResolvedValue(undefined)
    const onBack = vi.fn()
    renderEditor({ onBack })
    await screen.findByLabelText(/^Название/)

    await openActions(user, 'Удалить…')
    const dialog = await screen.findByRole('dialog', {
      name: 'Удалить образ dotnet10?',
    })
    await user.type(
      within(dialog).getByLabelText(
        'Введите идентификатор образа dotnet10 для подтверждения',
      ),
      'dotnet10',
    )
    await user.click(within(dialog).getByRole('button', { name: 'Удалить' }))

    await waitFor(() => expect(remove).toHaveBeenCalledWith('dotnet10'))
    expect(onBack).toHaveBeenCalledOnce()
  })
})

describe('ImageEditor — полоса действий, баннер сборки и предпроверка (T-3.12.18/19)', () => {
  it('у несобранного образа баннер «Образ ещё не собран», «Собрать» открывает предпроверку', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'listImageStates').mockResolvedValue([
      state({ built: false }),
    ])
    vi.spyOn(api, 'publications').mockResolvedValue([])
    renderEditor()
    await screen.findByLabelText(/^Название/)

    const title = await screen.findByText('Образ ещё не собран')
    const banner = title.closest('section') as HTMLElement
    expect(
      within(banner).getByText(
        'Соберите образ: проверки пройдут перед сборкой, шаблон появится в хранилище sbx.',
      ),
    ).toBeInTheDocument()
    await user.click(within(banner).getByRole('button', { name: 'Собрать' }))
    expect(
      await screen.findByRole('dialog', { name: 'Проверка перед сборкой' }),
    ).toBeInTheDocument()
  })

  it('при публикациях баннер «Образ ещё не собран» не показывается', async () => {
    const publication: PublicationView = {
      store: 'corp-nexus',
      storeTitle: 'Корпоративный Nexus',
      image: 'dotnet10',
      version: '1.0.0',
      title: '.NET 10 SDK',
      reference: 'nexus.corp.local:8443/sbx/dotnet10:1.0.0',
      digest: null,
      size: null,
      publishedAt: '2026-12-13T08:07:42.000Z',
      stale: false,
    }
    vi.spyOn(api, 'listImageStates').mockResolvedValue([
      state({ built: false }),
    ])
    const publications = vi
      .spyOn(api, 'publications')
      .mockResolvedValue([publication])
    renderEditor()
    await screen.findByLabelText(/^Название/)

    await waitFor(() => expect(publications).toHaveBeenCalled())
    await waitFor(() =>
      expect(screen.queryByText('Образ ещё не собран')).not.toBeInTheDocument(),
    )
  })

  it('у собранного образа баннера «Образ ещё не собран» нет', async () => {
    vi.spyOn(api, 'listImageStates').mockResolvedValue([state()])
    vi.spyOn(api, 'publications').mockResolvedValue([])
    renderEditor()
    await screen.findByLabelText(/^Название/)
    await waitFor(() =>
      expect(screen.queryByText('Образ ещё не собран')).not.toBeInTheDocument(),
    )
  })

  it('?build=1 один раз открывает предпроверку и убирает параметр из адреса', async () => {
    vi.spyOn(api, 'listImageStates').mockResolvedValue([state()])
    const router = renderEditor(
      {},
      '/images?image=dotnet10&tab=general&build=1',
    )
    await waitFor(() =>
      expect(router.state.location.search).toEqual({
        image: 'dotnet10',
        tab: 'general',
      }),
    )
    expect(
      await screen.findByRole('dialog', { name: 'Проверка перед сборкой' }),
    ).toBeInTheDocument()
  })

  it('повторный переход с ?build=1 снова открывает предпроверку', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'listImageStates').mockResolvedValue([state()])
    const router = renderEditor({}, '/images?image=dotnet10')
    await screen.findByLabelText(/^Название/)

    await router.navigate({
      to: '/images',
      search: { image: 'dotnet10', build: '1' },
    })
    expect(
      await screen.findByRole('dialog', { name: 'Проверка перед сборкой' }),
    ).toBeInTheDocument()
    await waitFor(() =>
      expect(router.state.location.search).toEqual({ image: 'dotnet10' }),
    )

    await user.keyboard('{Escape}')
    await waitFor(() =>
      expect(
        screen.queryByRole('dialog', { name: 'Проверка перед сборкой' }),
      ).not.toBeInTheDocument(),
    )

    await router.navigate({
      to: '/images',
      search: { image: 'dotnet10', build: '1' },
    })
    expect(
      await screen.findByRole('dialog', { name: 'Проверка перед сборкой' }),
    ).toBeInTheDocument()
    await waitFor(() =>
      expect(router.state.location.search).toEqual({ image: 'dotnet10' }),
    )
  })

  it('«Сохранить» в полосе: выключена без изменений, включается после правки, после сохранения — «Сохранено»', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'listImageStates').mockResolvedValue([state()])
    renderEditor()
    const title = await screen.findByLabelText(/^Название/)
    const bar = screen.getByTestId('form-action-bar')
    const save = within(bar).getByRole('button', { name: 'Сохранить' })
    expect(save).toBeDisabled()

    await user.clear(title)
    await user.type(title, 'Изменённое название')
    expect(save).toBeEnabled()
    await user.click(save)

    expect(await screen.findByText('Сохранено')).toBeInTheDocument()
    expect(save).toBeDisabled()
  })

  it('«Собрать» в полосе с правками становится «Сохранить и собрать»: сначала сохранение, затем диалог', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'listImageStates').mockResolvedValue([state()])
    const saveImage = vi.spyOn(api, 'saveImage')
    const preflight = vi.spyOn(api, 'preflightImage')
    renderEditor()
    const title = await screen.findByLabelText(/^Название/)
    const bar = screen.getByTestId('form-action-bar')

    await user.clear(title)
    await user.type(title, 'Перед сборкой')
    const button = within(bar).getByRole('button', {
      name: 'Сохранить и собрать',
    })
    await user.click(button)

    await waitFor(() => expect(saveImage).toHaveBeenCalledOnce())
    expect(
      await screen.findByRole('dialog', { name: 'Проверка перед сборкой' }),
    ).toBeInTheDocument()
    await waitFor(() => expect(preflight).toHaveBeenCalledWith('dotnet10'))
    const saveOrder = saveImage.mock.invocationCallOrder[0] ?? 0
    const preflightOrder = preflight.mock.invocationCallOrder[0] ?? 0
    expect(saveOrder).toBeLessThan(preflightOrder)
  })

  it('«Собрать» в полосе без правок сразу открывает предпроверку', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'listImageStates').mockResolvedValue([state()])
    const saveImage = vi.spyOn(api, 'saveImage')
    renderEditor()
    await screen.findByLabelText(/^Название/)
    const bar = screen.getByTestId('form-action-bar')
    await user.click(within(bar).getByRole('button', { name: 'Собрать' }))

    expect(
      await screen.findByRole('dialog', { name: 'Проверка перед сборкой' }),
    ).toBeInTheDocument()
    expect(saveImage).not.toHaveBeenCalled()
  })

  it('«Рендер» в предпроверке запускает image.render и перепроверяет образ', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'listImageStates').mockResolvedValue([state()])
    const unrendered: PreflightReport = {
      image: 'dotnet10',
      version: '1.0.0',
      rendered: false,
      checksScript: false,
      assets: [],
      downloadCount: 0,
      downloadBytes: null,
      problems: [{ code: 'render.not_rendered', params: { name: 'dotnet10' } }],
      ready: false,
    }
    const rendered: PreflightReport = {
      ...unrendered,
      rendered: true,
      checksScript: true,
      downloadBytes: 0,
      problems: [],
      ready: true,
    }
    const preflight = vi
      .spyOn(api, 'preflightImage')
      .mockResolvedValueOnce(unrendered)
      .mockResolvedValue(rendered)
    const now = '2026-12-16T10:00:00.000Z'
    const renderOp: Operation = {
      id: 'op-render-1',
      type: 'image.render',
      status: 'succeeded',
      title: { code: 'op.image.render', params: { name: 'dotnet10' } },
      object: 'dotnet10',
      queueClass: 'render',
      createdAt: now,
      startedAt: now,
      finishedAt: now,
      steps: [],
      progress: null,
      cancellable: false,
      logSize: 0,
      logLines: 0,
      error: null,
    }
    const render = vi
      .spyOn(api, 'submitImageRender')
      .mockResolvedValue(renderOp)
    vi.spyOn(api, 'getOperation').mockResolvedValue(renderOp)
    renderEditor()
    await screen.findByLabelText(/^Название/)
    const bar = screen.getByTestId('form-action-bar')
    await user.click(within(bar).getByRole('button', { name: 'Собрать' }))

    const dialog = await screen.findByRole('dialog', {
      name: 'Проверка перед сборкой',
    })
    expect(
      await within(dialog).findByText('Сначала нужен рендер'),
    ).toBeInTheDocument()
    await user.click(
      await within(dialog).findByRole('button', { name: 'Рендер' }),
    )

    await waitFor(() => expect(render).toHaveBeenCalledWith('dotnet10'))
    await waitFor(() => expect(preflight).toHaveBeenCalledTimes(2))
    expect(
      await within(dialog).findByRole('checkbox', { name: 'Создать шаблон' }),
    ).toBeInTheDocument()
    await waitFor(() =>
      expect(
        within(dialog).getByRole('button', { name: 'Собрать' }),
      ).toBeEnabled(),
    )
  })
})
