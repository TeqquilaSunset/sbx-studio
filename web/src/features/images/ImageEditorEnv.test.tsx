// Редактор переменных в редакторе образа (FR-ENV-01/02, T-3.11.8): вкладка
// «Переменные» — единственное место правки поля env; сохранение — кнопка
// редактора, ошибки строк не дают сохранить.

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
import { beforeEach, describe, expect, it } from 'vitest'

import '@/app/i18n'
import '@/app/i18n-namespaces'
import { i18n } from '@/app/i18n'
import { api } from '@/shared/api'
import { editExternalDocument, resetMockLibrary } from '@/shared/api/mock/world'
import { __resetDraftStorageForTests } from '@/shared/lib/draft-store'

import { ImageEditor } from './ImageEditor'

async function openEnvTab() {
  const user = userEvent.setup()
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
  const view = render(<RouterProvider router={router} />)
  await screen.findByLabelText(/^Название/)
  await user.click(screen.getByRole('tab', { name: 'Переменные' }))
  return { user, client, view }
}

beforeEach(() => {
  __resetDraftStorageForTests()
  window.sessionStorage.clear()
  resetMockLibrary()
})

describe('ImageEditor: вкладка «Переменные» (T-3.11.8)', () => {
  it('вставка KEY=VALUE и сохранение образа вместе с переменными', async () => {
    const { user } = await openEnvTab()
    expect(screen.getByLabelText('Имя переменной, строка 1')).toHaveValue(
      'DOTNET_CLI_TELEMETRY_OPTOUT',
    )

    await user.type(
      screen.getByLabelText('Вставка строк KEY=VALUE'),
      'E2E_FLAG=one=two',
    )
    await user.click(screen.getByRole('button', { name: 'Добавить строки' }))
    expect(screen.getByLabelText('Значение переменной, строка 2')).toHaveValue(
      'one=two',
    )

    const save = screen.getByRole('button', { name: 'Сохранить' })
    expect(save).toBeEnabled()
    await user.click(save)
    await waitFor(async () => {
      const saved = await api.readImage('dotnet10')
      const env = (saved.document as { env: Record<string, string> }).env
      expect(env.E2E_FLAG).toBe('one=two')
      expect(env.DOTNET_CLI_TELEMETRY_OPTOUT).toBe('1')
    })
  })

  it('дубликат в таблице блокирует сохранение всей формы и помечает вкладку', async () => {
    const { user } = await openEnvTab()
    await user.click(
      screen.getByRole('button', { name: 'Добавить переменную' }),
    )
    await user.type(
      screen.getByLabelText('Имя переменной, строка 2'),
      'dotnet_cli_telemetry_optout',
    )
    expect(screen.getByRole('button', { name: 'Сохранить' })).toBeDisabled()
    // Вкладка помечена ошибкой — значок со словом для диктора в имени
    const tab = screen.getByRole('tab', { name: /Переменные/ })
    expect(tab.querySelector('svg')).not.toBeNull()
    expect(
      within(tab).getByText(i18n.t('states.error', { ns: 'common' })),
    ).toBeInTheDocument()

    await user.click(
      screen.getByRole('button', {
        name: 'Удалить переменную dotnet_cli_telemetry_optout',
      }),
    )
    // Правок не осталось — «Сохранить» выключена, пометка ошибки снята
    expect(screen.getByRole('button', { name: 'Сохранить' })).toBeDisabled()
    expect(
      screen.getByRole('tab', { name: /Переменные/ }).querySelector('svg'),
    ).toBeNull()
  })

  it('новая пустая строка не показывает ошибку до ввода; клик по счётчику показывает и фокусирует её', async () => {
    const { user } = await openEnvTab()
    await user.click(
      screen.getByRole('button', { name: 'Добавить переменную' }),
    )
    const name = screen.getByLabelText('Имя переменной, строка 2')
    expect(screen.queryByText(/Имя переменной «»/)).not.toBeInTheDocument()
    const bar = screen.getByTestId('form-action-bar')
    const errorButton = within(bar).getByRole('button', {
      name: 'Ошибка: 1',
    })

    await user.click(errorButton)
    expect(name).toHaveFocus()
    expect(
      (await screen.findAllByText(/Имя переменной «» не подходит/)).length,
    ).toBeGreaterThan(0)
  })

  it('дубликат переживает уход с вкладки: сохранение недоступно, строки на месте', async () => {
    const { user } = await openEnvTab()
    // Две строки с одним именем и разными значениями — какая верная, решать
    // пользователю; уход с вкладки не должен молча оставлять одну
    await user.type(
      screen.getByLabelText('Вставка строк KEY=VALUE'),
      'APP_MODE=one{enter}APP_MODE=two',
    )
    await user.click(screen.getByRole('button', { name: 'Добавить строки' }))
    expect(screen.getByRole('button', { name: 'Сохранить' })).toBeDisabled()

    await user.click(screen.getByRole('tab', { name: 'Основное' }))
    expect(screen.getByRole('button', { name: 'Сохранить' })).toBeDisabled()

    // Вкладка помечена ошибкой — имя вкладки включает слово для диктора
    await user.click(screen.getByRole('tab', { name: /Переменные/ }))
    expect(screen.getByLabelText('Значение переменной, строка 2')).toHaveValue(
      'one',
    )
    expect(screen.getByLabelText('Значение переменной, строка 3')).toHaveValue(
      'two',
    )
    expect(screen.getByRole('button', { name: 'Сохранить' })).toBeDisabled()

    await user.clear(screen.getByLabelText('Имя переменной, строка 3'))
    await user.type(
      screen.getByLabelText('Имя переменной, строка 3'),
      'APP_EXTRA',
    )
    expect(screen.getByRole('button', { name: 'Сохранить' })).toBeEnabled()
  })

  it('после перезагрузки версии таблица строится заново: строк с ошибками больше нет', async () => {
    const { user, client } = await openEnvTab()
    await user.click(
      screen.getByRole('button', { name: 'Добавить переменную' }),
    )
    expect(screen.getByRole('button', { name: 'Сохранить' })).toBeDisabled()

    editExternalDocument('image', 'dotnet10', (doc) => {
      doc['title'] = 'Внешняя версия'
    })
    await client.invalidateQueries({ queryKey: ['library'] })
    await screen.findByText(/изменён вне приложения/)

    await user.click(screen.getByRole('button', { name: 'Перезагрузить' }))
    const dialog = screen.getByRole('dialog', {
      name: 'Перезагрузить images/dotnet10.yaml?',
    })
    await user.click(
      within(dialog).getByRole('button', { name: 'Перезагрузить' }),
    )

    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Сохранить' })).toBeDisabled(),
    )
    await user.click(screen.getByRole('tab', { name: 'Переменные' }))
    expect(screen.getByLabelText('Имя переменной, строка 1')).toHaveValue(
      'DOTNET_CLI_TELEMETRY_OPTOUT',
    )
    expect(
      screen.queryByLabelText('Имя переменной, строка 2'),
    ).not.toBeInTheDocument()
    expect(screen.queryByText(/Имя переменной «»/)).not.toBeInTheDocument()
  })
})
