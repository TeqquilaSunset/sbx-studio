// Домен входящих разрешений (T-3.2.1, FR-NET-08): список ожидающих запросов,
// карточка и ответ операцией `policy.approval`. Один интерфейс — две
// реализации: HTTP (клиент openapi-fetch передаётся из client.ts) и
// режим-заглушка (демо-запросы в памяти; ответ в демо недоступен).

import type { Client } from 'openapi-fetch'

import { ApiError } from '../errors'
import type { ApprovalDetailView, ApprovalView, Operation } from '../contracts'
import type { paths } from '../schema'
import {
  immediateMockOperation,
  type MockOperationRunner,
} from '../mock/mock-operation'

export type {
  ApprovalDetailView,
  ApprovalOption,
  ApprovalView,
} from '../contracts'

/** Поверхность домена: её реализуют HTTP-клиент и режим-заглушка */
export interface NetworkApprovalsApi {
  /** Ожидающие ответа запросы доступа (`policy approval ls`) */
  listApprovals(): Promise<ApprovalView[]>
  /** Карточка запроса с подробностями (`policy approval inspect`) */
  readApproval(approvalId: string): Promise<ApprovalDetailView>
  /** Ответ вариантом операцией `policy.approval` (202) */
  respondApproval(approvalId: string, option: string): Promise<Operation>
}

export interface NetworkApprovalsHttpDeps {
  client: Client<paths>
  unwrap: <T>(
    call: () => Promise<{
      data?: unknown
      error?: unknown
      response: Response
    }>,
  ) => Promise<T>
}

/** HTTP-реализация домена: адреса и разбор ошибок — общие из client.ts */
export function createHttpNetworkApprovalsApi({
  client,
  unwrap,
}: NetworkApprovalsHttpDeps): NetworkApprovalsApi {
  return {
    listApprovals() {
      return unwrap<ApprovalView[]>(() =>
        client.GET('/api/v1/network/approvals'),
      )
    },

    readApproval(approvalId) {
      return unwrap<ApprovalDetailView>(() =>
        client.GET('/api/v1/network/approvals/{approval_id}', {
          params: { path: { approval_id: approvalId } },
        }),
      )
    },

    respondApproval(approvalId, option) {
      return unwrap<Operation>(() =>
        client.POST('/api/v1/network/approvals/{approval_id}/respond', {
          body: { option },
          params: { path: { approval_id: approvalId } },
        }),
      )
    },
  }
}

// ---------------------------------------------------------------------------
// Режим-заглушка: два демо-запроса по контракту пакета 3.2; ответ в демо
// отказывает `sbx.demo_no_record` (как меняющие команды ключей). Сценарий
// e2e «approvals» (не демо) ведёт изменяемый список: старт пустой, тестовый
// хук добавляет демо-запрос, ответ удаляет его и рассылает событие.
// ---------------------------------------------------------------------------

/** Варианты ответа, как их отдаёт CLI 0.57.0 по официальному описанию */
const DEMO_OPTIONS = [
  { id: 'allow', label: 'Allow' },
  { id: 'dismiss', label: 'Dismiss' },
]

const DEMO_APPROVALS: ApprovalDetailView[] = [
  {
    id: 'network:demo-1',
    sandbox: 'demo-tls',
    title: 'api.example.com:443',
    detail: 'No matching allow rule (default deny)',
    options: DEMO_OPTIONS.map((item) => ({ ...item })),
    method: null,
    path: null,
    protocol: 'tcp',
    resourceType: 'net:domain',
    reason: 'approval required by policy (default deny)',
    createdAt: '2026-12-20T08:12:00.000Z',
  },
  {
    id: 'network:demo-2',
    sandbox: 'dotnet10',
    title: 'GET blocked.example.com:443/v1/data',
    detail: 'approval required by policy "corp-baseline"',
    options: DEMO_OPTIONS.map((item) => ({ ...item })),
    method: 'GET',
    path: '/v1/data',
    protocol: 'tcp',
    resourceType: 'http',
    reason: 'approval required by policy "corp-baseline"',
    createdAt: '2026-12-20T08:14:30.000Z',
  },
]

function mockNoSbxError(): ApiError {
  return new ApiError(503, {
    code: 'system.no_sbx',
    params: {},
    technical: 'mock: approvals require the sbx client',
    details: [],
    hints: [],
    output: '',
  })
}

function mockDemoError(): ApiError {
  return new ApiError(409, {
    code: 'sbx.demo_no_record',
    params: {},
    technical: 'mock: responding to approvals is unavailable in demo',
    details: [],
    hints: [],
    output: '',
  })
}

