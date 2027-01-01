// Домен «Мастер первого запуска» (FR-ONB-01..08, FR-ONB-10, SC-23): состояние
// шагов, живые факты из кеша «Доктора», стартовая библиотека и операции
// политики, телеметрии и SSH-доступа. HTTP-реализация работает через
// типизированный клиент openapi-fetch; заглушка — в памяти, состояние читает и
// пишет через переданные функции.

import type { Client } from 'openapi-fetch'

import { ApiError } from '../errors'
import type {
  LibraryRef,
  OnboardingState,
  OnboardingStepStatus,
  OnboardingStepView,
  OnboardingView,
  Operation,
} from '../contracts'
import type { paths } from '../schema'

/** Полный состав шагов мастера — объединение режимов (SC-23, FR-ONB-11,
 * FR-ONB-12); `store` стоит после `login`, по нему хранится состояние шагов */
export const ONBOARDING_STEP_IDS = [
  'sbx',
  'install',
  'login',
  'store',
  'ssh',
  'policy',
  'telemetry',
  'library',
  'image',
  'key',
  'profile',
] as const

export type OnboardingStepId = (typeof ONBOARDING_STEP_IDS)[number]

/** Шаги режима сотрудника (FR-ONB-12): короткий путь до рабочей песочницы */
export const EMPLOYEE_ONBOARDING_STEP_IDS: readonly OnboardingStepId[] = [
  'sbx',
  'install',
  'login',
  'store',
  'key',
]

/** Шаги полного режима: прежние десять, без шага `store` */
export const FULL_ONBOARDING_STEP_IDS: readonly OnboardingStepId[] =
  ONBOARDING_STEP_IDS.filter((id) => id !== 'store')

/** Состав шагов мастера по режиму интерфейса (FR-ONB-12) */
export function onboardingStepIdsForMode(
  simpleInterface: boolean,
): readonly OnboardingStepId[] {
  return simpleInterface
    ? EMPLOYEE_ONBOARDING_STEP_IDS
    : FULL_ONBOARDING_STEP_IDS
}

/** Поверхность домена: её реализуют HTTP-клиент и режим-заглушка */
export interface OnboardingApi {
  /** Состояние мастера, первый незавершённый шаг и живые факты шагов */
  getOnboarding(): Promise<OnboardingView>
  /** Сохранить статус шага; неизвестный шаг — 404 onboarding.step_unknown */
  setOnboardingStep(
    stepId: string,
    status: OnboardingStepStatus,
  ): Promise<OnboardingView>
  /** Завершить мастер; `skipped` помечает оставшиеся шаги пропущенными */
  finishOnboarding(skipped: boolean): Promise<OnboardingView>
  /** Создать стартовую библиотеку в пустой папке и подключить её текущей */
  createOnboardingLibrary(path: string): Promise<LibraryRef>
  /** Операция `policy.apply`: запретить всё, что не разрешено явно */
  applyOnboardingPolicy(): Promise<Operation>
  /** Операция `system.ssh_setup`: `sbx setup ssh` и проверка «Доктора» */
  setupOnboardingSsh(): Promise<Operation>
  /** Операция `system.ssh_remove`: `sbx setup ssh remove` и проверка «Доктора» */
  removeOnboardingSsh(): Promise<Operation>
}

export interface OnboardingHttpDeps {
  client: Client<paths>
  unwrap: <T>(
    call: () => Promise<{
      data?: unknown
      error?: unknown
      response: Response
    }>,
  ) => Promise<T>
}

const REQUEST_INIT = { credentials: 'same-origin' } as const

/** HTTP-реализация домена поверх типизированного клиента ядра */
export function createHttpOnboardingApi({
  client,
  unwrap,
}: OnboardingHttpDeps): OnboardingApi {
  return {
    getOnboarding() {
      return unwrap<OnboardingView>(() =>
        client.GET('/api/v1/onboarding', REQUEST_INIT),
      )
    },

    setOnboardingStep(stepId, status) {
      return unwrap<OnboardingView>(() =>
        client.POST('/api/v1/onboarding/steps/{step_id}', {
          ...REQUEST_INIT,
          params: { path: { step_id: stepId } },
          body: { status },
        }),
      )
    },

    finishOnboarding(skipped) {
      return unwrap<OnboardingView>(() =>
        client.POST('/api/v1/onboarding/finish', {
          ...REQUEST_INIT,
          body: { skipped },
        }),
      )
    },

    createOnboardingLibrary(path) {
      return unwrap<LibraryRef>(() =>
        client.POST('/api/v1/onboarding/library', {
          ...REQUEST_INIT,
          body: { path },
        }),
      )
    },

    applyOnboardingPolicy() {
      return unwrap<Operation>(() =>
        client.POST('/api/v1/onboarding/policy', REQUEST_INIT),
      )
    },

    setupOnboardingSsh() {
      return unwrap<Operation>(() =>
        client.POST('/api/v1/onboarding/ssh', REQUEST_INIT),
      )
    },

    removeOnboardingSsh() {
      return unwrap<Operation>(() =>
        client.POST('/api/v1/onboarding/ssh/remove', REQUEST_INIT),
      )
    },
  }
}

