// Тесты диалога SC-35 «Профиль компании: предпросмотр и применение»
// (FR-REG-14, T-3.14.16): изменения из предпросмотра (подписи, «сейчас →
// станет», совпадающие под свёрткой), пустое состояние и уже применённый
// профиль, применение операцией company.apply с ходом и итогом, предупреждение
// о перезапуске демона, ошибки company.policy_mode_conflict,
// company.profile_invalid и store.unauthorized с обновлением пароля.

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
import { afterEach, describe, expect, it, vi } from 'vitest'

import '@/app/i18n'
import '@/app/i18n-namespaces'
import { i18n } from '@/app/i18n'
import { ApiError, api } from '@/shared/api'
import type {
  CompanyApplyPreview,
  DocumentEnvelope,
  ErrorBody,
  Operation,
  OperationStep,
} from '@/shared/api/contracts'

import { CompanyProfileDialog } from './CompanyProfileDialog'

const NOW = '2027-01-01T10:00:00Z'

function preview(
  overrides: Partial<CompanyApplyPreview> = {},
): CompanyApplyPreview {
  return {
    found: true,
    storeId: 'corp-nexus',
    title: 'Профиль компании «Демо»',
    version: '2027.01',
    updatedAt: NOW,
    digest: 'sha256:demo',
    changes: [
      {
        id: 'sbx.proxy',
        current: '',
        target: 'http://proxy.corp.example:8080',
        changed: true,
      },
      {
        id: 'sbx.noProxy',
        current: [],
        target: ['nexus.corp.example', '*.corp.example'],
        changed: true,
      },
      {
        id: 'sbx.telemetry',
        current: false,
        target: false,
        changed: false,
      },
      {
        id: 'sbx.policyMode',
        current: 'deny-all',
        target: 'balanced',
        changed: true,
      },
      {
        id: 'app.proxyBypass',
        current: ['localhost'],
        target: ['nexus.corp.example', '*.corp.example'],
        changed: true,
      },
      {
        id: 'app.defaultResources',
        current: { cpus: 1, memory: '2g' },
        target: { cpus: 2, memory: '4g' },
        changed: true,
      },
      {
        id: 'certificates',
        current: ['corp-root-ca'],
        target: ['corp-root-ca'],
        changed: false,
      },
      {
        id: 'providers',
        current: [],
        target: ['demo-cloud', 'demo-local'],
        changed: true,
      },
    ],
    applied: false,
    ...overrides,
  }
}

function step(id: string, detail: OperationStep['detail'] = {}): OperationStep {
  return {
    id,
    title: { code: `step.company.${id}`, params: {} },
    status: 'succeeded',
    detail,
    startedAt: NOW,
    finishedAt: NOW,
  }
}

function applyOperation(overrides: Partial<Operation> = {}): Operation {
  return {
    id: 'op-company',
    type: 'company.apply',
    status: 'succeeded',
    title: {
      code: 'op.company.apply',
      params: { store: 'Корпоративный Nexus' },
    },
    object: 'corp-nexus',
    queueClass: 'store:corp-nexus',
    createdAt: NOW,
    startedAt: NOW,
    finishedAt: NOW,
    steps: [
      step('profile', {
        title: 'Профиль компании «Демо»',
        version: '2027.01',
        digest: 'sha256:demo',
      }),
      step('sbx', { requiresRestart: true }),
      step('app', {
        applied: ['app.proxyBypass'],
        already: ['app.defaultResources'],
      }),
      step('certificates', {
        created: ['demo-ca'],
        existing: [],
        different: ['corp-root-ca'],
      }),
      step('providers', { created: ['demo-cloud'], existing: [] }),
      step('applied', {
        title: 'Профиль компании «Демо»',
        version: '2027.01',
        digest: 'sha256:demo',
        requiresRestart: true,
      }),
    ],
    progress: null,
    cancellable: true,
    logSize: 0,
    logLines: 0,
    error: null,
    ...overrides,
  }
}

function errorBody(
  code: string,
  params: Record<string, string> = {},
): ErrorBody {
  return {
    code,
    params,
    technical: code,
    details: [],
    hints: [],
    output: '',
  }
}