export interface MockNetworkApprovalsOptions {
  /** Ограниченный режим e2e: sbx не найден — всем маршрутам 503 */
  noSbx?: boolean
  /** Демо-режим: два демо-запроса, ответ отказом `sbx.demo_no_record` */
  demo?: boolean
  /** Сценарий e2e «approvals»: изменяемый список, стартует пустым */
  mutable?: boolean
  /** Проигрыватель операций заглушки: шаги операции по таймеру */
  runOperation?: MockOperationRunner
  /** Рассылка события `approval.updated` после смены списка */
  notify?: (approvals: ApprovalView[]) => void
}

export interface MockNetworkApprovalsApi extends NetworkApprovalsApi {
  /** Сценарию e2e: добавить демо-запрос в список и разослать событие */
  pushDemoApproval(approvalId: string): ApprovalView
}

/** Спецификация операции ответа: шаги respond → verify (10.56) */
function respondOperationSpec(
  approvalId: string,
  sandbox: string,
  option: string,
) {
  return {
    type: 'policy.approval',
    title: { code: 'op.policy.approval', params: { sandbox } },
    object: approvalId,
    queueClass: 'policy',
    steps: [
      { id: 'respond', title: 'step.policy_approval.respond' },
      {
        id: 'verify',
        title: 'step.policy_approval.verify',
        detail: { id: approvalId, option },
      },
    ],
    delayMs: 120,
  }
}

/** Домен входящих разрешений без ядра: демо-запросы в памяти */
export function createMockNetworkApprovalsApi(
  options: MockNetworkApprovalsOptions = {},
): MockNetworkApprovalsApi {
  const noSbx = options.noSbx ?? false
  const demo = options.demo ?? false
  const mutable = options.mutable ?? false
  const runOperation = options.runOperation ?? immediateMockOperation
  // Демо видит два запроса; сценарий «approvals» стартует пустым
  let approvals: ApprovalDetailView[] =
    mutable || noSbx ? [] : DEMO_APPROVALS.map((item) => ({ ...item }))

  const notify = () => {
    options.notify?.(approvals.map((item) => ({ ...item })))
  }

  return {
    async listApprovals() {
      if (noSbx) throw mockNoSbxError()
      return approvals.map((item) => ({
        id: item.id,
        sandbox: item.sandbox,
        title: item.title,
        detail: item.detail,
        options: item.options.map((option) => ({ ...option })),
      }))
    },

    async readApproval(approvalId) {
      if (noSbx) throw mockNoSbxError()
      const found = approvals.find((item) => item.id === approvalId)
      if (!found) {
        throw new ApiError(404, {
          code: 'network.approval_not_found',
          params: { id: approvalId },
          technical: `mock: approval ${approvalId} not found`,
          details: [],
          hints: [],
          output: '',
        })
      }
      return {
        ...found,
        options: found.options.map((option) => ({ ...option })),
      }
    },

    async respondApproval(approvalId, option) {
      if (noSbx) throw mockNoSbxError()
      if (demo) throw mockDemoError()
      const found = approvals.find((item) => item.id === approvalId)
      if (!found) {
        throw new ApiError(409, {
          code: 'network.approval_expired',
          params: { id: approvalId },
          technical: `mock: approval ${approvalId} is gone`,
          details: [],
          hints: [],
          output: '',
        })
      }
      if (!found.options.some((item) => item.id === option)) {
        throw new ApiError(400, {
          code: 'network.approval_option_unknown',
          params: { option },
          technical: `mock: option ${option} is not offered by approval ${approvalId}`,
          details: [],
          hints: [],
          output: '',
        })
      }
      // Запрос снимается сразу, как у демона: следующий список уже без него
      approvals = approvals.filter((item) => item.id !== approvalId)
      notify()
      return runOperation(
        respondOperationSpec(approvalId, found.sandbox, option),
      )
    },

    pushDemoApproval(approvalId) {
      const seed = DEMO_APPROVALS.find((item) => item.id === approvalId)
      if (!seed) {
        throw new Error(`mock: unknown demo approval ${approvalId}`)
      }
      if (!approvals.some((item) => item.id === seed.id)) {
        approvals = [
          ...approvals,
          { ...seed, options: seed.options.map((option) => ({ ...option })) },
        ]
      }
      notify()
      return { ...seed, options: seed.options.map((option) => ({ ...option })) }
    },
  }
}
