// Тесты повтора проверок без сборки (T-3.9.9): кнопка вызывает image.check,
// операция отслеживается, отчёт перечитывается; при pipeline.template_missing
// показывается карточка с действием «Собрать».

import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, describe, expect, it, vi } from 'vitest'

import '@/app/i18n'
import '@/app/i18n-namespaces'
import { ApiError, api } from '@/shared/api'
import type {
  Operation,
  RenderFile,
  RenderManifest,
} from '@/shared/api/contracts'
import type { EnvironmentHealth } from '@/shared/api/domains/diagnostics'

import { ChecksTab } from './ChecksTab'

function health(): EnvironmentHealth {
  return {
    checkedAt: '2026-12-16T10:00:00.000Z',
    cached: false,
    sbx: {
      found: true,
      path: 'C:/tools/sbx.exe',
      clientVersion: 'v0.56.0',
      daemonState: 'running',
      daemonVersion: 'v0.56.0',
      verified: true,
      verifiedRange: '0.55.2-0.56.0',
    },
    checks: [],
    summary: { ok: 0, warn: 0, fail: 0, unknown: 0, skipped: 0 },
  }
}

function operation(
  type: string,
  titleCode: string,
  id: string,
  status: Operation['status'] = 'succeeded',
): Operation {
  const at = '2026-12-16T10:00:00.000Z'
  return {
    id,
    type,
    status,
    title: { code: titleCode, params: { name: 'dotnet10' } },
    object: 'dotnet10',
    queueClass: 'build',
    createdAt: at,
    startedAt: at,
    finishedAt: at,
    steps: [],
    progress: null,
    cancellable: false,
    logSize: 0,
    logLines: 0,
    error: null,
  }
}

function renderTab(onBuild = vi.fn()) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  const invalidate = vi.spyOn(client, 'invalidateQueries')
  render(
    <QueryClientProvider client={client}>
      <ChecksTab imageId="dotnet10" onGoToLine={() => {}} onBuild={onBuild} />
    </QueryClientProvider>,
  )
  return { client, invalidate, onBuild }
}

afterEach(() => {
  vi.restoreAllMocks()
  window.sessionStorage.clear()
})

describe('ChecksTab — повтор проверок без сборки (T-3.9.9)', () => {
  it('кнопка вызывает image.check и обновляет отчёт по завершении', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'getHealth').mockResolvedValue(health())
    const check = vi
      .spyOn(api, 'checkImage')
      .mockResolvedValue(
        operation('image.check', 'op.image.check', 'op-check-1'),
      )
    vi.spyOn(api, 'getOperation').mockResolvedValue(
      operation('image.check', 'op.image.check', 'op-check-1'),
    )
    const { invalidate } = renderTab()

    const button = await screen.findByRole('button', {
      name: 'Повторить проверки без сборки',
    })
    await user.click(button)

    await waitFor(() => expect(check).toHaveBeenCalledWith('dotnet10'))
    await waitFor(() =>
      expect(invalidate).toHaveBeenCalledWith({
        queryKey: ['build', 'report', 'dotnet10'],
        exact: true,
      }),
    )
    expect(invalidate).toHaveBeenCalledWith({
      queryKey: ['library', 'images', 'states'],
    })
    expect(invalidate).toHaveBeenCalledWith({
      queryKey: ['library', 'images', 'list'],
    })
  })

  it('pipeline.template_missing показывает карточку с действием «Собрать» и зовёт onBuild', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'getHealth').mockResolvedValue(health())
    vi.spyOn(api, 'checkImage').mockRejectedValue(
      new ApiError(409, {
        code: 'pipeline.template_missing',
        params: {},
        technical: 'template missing',
        details: [],
        hints: ['pipeline.hint.build_first'],
        output: '',
      }),
    )
    const build = vi.spyOn(api, 'buildImage')
    const { onBuild } = renderTab()

    await user.click(
      await screen.findByRole('button', {
        name: 'Повторить проверки без сборки',
      }),
    )

    const message = await screen.findByText(
      'Шаблон образа не найден — сначала соберите образ',
    )
    expect(
      screen.getByText(
        'Соберите образ — шаблон появится после успешной сборки',
      ),
    ).toBeInTheDocument()
    const wrapper = message.closest('section')?.parentElement
    expect(wrapper).not.toBeNull()
    await user.click(
      within(wrapper as HTMLElement).getByRole('button', { name: 'Собрать' }),
    )

    expect(onBuild).toHaveBeenCalledOnce()
    expect(build).not.toHaveBeenCalled()
  })

  it('на вкладке нет кнопок «Собрать» и «Проверить перед сборкой»', async () => {
    vi.spyOn(api, 'getHealth').mockResolvedValue(health())
    renderTab()
    expect(
      await screen.findByRole('button', { name: 'Проверить' }),
    ).toBeInTheDocument()
    expect(
      screen.getByRole('button', { name: 'Предпросмотр рендера' }),
    ).toBeInTheDocument()
    expect(
      screen.getByRole('button', { name: 'Повторить проверки без сборки' }),
    ).toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: 'Собрать' }),
    ).not.toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: 'Проверить перед сборкой' }),
    ).not.toBeInTheDocument()
  })
})

