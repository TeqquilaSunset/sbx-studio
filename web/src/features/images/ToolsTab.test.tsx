// Тесты вкладки «Инструменты» (T-2.2.4, FR-IMG-04, FR-GEN-08): выбор из
// каталога с пояснениями, недоступность уже добавленных, порядок, версии
// `dotnet` и своя версия, только параметры у `python`/`node`, предупреждение
// о неизвестном инструменте, сохранение прежнего вида документа.

import { useMemo, useState } from 'react'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import {
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
} from '@tanstack/react-router'
import { beforeEach, describe, expect, it } from 'vitest'

import '@/app/i18n'
import '@/app/i18n-namespaces'

import { resetMockLibrary, mockReadImage } from '@/shared/api/mock/world'
import { __resetDraftStorageForTests } from '@/shared/lib/draft-store'
import { ImageEditor } from './ImageEditor'
import { ToolsTab } from './ImageEditorTabs'
import { emptyImageDocument, type ImageToolEntry } from './model'

function renderWithClient(ui: React.ReactElement) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  return render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>)
}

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

function harness(initialTools: ImageToolEntry[]) {
  function Harness() {
    const [tools, setTools] = useState<ImageToolEntry[]>(initialTools)
    const draft = useMemo(
      () => ({ ...emptyImageDocument('Проверка'), tools }),
      [tools],
    )
    return (
      <>
        <ToolsTab
          draft={draft}
          patch={(changes) => {
            if (changes.tools !== undefined) setTools(changes.tools)
          }}
        />
        <pre data-testid="tools">{JSON.stringify(tools)}</pre>
      </>
    )
  }
  return <Harness />
}

const toolsOf = () =>
  JSON.parse(screen.getByTestId('tools').textContent ?? '[]') as unknown[]

async function waitCatalog() {
  await waitFor(() => {
    const add = screen.getByRole('button', { name: /Добавить/ })
    expect(add).toBeEnabled()
  })
}

beforeEach(() => {
  __resetDraftStorageForTests()
  window.sessionStorage.clear()
  resetMockLibrary()
})

describe('ToolsTab — каталог и добавление', () => {
  it('выбор из каталога: название и пояснение; добавленные недоступны', async () => {
    const user = userEvent.setup()
    renderWithClient(harness([]))
    await waitCatalog()

    expect(
      screen.getByText(/Порядок инструментов — порядок слоёв в образе/),
    ).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: /Добавить/ }))
    const menu = screen.getByRole('group', { name: 'Инструменты каталога' })
    expect(menu).toBeInTheDocument()
    expect(
      screen.getByRole('button', { name: /\.NET SDK/ }),
    ).toBeInTheDocument()
    expect(
      screen.getByText(/Официальный тарболл SDK Microsoft/),
    ).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: /^Python/ }))
    expect(toolsOf()).toEqual(['python'])
    expect(screen.getByText('Python')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: /Добавить/ }))
    expect(screen.getByRole('button', { name: /^Python/ })).toBeDisabled()
    expect(screen.getByRole('button', { name: /\.NET SDK/ })).toBeEnabled()

    await user.click(screen.getByRole('button', { name: /\.NET SDK/ }))
    expect(toolsOf()).toEqual(['python', { dotnet: { sdk: '10.0.405' } }])
    // Подсказка поля из description схемы каталога
    expect(
      screen.getByText(/Версия SDK, например 10\.0\.405/),
    ).toBeInTheDocument()
  })
})

