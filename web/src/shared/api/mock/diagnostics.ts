// Домен «Доктор» для режима-заглушки: состояние окружения и отчёт diagnose
// в памяти. Строки подобраны так, чтобы экран показывал и норму, и отклонение
// с действием; «Проверить снова» обновляет только момент проверки.
// Сценарий e2e `no_sbx` отдаёт отчёт без sbx и ошибки маршрутов журнала/diagnose;
// сценарий `daemon_down` — найденный sbx с остановленным демоном (T-3.6.1),
// действие над демоном меняет состояние и проигрывается операцией по шагам.

import { ApiError } from '../errors'
import type {
  DaemonAction,
  DaemonLogTail,
  DiagnoseReport,
  DiagnosticsApi,
  EnvironmentHealth,
  HealthCheck,
} from '../domains/diagnostics'
import {
  immediateMockOperation,
  type MockOperationRunner,
  type MockOperationSpec,
} from './mock-operation'

/** Хвост журнала-заглушки: несколько узнаваемых строк демона */
const MOCK_LOG_LINES = [
  '{"time":"2026-12-14T16:00:01Z","level":"INFO","msg":"daemon started"}',
  '{"time":"2026-12-14T16:00:02Z","level":"INFO","msg":"http request","uri":"/daemon/health"}',
  '{"time":"2026-12-14T16:00:07Z","level":"INFO","msg":"sandbox dotnet10 started"}',
  '{"time":"2026-12-14T16:01:12Z","level":"INFO","msg":"http request","uri":"/daemon/health"}',
]

function mockChecks(daemonDown: boolean): HealthCheck[] {
  return [
    {
      id: 'sbx-path',
      status: 'ok',
      detail: {
        code: 'health.detail.sbx_path',
        params: { path: 'C:/sbx-demo/bin/sbx.exe' },
      },
      problem: null,
      action: null,
      diagnoseId: null,
    },
    {
      id: 'sbx-version',
      status: 'ok',
      detail: {
        code: 'health.detail.sbx_version',
        params: { version: 'v0.56.0' },
      },
      problem: null,
      action: null,
      diagnoseId: null,
    },
    daemonDown
      ? {
          id: 'daemon',
          status: 'fail',
          detail: { code: 'health.detail.daemon_down', params: {} },
          problem: {
            code: 'health.problem.daemon_down',
            params: { state: 'stopped' },
          },
          action: { code: 'health.action.start_daemon', params: {} },
          diagnoseId: 'daemon',
        }
      : {
          id: 'daemon',
          status: 'ok',
          detail: { code: 'health.detail.daemon_up' },
          problem: null,
          action: null,
          diagnoseId: 'daemon',
        },
    {
      id: 'auth',
      status: 'ok',
      detail: { code: 'health.detail.auth_ok' },
      problem: null,
      action: null,
      diagnoseId: 'authentication',
    },
    {
      id: 'virtualization',
      status: 'ok',
      detail: { code: 'health.detail.virtualization_ok' },
      problem: null,
      action: null,
      diagnoseId: 'virtualization',
    },
    {
      id: 'policy',
      status: 'ok',
      detail: { code: 'health.detail.policy_ok' },
      problem: null,
      action: null,
      diagnoseId: 'global-network-policy',
    },
    {
      id: 'telemetry',
      status: 'ok',
      detail: { code: 'health.detail.telemetry_off' },
      problem: null,
      action: null,
      diagnoseId: null,
    },
    {
      id: 'ssh',
      status: 'ok',
      detail: { code: 'health.detail.ssh_ok' },
      problem: null,
      action: null,
      diagnoseId: 'ssh-client-config',
    },
    {
      id: 'builder',
      status: 'unknown',
      detail: { code: 'health.detail.builder_unknown' },
      problem: null,
      action: null,
      diagnoseId: null,
    },
    {
      id: 'registry',
      status: 'unknown',
      detail: { code: 'health.detail.registry_not_probed' },
      problem: null,
      action: { code: 'health.action.recheck', params: {} },
      diagnoseId: null,
    },
    {
      id: 'proxy',
      status: 'unknown',
      detail: { code: 'health.detail.proxy_not_checked' },
      problem: null,
      action: null,
      diagnoseId: null,
    },
    {
      id: 'library',
      status: 'ok',
      detail: {
        code: 'health.detail.library_ok',
        params: { name: 'Демо-библиотека' },
      },
      problem: null,
      action: null,
      diagnoseId: null,
    },
    {
      id: 'images',
      status: 'ok',
      detail: { code: 'health.detail.images_ok', params: { count: 2 } },
      problem: null,
      action: null,
      diagnoseId: null,
    },
    {
      id: 'disk',
      status: 'ok',
      detail: { code: 'health.detail.disk_ok', params: { free: 214748364800 } },
      problem: null,
      action: null,
      diagnoseId: null,
    },
    {
      id: 'build-sandboxes',
      status: 'ok',
      detail: { code: 'health.detail.build_sandboxes_ok' },
      problem: null,
      action: null,
      diagnoseId: null,
    },
    {
      id: 'profile-ports',
      status: 'skipped',
      detail: { code: 'health.detail.profile_ports_skipped' },
      problem: null,
      action: null,
      diagnoseId: null,
    },
    {
      id: 'server-password',
      status: 'skipped',
      detail: { code: 'health.detail.server_password_skipped' },
      problem: null,
      action: null,
      diagnoseId: null,
    },
    {
      id: 'approvals',
      status: 'warn',
      detail: { code: 'health.detail.approvals_pending', params: { count: 1 } },
      problem: { code: 'health.problem.approvals', params: { count: 1 } },
      action: { code: 'health.action.open_approvals', params: {} },
      diagnoseId: null,
    },
    {
      id: 'certificates',
      status: 'ok',
      detail: { code: 'health.detail.certificates_none' },
      problem: null,
      action: null,
      diagnoseId: null,
    },
    {
      id: 'sandbox-certificates',
      status: 'skipped',
      detail: { code: 'health.detail.sandbox_certificates_skipped' },
      problem: null,
      action: null,
      diagnoseId: null,
    },
    {
      id: 'stores',
      status: 'skipped',
      detail: { code: 'health.detail.stores_skipped' },
      problem: null,
      action: null,
      diagnoseId: null,
    },
  ]
}

