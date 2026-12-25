// Тесты вкладки «Тома» редактора образа и блока томов мастера (T-3.7.5):
// добавление, изменение и удаление строк, подсветка строки по details
// сохранения, сохранение документа из редактора и мастера.

import { useMemo, useState } from 'react'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import {
  Outlet,
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
} from '@tanstack/react-router'
import { beforeEach, describe, expect, it } from 'vitest'

import '@/app/i18n'
import '@/app/i18n-namespaces'

import type { ErrorDetail } from '@/shared/api/contracts'
import { mockReadImage, resetMockLibrary } from '@/shared/api/mock/world'
import { __resetDraftStorageForTests } from '@/shared/lib/draft-store'
import { ImageEditor } from './ImageEditor'
import { ImageWizard } from './ImageWizard'
import { emptyImageDocument, type ImageVolumeDocument } from './model'
import { volumeIssuesByRow } from './volumes-model'
import { VolumesBlock, VolumesTab } from './VolumesTab'

function renderEditor() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  const rootRoute = createRootRoute({
    component: () => (
      <QueryClientProvider client={client}>
        <ImageEditor id="dotnet10" onBack={() => {}} />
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
    history: createMemoryHistory({
      initialEntries: ['/images?image=dotnet10'],
    }),
  })
  render(<RouterProvider router={router} />)
}

function harness(initial: ImageVolumeDocument[] = []) {
  function Harness() {
    const [volumes, setVolumes] = useState<ImageVolumeDocument[]>(initial)
    const draft = useMemo(
      () => ({ ...emptyImageDocument('Тома'), volumes }),
      [volumes],
    )
    return (
      <>
        <VolumesTab
          draft={draft}
          patch={(changes) => {
            if (changes.volumes !== undefined) setVolumes(changes.volumes)
          }}
        />
        <pre data-testid="volumes">{JSON.stringify(volumes)}</pre>
      </>
    )
  }
  return <Harness />
}

const volumesOf = () =>
  JSON.parse(
    screen.getByTestId('volumes').textContent ?? '[]',
  ) as ImageVolumeDocument[]

beforeEach(() => {
  __resetDraftStorageForTests()
  window.sessionStorage.clear()
  resetMockLibrary()
})

describe('volumeIssuesByRow', () => {
  it('понимает ключи volumes[0].path, volumes.1.size и отбрасывает чужие', () => {
    const issues: ErrorDetail[] = [
      {
        key: 'volumes[0].path',
        code: 'volume.path_invalid',
        params: { value: 'x' },
      },
      {
        key: 'volumes.1.size',
        code: 'volume.size_invalid',
        params: { value: 'big' },
      },
      { key: 'title', code: 'schema.field_required', params: {} },
    ]
    const rows = volumeIssuesByRow(issues)
    expect([...rows.keys()].sort()).toEqual([0, 1])
    expect(rows.get(0)?.get('path')?.code).toBe('volume.path_invalid')
    expect(rows.get(1)?.get('size')?.code).toBe('volume.size_invalid')
  })
})

describe('VolumesTab', () => {
  it('добавляет, изменяет и удаляет строки тома', async () => {
    const user = userEvent.setup()
    render(harness())

    expect(screen.getByText(/Томов пока нет — добавьте/)).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Новый том' }))

    await user.type(screen.getByLabelText('Путь тома 1'), '/home/agent/data')
    await user.type(screen.getByLabelText('Размер тома 1'), '2g')
    await user.type(screen.getByLabelText('Права тома 1'), '0755')
    await user.click(screen.getByLabelText('В памяти (tmpfs), том 1'))
    expect(volumesOf()).toEqual([
      {
        path: '/home/agent/data',
        size: '2g',
        mode: '0755',
        tmpfs: true,
      },
    ])

    await user.clear(screen.getByLabelText('Размер тома 1'))
    expect(volumesOf()[0]?.size).toBeNull()

    await user.click(screen.getByRole('button', { name: 'Удалить том 1' }))
    expect(volumesOf()).toEqual([])
    expect(screen.getByText(/Томов пока нет — добавьте/)).toBeInTheDocument()
  })

  it('подсвечивает строку и показывает ошибки проверки из details', () => {
    const volumes: ImageVolumeDocument[] = [
      { path: '/srv/data', size: '1g', mode: '0755', tmpfs: false },
      { path: 'relative', size: 'big', mode: '8888', tmpfs: false },
    ]
    const issues: ErrorDetail[] = [
      {
        key: 'volumes[1].path',
        code: 'volume.path_invalid',
        params: { value: 'relative' },
      },
      {
        key: 'volumes[1].size',
        code: 'volume.size_invalid',
        params: { value: 'big' },
      },
      {
        key: 'volumes[1].mode',
        code: 'volume.mode_invalid',
        params: { value: '8888' },
      },
    ]
    render(
      <VolumesBlock
        volumes={volumes}
        onChange={() => {}}
        serverIssues={issues}
      />,
    )

    const badRow = screen.getByLabelText('Путь тома 2').closest('tr')
    expect(badRow?.className).toContain('bg-danger-bg')
    expect(
      screen.getByLabelText('Путь тома 1').closest('tr')?.className,
    ).not.toContain('bg-danger-bg')
    expect(
      screen.getByText(/Путь тома «relative» недопустим/),
    ).toBeInTheDocument()
    expect(screen.getByText(/Размер тома «big» недопустим/)).toBeInTheDocument()
    expect(
      screen.getByText(/Права тома «8888» недопустимы/),
    ).toBeInTheDocument()
    expect(screen.getByLabelText('Путь тома 2')).toHaveAttribute(
      'aria-invalid',
      'true',
    )
  })
})

