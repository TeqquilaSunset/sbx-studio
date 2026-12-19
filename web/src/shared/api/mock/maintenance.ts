// Домен обслуживания для режима-заглушки (пакет 3.6): операции выхода,
// обновления и сброса проигрываются общим движком операций. Сценарий e2e
// «обновления нет» (update.failed с выводом CLI) включается тестовым хуком
// window.sbxMockUpdateAvailable=false; без работающего демона обновление
// отвечает 503 daemon.not_running, как в ядре.

import { ApiError } from '../errors'
import type { Operation } from '../contracts'
import type { MaintenanceApi, ResetBody } from '../domains/maintenance'
import {
  immediateMockOperation,
  type MockOperationRunner,
  type MockOperationSpec,
} from './mock-operation'

declare global {
  interface Window {
    /** Тестовый хук e2e: false — демон не скачал обновление (update.failed) */
    sbxMockUpdateAvailable?: boolean
  }
}

export interface MockMaintenanceOptions {
  /** Текущее состояние демона в заглушке окружения; обновление требует его */
  daemonDown?: () => boolean
  /** Скачано ли демоном обновление (сценарий e2e «обновления нет») */
  updateAvailable?: () => boolean
  /** Выход выполнен: заглушка меняет состояние входа окружения */
  onLogout?: () => void
  /** Обновление поставлено: демон снова работает */
  onUpdate?: () => void
  /** Сброс выполнен: заглушка помечает шаги мастера как не пройденные */
  onReset?: () => void
  /** Движок операций заглушки: шаги с задержкой и запись в хранилище */
  runOperation?: MockOperationRunner
}

/** Версии sbx после обновления в заглушке (было v0.56.0) */
const UPDATED_VERSION = 'v0.57.0'

/** Спецификация операции выхода: шаги по контракту ядра */
function logoutSpec(): MockOperationSpec {
  return {
    type: 'system.logout',
    title: { code: 'op.system.logout' },
    object: null,
    steps: [
      { id: 'command', title: 'step.logout.command' },
      {
        id: 'verify',
        title: 'step.logout.verify',
        detail: { signedOut: true },
      },
    ],
    delayMs: 150,
  }
}

/** Спецификация операции обновления: успех или «обновления нет» */
function updateSpec(updateAvailable: boolean): MockOperationSpec {
  const steps: MockOperationSpec['steps'] = [
    { id: 'command', title: 'step.update.command' },
    { id: 'wait', title: 'step.update.wait' },
    {
      id: 'verify',
      title: 'step.update.verify',
      detail: {
        clientVersion: UPDATED_VERSION,
        serverVersion: UPDATED_VERSION,
      },
    },
  ]
  if (updateAvailable) {
    return {
      type: 'system.update',
      title: { code: 'op.system.update' },
      object: null,
      steps,
      delayMs: 150,
    }
  }
  // Частый случай: демон не скачивал обновление — CLI завершается с ошибкой
  return {
    type: 'system.update',
    title: { code: 'op.system.update' },
    object: null,
    steps,
    delayMs: 150,
    failure: {
      stepId: 'command',
      error: {
        code: 'update.failed',
        params: { exitCode: 1 },
        technical: 'sbx update exited with code 1',
        details: [],
        hints: [],
        output: [
          'checking for staged updates',
          'error: no update has been downloaded and verified yet',
          'the daemon stages an update in the background when a release is available;',
          'try again later or update sbx manually',
        ].join('\n'),
      },
    },
  }
}

/** Спецификация операции сброса: не отменяется, шаги мастера в detail refresh */
function resetSpec(preserveSecrets: boolean): MockOperationSpec {
  return {
    type: 'system.reset',
    title: { code: 'op.system.reset' },
    object: null,
    steps: [
      {
        id: 'command',
        title: 'step.reset.command',
        detail: { preserveSecrets },
      },
      { id: 'verify', title: 'step.reset.verify' },
      {
        id: 'refresh',
        title: 'step.reset.refresh',
        detail: {
          stepsReset: ['login', 'policy', 'telemetry', 'ssh'],
          daemonStarted: true,
        },
      },
    ],
    delayMs: 150,
    cancellable: false,
  }
}

/** Домен обслуживания без ядра: операции в памяти (режим-заглушка) */
export function createMockMaintenanceApi(
  options: MockMaintenanceOptions = {},
): MaintenanceApi {
  const daemonDown = options.daemonDown ?? (() => false)
  const updateAvailable =
    options.updateAvailable ??
    // Тестовый хук e2e: по умолчанию обновление скачано и проверено
    (() =>
      typeof window === 'undefined' || window.sbxMockUpdateAvailable !== false)
  const runOperation = options.runOperation ?? immediateMockOperation

  const logout = async (): Promise<Operation> => {
    options.onLogout?.()
    return runOperation(logoutSpec())
  }

  return {
    async submitLogout() {
      return logout()
    },

    async submitUpdate() {
      // Как в ядре: обновление без работающего демона невозможно
      if (daemonDown()) {
        throw new ApiError(503, {
          code: 'daemon.not_running',
          params: {},
          technical: 'mock: update requires a running daemon',
          details: [],
          hints: [],
          output: '',
        })
      }
      const operation = runOperation(updateSpec(updateAvailable()))
      if (operation.status === 'succeeded') options.onUpdate?.()
      return operation
    },

    async submitReset(body: ResetBody) {
      const operation = runOperation(resetSpec(body.preserveSecrets))
      if (operation.status === 'succeeded') options.onReset?.()
      return operation
    },
  }
}