/** Зависящие от sbx проверки в ограниченном режиме — «нет sbx» */
const NO_SBX_CHECKS = new Set([
  'sbx-version',
  'daemon',
  'auth',
  'virtualization',
  'policy',
  'telemetry',
  'ssh',
  'build-sandboxes',
  'proxy',
])

function noSbxChecks(): HealthCheck[] {
  return mockChecks(false).map((check) => {
    if (check.id === 'sbx-path') {
      return {
        ...check,
        status: 'fail',
        detail: { code: 'health.detail.sbx_path_missing', params: {} },
        problem: { code: 'health.problem.sbx_path_missing', params: {} },
        action: { code: 'health.action.open_onboarding', params: {} },
        diagnoseId: null,
      }
    }
    if (NO_SBX_CHECKS.has(check.id)) {
      return {
        ...check,
        status: 'unknown',
        detail: { code: 'health.check.no_sbx', params: {} },
        problem: null,
        action: null,
        diagnoseId: null,
      }
    }
    return check
  })
}

function mockHealth(
  cached: boolean,
  noSbx = false,
  daemonDown = false,
): EnvironmentHealth {
  const checks = noSbx ? noSbxChecks() : mockChecks(daemonDown)
  const count = (status: HealthCheck['status']) =>
    checks.filter((check) => check.status === status).length
  return {
    checkedAt: new Date().toISOString(),
    cached,
    sbx: noSbx
      ? null
      : {
          found: true,
          path: 'C:/sbx-demo/bin/sbx.exe',
          clientVersion: 'v0.56.0',
          daemonState: daemonDown ? 'stopped' : 'running',
          daemonVersion: 'v0.56.0',
          verified: true,
          verifiedRange: '0.55.2-0.56.0',
        },
    checks,
    summary: {
      ok: count('ok'),
      warn: count('warn'),
      fail: count('fail'),
      unknown: count('unknown'),
      skipped: count('skipped'),
    },
  }
}