function renderDialog(
  props: {
    onClose?: () => void
    onApplied?: () => void
  } = {},
) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  const rootRoute = createRootRoute({
    component: () => (
      <QueryClientProvider client={client}>
        <CompanyProfileDialog
          storeId="corp-nexus"
          storeTitle="Корпоративный Nexus"
          onClose={props.onClose ?? (() => {})}
          onApplied={props.onApplied}
        />
      </QueryClientProvider>
    ),
  })
  const router = createRouter({
    routeTree: rootRoute.addChildren([
      createRoute({
        getParentRoute: () => rootRoute,
        path: '/operations/$id',
        component: () => null,
      }),
    ]),
    history: createMemoryHistory({ initialEntries: ['/'] }),
  })
  render(<RouterProvider router={router} />)
  return { client }
}

afterEach(async () => {
  vi.restoreAllMocks()
  await i18n.changeLanguage('ru')
})

describe('CompanyProfileDialog — предпросмотр (SC-35)', () => {
  it('показывает изменения «сейчас → станет», совпадающие — свёрнуто, и предупреждение о перезапуске', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'getCompanyProfilePreview').mockResolvedValue(preview())
    renderDialog()

    expect(
      await screen.findByRole('dialog', { name: 'Профиль компании' }),
    ).toBeInTheDocument()
    expect(
      await screen.findByText('Профиль компании «Демо» · версия 2027.01'),
    ).toBeInTheDocument()
    expect(
      screen.getByText('Хранилище «Корпоративный Nexus»'),
    ).toBeInTheDocument()

    const changedIds = Array.from(
      document.querySelectorAll(
        'section[aria-label="Что изменится"] [data-change-id]',
      ),
    ).map((element) => element.getAttribute('data-change-id'))
    expect(changedIds).toEqual([
      'sbx.proxy',
      'sbx.noProxy',
      'sbx.policyMode',
      'app.proxyBypass',
      'app.defaultResources',
      'providers',
    ])

    const proxy = document.querySelector<HTMLElement>(
      '[data-change-id="sbx.proxy"]',
    )
    expect(proxy).toHaveTextContent('Прокси')
    expect(proxy).toHaveTextContent('изменится')
    expect(proxy).toHaveTextContent('Сейчас')
    expect(proxy).toHaveTextContent('не задан')
    expect(proxy).toHaveTextContent('Станет')
    expect(proxy).toHaveTextContent('http://proxy.corp.example:8080')

    const policy = document.querySelector<HTMLElement>(
      '[data-change-id="sbx.policyMode"]',
    )
    expect(policy).toHaveTextContent('Режим глобальной политики')
    expect(policy).toHaveTextContent('запрет по умолчанию')
    expect(policy).toHaveTextContent('сбалансированная')

    const resources = document.querySelector<HTMLElement>(
      '[data-change-id="app.defaultResources"]',
    )
    expect(resources).toHaveTextContent('CPU: 1 · память: 2g')
    expect(resources).toHaveTextContent('CPU: 2 · память: 4g')

    // Совпадающие параметры — в свёрнутом блоке со счётчиком
    const unchanged = screen.getByText('Без изменений: 2').closest('details')
    expect(unchanged).not.toBeNull()
    expect(unchanged).not.toHaveAttribute('open')
    await user.click(
      within(unchanged as HTMLElement).getByText('Без изменений: 2'),
    )
    expect(
      within(unchanged as HTMLElement).getByText('Телеметрия sbx'),
    ).toBeInTheDocument()
    expect(
      within(unchanged as HTMLElement).getByText('Сертификаты'),
    ).toBeInTheDocument()
    const telemetryRow = within(unchanged as HTMLElement)
      .getByText('Телеметрия sbx')
      .closest('[data-change-id="sbx.telemetry"]')
    expect(telemetryRow).toHaveTextContent('выключена')

    expect(
      screen.getByText(/Применение изменит настройки sbx и приложения/),
    ).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Применить' })).toBeEnabled()
    expect(screen.getByRole('button', { name: 'Отмена' })).toBeInTheDocument()
  })

  it('нет изменений — «Изменений нет» и только «Закрыть»', async () => {
    vi.spyOn(api, 'getCompanyProfilePreview').mockResolvedValue(
      preview({
        changes: [
          {
            id: 'sbx.proxy',
            current: 'http://p:1',
            target: 'http://p:1',
            changed: false,
          },
        ],
        applied: false,
      }),
    )
    renderDialog()
    expect(await screen.findByText('Изменений нет')).toBeInTheDocument()
    expect(
      screen.getByText(
        'Настройки sbx и приложения уже совпадают с профилем компании.',
      ),
    ).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Применить' })).toBeNull()
    expect(
      screen.getAllByRole('button', { name: 'Закрыть' }).length,
    ).toBeGreaterThanOrEqual(1)
  })

  it('профиль уже применялся, но настройки разошлись — «Применить заново» и пояснение', async () => {
    vi.spyOn(api, 'getCompanyProfilePreview').mockResolvedValue(
      preview({
        changes: [
          { id: 'sbx.proxy', current: '', target: 'http://p:1', changed: true },
        ],
        applied: true,
      }),
    )
    renderDialog()
    expect(
      await screen.findByText(
        /Профиль уже применялся, но настройки с ним разошлись/,
      ),
    ).toBeInTheDocument()
    expect(
      screen.getByRole('button', { name: 'Применить заново' }),
    ).toBeEnabled()
  })

  it('профиль уже применён и совпадает — «Профиль уже применён» без применения', async () => {
    vi.spyOn(api, 'getCompanyProfilePreview').mockResolvedValue(
      preview({
        changes: [
          {
            id: 'sbx.proxy',
            current: '',
            target: 'http://p:1',
            changed: false,
          },
        ],
        applied: true,
      }),
    )
    renderDialog()
    expect(await screen.findByText('Профиль уже применён')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Применить' })).toBeNull()
    expect(
      screen.queryByRole('button', { name: 'Применить заново' }),
    ).toBeNull()
    expect(
      screen.getAllByRole('button', { name: 'Закрыть' }).length,
    ).toBeGreaterThanOrEqual(1)
  })

  it('профиля нет — пустое состояние «В профиле компании нет настроек»', async () => {
    vi.spyOn(api, 'getCompanyProfilePreview').mockResolvedValue({
      found: false,
      storeId: 'corp-nexus',
      title: null,
      version: null,
      updatedAt: null,
      digest: null,
      changes: [],
      applied: false,
    })
    renderDialog()
    expect(
      await screen.findByText('В профиле компании нет настроек'),
    ).toBeInTheDocument()
    expect(
      screen.getByText(/В хранилище «Корпоративный Nexus» нет файла профиля/),
    ).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Применить/ })).toBeNull()
  })
})