describe('ChecksTab — прерванная операция (P1-3, T-3.13.3)', () => {
  it('прерванная проверка — нейтральное «Прервано», без «Проверка прошла» и без записи в кеш сеанса', async () => {
    const user = userEvent.setup()
    const interrupted = operation(
      'image.validate',
      'op.image.validate',
      'op-validate-int',
      'interrupted',
    )
    vi.spyOn(api, 'submitImageValidate').mockResolvedValue(interrupted)
    vi.spyOn(api, 'getOperation').mockResolvedValue(interrupted)
    const { client } = renderTab()

    await user.click(await screen.findByRole('button', { name: 'Проверить' }))

    expect(
      await screen.findByText('Проверка прервана — запустите её снова.'),
    ).toBeInTheDocument()
    expect(screen.getByText('Прервано')).toBeInTheDocument()
    expect(screen.queryByText('Проверка прошла')).not.toBeInTheDocument()
    expect(
      screen.queryByText('Ошибок и предупреждений нет'),
    ).not.toBeInTheDocument()
    expect(screen.queryByText('Проверка не прошла')).not.toBeInTheDocument()
    expect(
      client.getQueryData(['library', 'images', 'dotnet10', 'validate']),
    ).toBeUndefined()
  })

  it('прерванный рендер — нейтральное «Прервано», не сбой', async () => {
    const user = userEvent.setup()
    const interrupted = operation(
      'image.render',
      'op.image.render',
      'op-render-int',
      'interrupted',
    )
    vi.spyOn(api, 'submitImageRender').mockResolvedValue(interrupted)
    vi.spyOn(api, 'getOperation').mockResolvedValue(interrupted)
    renderTab()

    await user.click(
      await screen.findByRole('button', { name: 'Предпросмотр рендера' }),
    )

    expect(
      await screen.findByText('Рендер прерван — запустите его снова.'),
    ).toBeInTheDocument()
    expect(screen.getByText('Прервано')).toBeInTheDocument()
    expect(
      screen.queryByText('Предпросмотр не получен'),
    ).not.toBeInTheDocument()
  })

  it('прерванный «Повторить проверки» — нейтральное «Прервано», кнопка доступна', async () => {
    const user = userEvent.setup()
    const interrupted = operation(
      'image.check',
      'op.image.check',
      'op-check-int',
      'interrupted',
    )
    vi.spyOn(api, 'checkImage').mockResolvedValue(interrupted)
    vi.spyOn(api, 'getOperation').mockResolvedValue(interrupted)
    renderTab()

    const repeat = await screen.findByRole('button', {
      name: 'Повторить проверки без сборки',
    })
    await user.click(repeat)

    expect(
      await screen.findByText('Проверка прервана — запустите её снова.'),
    ).toBeInTheDocument()
    expect(screen.getByText('Прервано')).toBeInTheDocument()
    expect(repeat).toBeEnabled()
    expect(
      screen.queryByText('Повторить проверки не удалось'),
    ).not.toBeInTheDocument()
  })
})

function previousMissing(): ApiError {
  return new ApiError(404, {
    code: 'render.previous_missing',
    params: { name: 'dotnet10' },
    technical: 'no previous render',
    details: [],
    hints: [],
    output: '',
  })
}

function fileNotFound(path: string): ApiError {
  return new ApiError(404, {
    code: 'render.file_not_found',
    params: { path },
    technical: `mock: file ${path} not found`,
    details: [],
    hints: [],
    output: '',
  })
}