const MOCK_DIAGNOSE: DiagnoseReport = {
  checks: [
    {
      id: 'cli-binary',
      name: 'CLI binary',
      status: 'pass',
      message: 'found',
      detail: 'C:/sbx-demo/bin/sbx.exe',
      hint: '',
    },
    {
      id: 'binary-version',
      name: 'Binary version',
      status: 'pass',
      message: 'v0.56.0',
      detail: '',
      hint: '',
    },
    {
      id: 'daemon',
      name: 'Daemon',
      status: 'pass',
      message: 'healthy',
      detail: 'version v0.56.0',
      hint: '',
    },
    {
      id: 'root-user',
      name: 'Root user',
      status: 'skip',
      message: 'not applicable',
      detail: '',
      hint: '',
    },
  ],
  summary: { pass: 3, warn: 0, fail: 0, skip: 1 },
  checkedAt: new Date().toISOString(),
}

export interface MockDiagnosticsOptions {
  /** Ограниченный режим e2e: sbx не найден */
  noSbx?: boolean
  /** Текущее состояние демона в заглушке окружения (сценарий daemon_down) */
  daemonDown?: () => boolean
  /** Действие над демоном меняет состояние заглушки (start/restart/stop) */
  onDaemonAction?: (action: DaemonAction) => void
  /** Проигрыватель операций заглушки: шаги действия по таймеру */
  runOperation?: MockOperationRunner
}

function mockUnavailable(status: number, code: string, technical: string) {
  return new ApiError(status, {
    code,
    params: {},
    technical,
    details: [],
    hints: [],
    output: '',
  })
}

/** Спецификация операции действия над демоном: шаги по контракту ядра */
function daemonOperationSpec(action: DaemonAction): MockOperationSpec {
  const stepIds: MockOperationSpec['steps'][number]['id'][] =
    action === 'stop' ? ['command', 'verify'] : ['command', 'wait', 'verify']
  return {
    type: `system.daemon.${action}`,
    title: { code: `op.system.daemon.${action}` },
    object: null,
    steps: stepIds.map((id) => ({ id, title: `step.daemon.${id}` })),
    delayMs: 150,
  }
}

/** Домен «Доктор» без ядра: фиксированные данные в памяти */
export function createMockDiagnosticsApi(
  options: MockDiagnosticsOptions = {},
): DiagnosticsApi {
  const noSbx = options.noSbx ?? false
  const daemonDown = options.daemonDown ?? (() => false)
  const runOperation = options.runOperation ?? immediateMockOperation
  return {
    async getHealth() {
      return mockHealth(false, noSbx, daemonDown())
    },

    async refreshHealth() {
      return mockHealth(false, noSbx, daemonDown())
    },

    async getDiagnoseReport() {
      if (noSbx) {
        throw mockUnavailable(
          503,
          'diagnose.unavailable',
          'mock: diagnose requires the sbx client',
        )
      }
      return { ...MOCK_DIAGNOSE, checkedAt: new Date().toISOString() }
    },

    async getDaemonLogTail(maxLines?: number): Promise<DaemonLogTail> {
      if (noSbx) {
        throw mockUnavailable(
          503,
          'daemon_logs.unavailable',
          'mock: daemon log tail requires the sbx client',
        )
      }
      const limit = maxLines ?? 1000
      const lines = MOCK_LOG_LINES.slice(
        0,
        Math.max(1, Math.min(limit, MOCK_LOG_LINES.length)),
      )
      return {
        lines: lines.map((text, index) => ({ n: index + 1, text })),
        firstLine: 1,
        truncated: false,
      }
    },

    async daemonAction(action: DaemonAction) {
      // Как в ядре: без клиента sbx действие недоступно
      if (noSbx) {
        throw new ApiError(503, {
          code: 'system.no_sbx',
          params: {},
          technical: 'mock: daemon action requires the sbx client',
          details: [],
          hints: [],
          output: '',
        })
      }
      // Состояние меняется сразу: перечитанное после операции здоровье
      // уже отвечает новым состоянием демона
      options.onDaemonAction?.(action)
      return runOperation(daemonOperationSpec(action))
    },
  }
}