// ---------------------------------------------------------------------------
// Режим-заглушка (VITE_API_MODE=mock): состояние шагов в памяти
// ---------------------------------------------------------------------------

export interface MockOnboardingDeps {
  /** Текущее состояние из настроек заглушки */
  getState(): OnboardingState
  /** Сохранить состояние (как settings.onboarding) */
  setState(state: OnboardingState): void
  /** Живые факты шага: sbx, virtualization, auth, store, ssh, policy,
   *  telemetry, library, image, key, profile */
  getStepData(stepId: OnboardingStepId): unknown
  /** Включён ли режим сотрудника: состав шагов и nextStep — как у ядра */
  isSimpleMode?: () => boolean
  /** Создать и запомнить операцию заглушки */
  createOperation(
    type:
      | 'policy.apply'
      | 'settings.apply'
      | 'system.ssh_setup'
      | 'system.ssh_remove',
    key?: string,
  ): Operation
  /** Создать стартовую библиотеку в папке и сделать текущей */
  createLibrary(path: string): Promise<LibraryRef>
}

function emptySteps(): NonNullable<OnboardingState['steps']> {
  const steps: NonNullable<OnboardingState['steps']> = {}
  for (const id of ONBOARDING_STEP_IDS) {
    steps[id] = { status: 'pending', at: null }
  }
  return steps
}

/** Состояние по умолчанию для заглушки: мастер уже завершён */
export function defaultMockOnboardingState(): OnboardingState {
  return {
    started: true,
    completed: true,
    completedAt: '2026-12-14T16:00:00.000Z',
    steps: emptySteps(),
  }
}

function normalizeState(
  state: OnboardingState,
): OnboardingState & { steps: NonNullable<OnboardingState['steps']> } {
  const steps = emptySteps()
  for (const id of ONBOARDING_STEP_IDS) {
    const step = state.steps?.[id]
    steps[id] = {
      status: step?.status ?? 'pending',
      at: step?.at ?? null,
    }
  }
  return {
    started: state.started ?? false,
    completed: state.completed ?? false,
    completedAt: state.completedAt ?? null,
    steps,
  }
}

function buildView(
  state: OnboardingState,
  deps: MockOnboardingDeps,
): OnboardingView {
  const normalized = normalizeState(state)
  const stepIds = onboardingStepIdsForMode(deps.isSimpleMode?.() === true)
  const steps: OnboardingStepView[] = stepIds.map((id) => ({
    id,
    status: normalized.steps?.[id]?.status ?? 'pending',
    data: deps.getStepData(id) as OnboardingStepView['data'],
  }))
  let nextStep: string | null = null
  if (!normalized.completed) {
    nextStep =
      stepIds.find((id) => normalized.steps?.[id]?.status === 'pending') ?? null
  }
  return { state: normalized, nextStep, steps }
}

const nowIso = () => new Date().toISOString()

/** Заглушка домена: состояние шагов, библиотека и операции в памяти */
export function createMockOnboardingApi(
  deps: MockOnboardingDeps,
): OnboardingApi {
  return {
    async getOnboarding() {
      return buildView(deps.getState(), deps)
    },

    async setOnboardingStep(stepId, status) {
      if (!(ONBOARDING_STEP_IDS as readonly string[]).includes(stepId)) {
        throw new ApiError(404, {
          code: 'onboarding.step_unknown',
          params: { step: stepId },
          technical: `mock: unknown onboarding step ${stepId}`,
          details: [],
          hints: [],
          output: '',
        })
      }
      const state = normalizeState(deps.getState())
      state.started = true
      const id = stepId as OnboardingStepId
      state.steps[id] = {
        status,
        at: status === 'pending' ? null : nowIso(),
      }
      deps.setState(state)
      return buildView(state, deps)
    },

    async finishOnboarding(skipped) {
      const state = normalizeState(deps.getState())
      const moment = nowIso()
      state.started = true
      state.completed = true
      state.completedAt = moment
      if (skipped) {
        for (const id of ONBOARDING_STEP_IDS) {
          if (state.steps[id]?.status === 'pending') {
            state.steps[id] = { status: 'skipped', at: moment }
          }
        }
      }
      deps.setState(state)
      return buildView(state, deps)
    },

    createOnboardingLibrary(path) {
      return deps.createLibrary(path)
    },

    async applyOnboardingPolicy() {
      return deps.createOperation('policy.apply')
    },

    async setupOnboardingSsh() {
      return deps.createOperation('system.ssh_setup')
    },

    async removeOnboardingSsh() {
      return deps.createOperation('system.ssh_remove')
    },
  }
}