describe('CompanyProfileDialog — применение и ошибки', () => {
  it('«Применить» шлёт POST, показывает ход операции, итог и предупреждение о перезапуске', async () => {
    const user = userEvent.setup()
    const onClose = vi.fn()
    const onApplied = vi.fn()
    vi.spyOn(api, 'getCompanyProfilePreview').mockResolvedValue(preview())
    const apply = vi
      .spyOn(api, 'applyCompanyProfile')
      .mockResolvedValue(applyOperation())
    renderDialog({ onClose, onApplied })

    await screen.findByText('Что изменится')
    await user.click(screen.getByRole('button', { name: 'Применить' }))

    await waitFor(() => expect(apply).toHaveBeenCalledWith('corp-nexus'))
    expect(
      await screen.findByText('Профиль компании применён'),
    ).toBeInTheDocument()
    expect(
      screen.getByText('Профиль «Профиль компании «Демо»» (2027.01) применён.'),
    ).toBeInTheDocument()
    expect(
      screen.getByText('Применение профиля компании «Корпоративный Nexus»'),
    ).toBeInTheDocument()
    expect(screen.getByText('Применение настроек sbx')).toBeInTheDocument()
    expect(
      screen.getByText(
        'Настройки приложения изменены: Обход прокси для приложения',
      ),
    ).toBeInTheDocument()
    expect(
      screen.getByText(
        'Настройки приложения уже совпадали: Ресурсы песочниц по умолчанию',
      ),
    ).toBeInTheDocument()
    expect(
      screen.getByText('Добавлены сертификаты: demo-ca'),
    ).toBeInTheDocument()
    expect(
      screen.getByText(
        'Сертификаты с другим содержимым оставлены как есть: corp-root-ca',
      ),
    ).toBeInTheDocument()
    expect(
      screen.getByText('Добавлены провайдеры: demo-cloud'),
    ).toBeInTheDocument()
    expect(screen.getByTestId('company-restart-warning')).toHaveTextContent(
      /подействует после перезапуска демона sbx/,
    )
    expect(onApplied).toHaveBeenCalledTimes(1)
    expect(onClose).not.toHaveBeenCalled()

    await user.click(screen.getByRole('button', { name: 'Готово' }))
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('company.profile_invalid показывается карточкой с переводом и повтором', async () => {
    const user = userEvent.setup()
    const list = vi
      .spyOn(api, 'getCompanyProfilePreview')
      .mockRejectedValueOnce(
        new ApiError(409, errorBody('company.profile_invalid')),
      )
      .mockResolvedValueOnce(preview({ changes: [] }))
    renderDialog()

    expect(
      await screen.findByText('Не удалось прочитать профиль компании'),
    ).toBeInTheDocument()
    expect(
      screen.getByText(
        'Профиль компании не разбирается — проверьте YAML по схеме schemas/company-profile.json',
      ),
    ).toBeInTheDocument()
    expect(screen.getByText('company.profile_invalid')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Повторить' }))
    await waitFor(() => expect(list).toHaveBeenCalledTimes(2))
    expect(await screen.findByText('Изменений нет')).toBeInTheDocument()
  })

  it('store.unauthorized при чтении — «Обновить пароль» открывает диалог и перечитывает предпросмотр', async () => {
    const user = userEvent.setup()
    const list = vi
      .spyOn(api, 'getCompanyProfilePreview')
      .mockRejectedValueOnce(new ApiError(401, errorBody('store.unauthorized')))
      .mockResolvedValueOnce(preview())
    const save = vi.spyOn(api, 'saveStore').mockResolvedValue({
      document: { schema: 1 } as unknown as Record<string, unknown>,
      hash: 'h2',
      modifiedAt: NOW,
    } satisfies DocumentEnvelope)
    renderDialog()

    const login = await screen.findByRole('button', {
      name: 'Обновить пароль',
    })
    await user.click(login)

    const passwordDialog = await screen.findByRole('dialog', {
      name: 'Обновить пароль хранилища «Корпоративный Nexus»',
    })
    const passwordInput =
      await within(passwordDialog).findByLabelText(/^Новый пароль/)
    await user.type(passwordInput, 'new-secret-MARKER')
    await user.click(
      within(passwordDialog).getByRole('button', { name: 'Сохранить пароль' }),
    )

    await waitFor(() => expect(list).toHaveBeenCalledTimes(2))
    expect(save).toHaveBeenCalledWith(
      'corp-nexus',
      expect.anything(),
      expect.anything(),
      'new-secret-MARKER',
    )
    expect(
      await screen.findByRole('dialog', { name: 'Профиль компании' }),
    ).toBeInTheDocument()
    expect(await screen.findByText('Что изменится')).toBeInTheDocument()
  })

  it('company.policy_mode_conflict показывает текущий и целевой режим словами и «Повторить»', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'getCompanyProfilePreview').mockResolvedValue(preview())
    const apply = vi
      .spyOn(api, 'applyCompanyProfile')
      .mockResolvedValueOnce(
        applyOperation({
          status: 'failed',
          steps: [step('profile'), { ...step('sbx'), status: 'failed' }],
          error: errorBody('company.policy_mode_conflict', {
            current: 'deny-all',
            target: 'allow-all',
          }),
        }),
      )
      .mockResolvedValueOnce(applyOperation())
    renderDialog()

    await screen.findByText('Что изменится')
    await user.click(screen.getByRole('button', { name: 'Применить' }))

    expect(
      await screen.findByText('Не удалось применить профиль компании'),
    ).toBeInTheDocument()
    expect(
      screen.getByText(
        /Режим глобальной политики уже «запрет по умолчанию», профиль требует «разрешено всё»/,
      ),
    ).toBeInTheDocument()
    const retry = screen.getByRole('button', { name: 'Повторить' })
    await user.click(retry)
    await waitFor(() => expect(apply).toHaveBeenCalledTimes(2))
    expect(
      await screen.findByText('Профиль компании применён'),
    ).toBeInTheDocument()
  })
})