describe('ChecksTab — предпросмотр рендера: содержимое и различия (T-3.13.88)', () => {
  function manifest(
    outputs: Record<string, string>,
    contents?: Record<string, string>,
  ): RenderManifest {
    return {
      schemaVersion: 1,
      image: { name: 'dotnet10' },
      inputs: {
        image: 'hash',
        groups: {},
        provider: null,
        certificates: {},
        catalog: 'catalog',
        arch: 'x64',
      },
      outputs,
      ...(contents === undefined ? {} : { contents }),
      assets: [],
    }
  }

  function mockManifestQueries(
    readCurrent: () => RenderManifest,
    readPrevious: () => RenderManifest | null,
  ) {
    return vi
      .spyOn(api, 'readImageRenderManifest')
      .mockImplementation(async (_id, revision = 'current') => {
        if (revision === 'previous') {
          const previous = readPrevious()
          if (previous === null) throw previousMissing()
          return previous
        }
        return readCurrent()
      })
  }

  async function openRender(user: ReturnType<typeof userEvent.setup>) {
    await user.click(
      await screen.findByRole('button', { name: 'Предпросмотр рендера' }),
    )
    expect(await screen.findByText('Файлы кита')).toBeInTheDocument()
  }

  it('раскрывает содержимое файла из contents манифеста: первые строки и «Показать полностью»', async () => {
    const user = userEvent.setup()
    const renderOp = operation('image.render', 'op.image.render', 'op-render-1')
    vi.spyOn(api, 'submitImageRender').mockResolvedValue(renderOp)
    vi.spyOn(api, 'getOperation').mockResolvedValue(renderOp)
    const content = Array.from(
      { length: 12 },
      (_, index) => `line ${index + 1}`,
    ).join('\n')
    mockManifestQueries(
      () => manifest({ 'kit.yaml': 'sha-kit' }, { 'kit.yaml': content }),
      () => null,
    )
    renderTab()

    await openRender(user)
    await user.click(screen.getByRole('button', { name: 'kit.yaml' }))

    expect(screen.getByText(/line 10/)).toBeInTheDocument()
    expect(screen.queryByText(/line 11/)).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Показать полностью' }))
    expect(screen.getByText(/line 12/)).toBeInTheDocument()
  })

  it('раскрывает файл через render/file: загрузка, текст и обрезка', async () => {
    const user = userEvent.setup()
    const renderOp = operation('image.render', 'op.image.render', 'op-render-2')
    vi.spyOn(api, 'submitImageRender').mockResolvedValue(renderOp)
    vi.spyOn(api, 'getOperation').mockResolvedValue(renderOp)
    mockManifestQueries(
      () => manifest({ 'kit.yaml': 'sha-kit' }),
      () => null,
    )
    let resolveFile!: (file: RenderFile) => void
    const pending = new Promise<RenderFile>((resolve) => {
      resolveFile = resolve
    })
    const readFile = vi
      .spyOn(api, 'readImageRenderFile')
      .mockReturnValue(pending)
    renderTab()

    await openRender(user)
    await user.click(screen.getByRole('button', { name: 'kit.yaml' }))
    expect(readFile).toHaveBeenCalledWith('dotnet10', 'kit.yaml', 'current')
    expect(screen.getByText('Читаю файл…')).toBeInTheDocument()

    resolveFile({
      path: 'kit.yaml',
      content: 'line 1\nline 2',
      truncated: true,
      binary: false,
    })
    expect(await screen.findByText(/line 2/)).toBeInTheDocument()
    expect(
      screen.getByText('Показаны первые 256 КиБ файла'),
    ).toBeInTheDocument()
  })

  it('двоичный файл: содержание не показывается', async () => {
    const user = userEvent.setup()
    const renderOp = operation(
      'image.render',
      'op.image.render',
      'op-render-bin',
    )
    vi.spyOn(api, 'submitImageRender').mockResolvedValue(renderOp)
    vi.spyOn(api, 'getOperation').mockResolvedValue(renderOp)
    mockManifestQueries(
      () => manifest({ 'blob.bin': 'sha-bin' }),
      () => null,
    )
    vi.spyOn(api, 'readImageRenderFile').mockResolvedValue({
      path: 'blob.bin',
      content: '',
      truncated: false,
      binary: true,
    })
    renderTab()

    await openRender(user)
    await user.click(screen.getByRole('button', { name: 'blob.bin' }))
    expect(
      await screen.findByText('Двоичный файл, содержание не показывается'),
    ).toBeInTheDocument()
  })

  it('ошибка чтения файла — карточка ошибки', async () => {
    const user = userEvent.setup()
    const renderOp = operation(
      'image.render',
      'op.image.render',
      'op-render-err',
    )
    vi.spyOn(api, 'submitImageRender').mockResolvedValue(renderOp)
    vi.spyOn(api, 'getOperation').mockResolvedValue(renderOp)
    mockManifestQueries(
      () => manifest({ 'kit.yaml': 'sha-kit' }),
      () => null,
    )
    vi.spyOn(api, 'readImageRenderFile').mockRejectedValue(
      fileNotFound('kit.yaml'),
    )
    renderTab()

    await openRender(user)
    await user.click(screen.getByRole('button', { name: 'kit.yaml' }))
    expect(await screen.findByText('Файл не прочитан')).toBeInTheDocument()
    expect(
      screen.getByText('Файл «kit.yaml» не входит в рендер образа'),
    ).toBeInTheDocument()
  })

  it('без предыдущего рендера показывает строку вместо перечня изменений', async () => {
    const user = userEvent.setup()
    const renderOp = operation('image.render', 'op.image.render', 'op-render-5')
    vi.spyOn(api, 'submitImageRender').mockResolvedValue(renderOp)
    vi.spyOn(api, 'getOperation').mockResolvedValue(renderOp)
    mockManifestQueries(
      () => manifest({ 'kit.yaml': 'sha-kit' }, { 'kit.yaml': 'title: A' }),
      () => null,
    )
    renderTab()

    await openRender(user)
    expect(
      await screen.findByText(
        'Предыдущего рендера нет — различия покажутся после следующего рендера',
      ),
    ).toBeInTheDocument()
  })

  it('показывает изменения с прошлого рендера и различие файла через DiffDialog', async () => {
    const user = userEvent.setup()
    const firstOp = operation('image.render', 'op.image.render', 'op-render-3')
    const secondOp = operation('image.render', 'op.image.render', 'op-render-4')
    vi.spyOn(api, 'submitImageRender')
      .mockResolvedValueOnce(firstOp)
      .mockResolvedValueOnce(secondOp)
    vi.spyOn(api, 'getOperation').mockImplementation(async (id) =>
      id === 'op-render-4' ? secondOp : firstOp,
    )
    const first = manifest(
      { 'kit.yaml': 'sha-old', 'old.txt': 'sha-old-file' },
      { 'kit.yaml': 'title: Old', 'old.txt': 'old' },
    )
    const second = manifest(
      { 'kit.yaml': 'sha-new', Dockerfile: 'sha-docker' },
      { 'kit.yaml': 'title: New', Dockerfile: 'FROM ubuntu' },
    )
    let currentManifest = first
    let previousManifest: RenderManifest | null = null
    mockManifestQueries(
      () => currentManifest,
      () => previousManifest,
    )
    renderTab()

    await openRender(user)
    await waitFor(() =>
      expect(api.readImageRenderManifest).toHaveBeenCalledWith(
        'dotnet10',
        'current',
      ),
    )

    currentManifest = second
    previousManifest = first
    await user.click(
      screen.getByRole('button', { name: 'Предпросмотр рендера' }),
    )
    expect(await screen.findByText('Изменены: kit.yaml')).toBeInTheDocument()
    expect(screen.getByText('Новые: Dockerfile')).toBeInTheDocument()
    expect(screen.getByText('Удалены: old.txt')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'kit.yaml' }))
    await user.click(screen.getByRole('button', { name: 'Показать различия' }))
    const dialog = await screen.findByRole('dialog', {
      name: 'Различия: kit.yaml',
    })
    expect(within(dialog).getByText('title: Old')).toBeInTheDocument()
    expect(within(dialog).getByText('title: New')).toBeInTheDocument()
  })

  it('диалог различия читает previous и current через render/file', async () => {
    const user = userEvent.setup()
    const renderOp = operation('image.render', 'op.image.render', 'op-render-6')
    vi.spyOn(api, 'submitImageRender').mockResolvedValue(renderOp)
    vi.spyOn(api, 'getOperation').mockResolvedValue(renderOp)
    const first = manifest({ 'kit.yaml': 'sha-old' })
    const second = manifest({ 'kit.yaml': 'sha-new' })
    mockManifestQueries(
      () => second,
      () => first,
    )
    const readFile = vi
      .spyOn(api, 'readImageRenderFile')
      .mockImplementation(async (_id, path, revision): Promise<RenderFile> => ({
        path,
        content: revision === 'previous' ? 'title: Old' : 'title: New',
        truncated: false,
        binary: false,
      }))
    renderTab()

    await openRender(user)
    expect(await screen.findByText('Изменены: kit.yaml')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'kit.yaml' }))
    await user.click(
      await screen.findByRole('button', { name: 'Показать различия' }),
    )
    const dialog = await screen.findByRole('dialog', {
      name: 'Различия: kit.yaml',
    })
    expect(await within(dialog).findByText('title: Old')).toBeInTheDocument()
    expect(within(dialog).getByText('title: New')).toBeInTheDocument()
    expect(readFile).toHaveBeenCalledWith('dotnet10', 'kit.yaml', 'previous')
  })

  it('файла в previous нет — показывает его как добавленный', async () => {
    const user = userEvent.setup()
    const renderOp = operation('image.render', 'op.image.render', 'op-render-7')
    vi.spyOn(api, 'submitImageRender').mockResolvedValue(renderOp)
    vi.spyOn(api, 'getOperation').mockResolvedValue(renderOp)
    const first = manifest({})
    const second = manifest({ 'kit.yaml': 'sha-new' })
    mockManifestQueries(
      () => second,
      () => first,
    )
    vi.spyOn(api, 'readImageRenderFile').mockImplementation(
      async (_id, path, revision): Promise<RenderFile> => {
        if (revision === 'previous') throw fileNotFound(path)
        return {
          path,
          content: 'FROM ubuntu',
          truncated: false,
          binary: false,
        }
      },
    )
    renderTab()

    await openRender(user)
    expect(await screen.findByText('Новые: kit.yaml')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'kit.yaml' }))
    await user.click(
      await screen.findByRole('button', { name: 'Показать различия' }),
    )
    const dialog = await screen.findByRole('dialog', {
      name: 'Различия: kit.yaml',
    })
    expect(await within(dialog).findByText('FROM ubuntu')).toBeInTheDocument()
    expect(
      within(dialog).getByText(/добавлено 1, удалено 0/),
    ).toBeInTheDocument()
  })

  it('двоичный файл в различии — пояснение вместо сравнения', async () => {
    const user = userEvent.setup()
    const renderOp = operation('image.render', 'op.image.render', 'op-render-8')
    vi.spyOn(api, 'submitImageRender').mockResolvedValue(renderOp)
    vi.spyOn(api, 'getOperation').mockResolvedValue(renderOp)
    const first = manifest({ 'blob.bin': 'sha-old' })
    const second = manifest({ 'blob.bin': 'sha-new' })
    mockManifestQueries(
      () => second,
      () => first,
    )
    vi.spyOn(api, 'readImageRenderFile').mockImplementation(
      async (_id, path): Promise<RenderFile> => ({
        path,
        content: '',
        truncated: false,
        binary: true,
      }),
    )
    renderTab()

    await openRender(user)
    expect(await screen.findByText('Изменены: blob.bin')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'blob.bin' }))
    await user.click(
      await screen.findByRole('button', { name: 'Показать различия' }),
    )
    const dialog = await screen.findByRole('dialog', {
      name: 'Различия: blob.bin',
    })
    expect(
      await within(dialog).findByText('Двоичный файл — различия не строятся'),
    ).toBeInTheDocument()
  })

  it('обрезанный файл в различии — пояснение вместо сравнения', async () => {
    const user = userEvent.setup()
    const renderOp = operation('image.render', 'op.image.render', 'op-render-9')
    vi.spyOn(api, 'submitImageRender').mockResolvedValue(renderOp)
    vi.spyOn(api, 'getOperation').mockResolvedValue(renderOp)
    const first = manifest({ 'kit.yaml': 'sha-old' })
    const second = manifest({ 'kit.yaml': 'sha-new' })
    mockManifestQueries(
      () => second,
      () => first,
    )
    vi.spyOn(api, 'readImageRenderFile').mockImplementation(
      async (_id, path): Promise<RenderFile> => ({
        path,
        content: 'partial',
        truncated: true,
        binary: false,
      }),
    )
    renderTab()

    await openRender(user)
    expect(await screen.findByText('Изменены: kit.yaml')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'kit.yaml' }))
    await user.click(
      await screen.findByRole('button', { name: 'Показать различия' }),
    )
    const dialog = await screen.findByRole('dialog', {
      name: 'Различия: kit.yaml',
    })
    expect(
      await within(dialog).findByText(
        'Файл обрезан до 256 КиБ — различия не строятся',
      ),
    ).toBeInTheDocument()
  })
})