describe('ToolsTab — версии и параметры', () => {
  it('dotnet: выбор из выпусков по умолчанию и своя версия', async () => {
    const user = userEvent.setup()
    renderWithClient(harness(['dotnet']))
    await waitCatalog()

    const select = screen.getByLabelText('Версия')
    expect(select).toHaveValue('10.0.405')
    expect(
      screen.getByText(
        /Версия SDK.*Применяется после сохранения и сборки образа/,
      ),
    ).toBeInTheDocument()
    expect(
      screen.getByText(
        /Произвольное закрепление версии.*применяется после сохранения/,
      ),
    ).toBeInTheDocument()

    await user.selectOptions(select, '10.0.404')
    expect(toolsOf()).toEqual([{ dotnet: { sdk: '10.0.404' } }])

    const custom = screen.getByLabelText('Своя версия')
    await user.type(custom, '10.0.999')
    expect(toolsOf()).toEqual([{ dotnet: { sdk: '10.0.999' } }])
    expect(screen.getByLabelText('Версия')).toHaveValue('')

    await user.clear(custom)
    expect(toolsOf()).toEqual([{ dotnet: { sdk: '10.0.405' } }])
    expect(screen.getByLabelText('Версия')).toHaveValue('10.0.405')
  })

  it('python и node: только параметры, без выбора версии', async () => {
    renderWithClient(harness(['python', 'node']))
    await waitCatalog()

    expect(screen.queryByLabelText('Версия')).not.toBeInTheDocument()
    expect(screen.queryByLabelText('Своя версия')).not.toBeInTheDocument()
    expect(
      screen.getAllByText('У этого инструмента параметров нет.'),
    ).toHaveLength(2)
  })

  it('python добавляется просто именем, без объекта параметров', async () => {
    const user = userEvent.setup()
    renderWithClient(harness([]))
    await waitCatalog()
    await user.click(screen.getByRole('button', { name: /Добавить/ }))
    await user.click(screen.getByRole('button', { name: /^Node\.js/ }))
    expect(toolsOf()).toEqual(['node'])
  })
})

describe('ToolsTab — порядок и неизвестный инструмент', () => {
  it('порядок меняется кнопками вверх/вниз', async () => {
    const user = userEvent.setup()
    renderWithClient(
      harness([{ dotnet: { sdk: '10.0.405' } }, 'python', 'node']),
    )
    await waitCatalog()

    expect(
      screen.getByRole('button', {
        name: 'Переместить dotnet выше (позиция 1)',
      }),
    ).toBeDisabled()
    await user.click(
      screen.getByRole('button', {
        name: 'Переместить python выше (позиция 2)',
      }),
    )
    expect(toolsOf()).toEqual([
      'python',
      { dotnet: { sdk: '10.0.405' } },
      'node',
    ])

    await user.click(
      screen.getByRole('button', {
        name: 'Переместить python ниже (позиция 1)',
      }),
    )
    expect(toolsOf()).toEqual([
      { dotnet: { sdk: '10.0.405' } },
      'python',
      'node',
    ])
    expect(
      screen.getByRole('button', {
        name: 'Переместить node ниже (позиция 3)',
      }),
    ).toBeDisabled()
  })

  it('неизвестный инструмент: имя текстом и предупреждение', async () => {
    renderWithClient(harness(['ghost']))
    await waitCatalog()
    expect(screen.getByText('ghost')).toBeInTheDocument()
    expect(
      screen.getByText(
        'ghost — нет в каталоге: проверка образа его не пройдёт',
      ),
    ).toBeInTheDocument()
    expect(screen.queryByLabelText('Версия')).not.toBeInTheDocument()
  })
})

describe('ImageEditor — вкладка «Инструменты» сохраняет вид документа', () => {
  it('своя версия dotnet попадает в файл, python и node остаются именами', async () => {
    const user = userEvent.setup()
    renderEditor()
    await screen.findByLabelText(/^Название/)

    await user.click(screen.getByRole('tab', { name: /Инструменты/ }))
    await waitCatalog()
    const custom = screen.getByLabelText('Своя версия')
    await user.type(custom, '10.0.500')

    await user.click(screen.getByRole('button', { name: 'Сохранить' }))
    await waitFor(() => {
      const saved = mockReadImage('dotnet10')
      expect(saved.document['tools']).toEqual([
        { dotnet: { sdk: '10.0.500' } },
        'python',
        'node',
      ])
    })
  })
})