describe('ImageEditor — вкладка «Тома»', () => {
  it('открывает вкладку, добавляет том и сохраняет его в документ', async () => {
    const user = userEvent.setup()
    renderEditor()
    await screen.findByLabelText(/^Название/)

    await user.click(screen.getByRole('tab', { name: 'Тома' }))
    await user.click(screen.getByRole('button', { name: 'Новый том' }))
    await user.type(screen.getByLabelText('Путь тома 1'), '/home/agent/data')
    await user.type(screen.getByLabelText('Размер тома 1'), '2g')
    await user.type(screen.getByLabelText('Права тома 1'), '0755')
    await user.click(screen.getByRole('button', { name: 'Сохранить' }))

    await waitFor(() => {
      const saved = mockReadImage('dotnet10').document as unknown as {
        volumes: ImageVolumeDocument[]
      }
      expect(saved.volumes).toEqual([
        {
          path: '/home/agent/data',
          size: '2g',
          mode: '0755',
          tmpfs: false,
        },
      ])
    })
  })
})

describe('ImageWizard — блок томов', () => {
  it('создаёт образ с объявленным томом', async () => {
    const user = userEvent.setup()
    const client = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    })
    const rootRoute = createRootRoute({ component: () => <Outlet /> })
    const imagesRoute = createRoute({
      getParentRoute: () => rootRoute,
      path: '/images',
      validateSearch: (
        search: Record<string, unknown>,
      ): { image?: string; build?: string } => {
        const result: { image?: string; build?: string } = {}
        if (typeof search.image === 'string' && search.image !== '') {
          result.image = search.image
        }
        if (typeof search.build === 'string' && search.build !== '') {
          result.build = search.build
        }
        return result
      },
      component: () => null,
    })
    const imageNewRoute = createRoute({
      getParentRoute: () => rootRoute,
      path: '/images/new',
      component: () => <ImageWizard />,
    })
    const router = createRouter({
      routeTree: rootRoute.addChildren([imagesRoute, imageNewRoute]),
      history: createMemoryHistory({ initialEntries: ['/images/new'] }),
    })
    render(
      <QueryClientProvider client={client}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    )
    await screen.findByRole('heading', { name: 'Мастер создания образа' })
    await user.type(screen.getByLabelText(/^Имя файла/), 'wizard-volumes')
    await user.type(screen.getByLabelText(/^Название/), 'Образ с томом')
    const version = screen.getByLabelText(/^Версия/)
    await user.clear(version)
    await user.type(version, '1.0.0')
    await user.click(screen.getByText('Дополнительно — необязательно'))
    await user.click(screen.getByRole('button', { name: 'Новый том' }))
    await user.type(screen.getByLabelText('Путь тома 1'), '/home/agent/data')
    await user.type(screen.getByLabelText('Размер тома 1'), '1g')
    // Блок томов и пометки полей видны в мастере
    expect(document.body.textContent).toContain('Необязательно')
    const create = within(screen.getByTestId('form-action-bar')).getByRole(
      'button',
      { name: 'Создать' },
    )
    await waitFor(() => expect(create).toBeEnabled())
    await user.click(create)

    await waitFor(() => expect(router.state.location.pathname).toBe('/images'))
    expect(router.state.location.href).toContain('image=wizard-volumes')
    const saved = mockReadImage('wizard-volumes').document as unknown as {
      volumes: ImageVolumeDocument[]
    }
    expect(saved.volumes).toEqual([
      { path: '/home/agent/data', size: '1g', mode: null, tmpfs: false },
    ])
  })
})
