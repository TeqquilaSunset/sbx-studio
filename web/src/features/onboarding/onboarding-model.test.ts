// Логика мастера первого запуска: порядок шагов, nextStep, переходы,
// установка по ОС и заглушка домена.

import { describe, expect, it } from 'vitest'

import type { OnboardingStepView, OnboardingView } from '@/shared/api/contracts'
import {
  createMockOnboardingApi,
  defaultMockOnboardingState,
  EMPLOYEE_ONBOARDING_STEP_IDS,
  FULL_ONBOARDING_STEP_IDS,
  ONBOARDING_STEP_IDS,
} from '@/shared/api/domains/onboarding'
import {
  canAdvance,
  firstOpenStep,
  initialStepId,
  isReadyImage,
  isRequiredStep,
  nextStepId,
  readKeyData,
  readProfileData,
  readSbxData,
  readSshData,
  readStoreData,
  readTelemetryData,
  stepOutcomeOf,
} from './model'
import {
  detectOs,
  installCommands,
  updateCommand,
  WINDOWS_HYPERVISOR_COMMAND,
} from './install'

function steps(): NonNullable<OnboardingView['state']['steps']> {
  return Object.fromEntries(
    ONBOARDING_STEP_IDS.map((id) => [id, { status: 'pending', at: null }]),
  )
}

function view(overrides: Partial<OnboardingView> = {}): OnboardingView {
  const state = {
    ...defaultMockOnboardingState(),
    ...overrides.state,
  }
  return {
    state,
    nextStep:
      overrides.nextStep === undefined
        ? (ONBOARDING_STEP_IDS.find(
            (id) => state.steps?.[id]?.status === 'pending',
          ) ?? null)
        : overrides.nextStep,
    steps: ONBOARDING_STEP_IDS.map((id) => ({
      id,
      status: state.steps?.[id]?.status ?? 'pending',
      data: null,
    })),
    ...overrides,
  }
}

describe('порядок шагов и nextStep', () => {
  it('шаги идут в порядке SC-23 и мастер открывается на nextStep', () => {
    const current = view({
      state: {
        ...defaultMockOnboardingState(),
        started: true,
        completed: false,
        steps: {
          ...steps(),
          sbx: { status: 'done', at: '2026-12-15T10:00:00.000Z' },
          install: { status: 'skipped', at: '2026-12-15T10:01:00.000Z' },
        },
      },
      nextStep: 'login',
    })
    expect(current.steps.map((step) => step.id)).toEqual([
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
    ])
    expect(initialStepId(current)).toBe('login')
    expect(nextStepId(current, 'login')).toBe('store')
    expect(nextStepId(current, 'store')).toBe('ssh')
    expect(nextStepId(current, 'ssh')).toBe('policy')
    expect(nextStepId(current, 'image')).toBe('key')
    expect(nextStepId(current, 'key')).toBe('profile')
    expect(nextStepId(current, 'profile')).toBeNull()
    // Состав полного режима — прежние десять шагов без хранилища
    expect(FULL_ONBOARDING_STEP_IDS).toEqual([
      'sbx',
      'install',
      'login',
      'ssh',
      'policy',
      'telemetry',
      'library',
      'image',
      'key',
      'profile',
    ])
    expect(EMPLOYEE_ONBOARDING_STEP_IDS).toEqual([
      'sbx',
      'install',
      'login',
      'store',
      'key',
    ])
  })

  it('завершённый мастер без nextStep открывается на первом шаге', () => {
    const done = view({ nextStep: null })
    expect(initialStepId(done)).toBe('sbx')
  })

  it('«Далее» доступна по статусу или по выполненному условию шага', () => {
    expect(canAdvance(undefined)).toBe(false)
    expect(
      canAdvance({
        id: 'sbx',
        status: 'pending',
        data: readSbxData(null),
      }),
    ).toBe(false)
    expect(
      canAdvance({
        id: 'sbx',
        status: 'pending',
        data: { found: true, path: 'sbx', clientVersion: 'v0.56.0' },
      }),
    ).toBe(true)
    expect(
      canAdvance({ id: 'login', status: 'pending', data: 'authenticated' }),
    ).toBe(true)
    expect(
      canAdvance({ id: 'ssh', status: 'pending', data: { configured: false } }),
    ).toBe(true)
    expect(canAdvance({ id: 'ssh', status: 'pending', data: null })).toBe(true)
    expect(
      canAdvance({
        id: 'policy',
        status: 'pending',
        data: 'balanced',
      }),
    ).toBe(false)
    expect(
      canAdvance({
        id: 'telemetry',
        status: 'pending',
        data: { disabled: true },
      }),
    ).toBe(true)
    expect(
      canAdvance({
        id: 'library',
        status: 'pending',
        data: { connected: true },
      }),
    ).toBe(true)
    expect(
      canAdvance({ id: 'store', status: 'pending', data: { count: 0 } }),
    ).toBe(false)
    expect(
      canAdvance({ id: 'store', status: 'pending', data: { count: 1 } }),
    ).toBe(true)
    expect(canAdvance({ id: 'store', status: 'done', data: null })).toBe(true)
    expect(readStoreData(null)).toEqual({ count: 0 })
    expect(readStoreData({ count: 2 })).toEqual({ count: 2 })
    expect(
      canAdvance({ id: 'image', status: 'pending', data: { count: 0 } }),
    ).toBe(false)
    expect(canAdvance({ id: 'image', status: 'skipped', data: null })).toBe(
      true,
    )
    // Шаг «Ключ модели» необязательный: «Далее» доступна всегда
    expect(canAdvance({ id: 'key', status: 'pending', data: null })).toBe(true)
    expect(
      canAdvance({
        id: 'key',
        status: 'pending',
        data: { providers: [], total: 0, withKey: 0 },
      }),
    ).toBe(true)
    expect(readKeyData(null)).toEqual({ providers: [], total: 0, withKey: 0 })
    expect(
      readKeyData({
        providers: [
          { name: 'corp', title: 'Corp', keyPresent: true },
          { name: 'local', title: 'Local', keyPresent: false },
          { name: 'cloud', title: 'Cloud', keyPresent: null },
          { name: 'broken' },
        ],
        total: 4,
        withKey: 1,
      }),
    ).toEqual({
      providers: [
        { name: 'corp', title: 'Corp', keyPresent: true },
        { name: 'local', title: 'Local', keyPresent: false },
        { name: 'cloud', title: 'Cloud', keyPresent: null },
        { name: 'broken', title: 'broken', keyPresent: null },
      ],
      total: 4,
      withKey: 1,
    })
    expect(
      canAdvance({
        id: 'profile',
        status: 'pending',
        data: { profiles: 0, images: 3 },
      }),
    ).toBe(false)
    expect(
      canAdvance({
        id: 'profile',
        status: 'pending',
        data: { profiles: 1, images: 3 },
      }),
    ).toBe(true)
    expect(canAdvance({ id: 'profile', status: 'skipped', data: null })).toBe(
      true,
    )
    expect(readTelemetryData({ disabled: false })).toEqual({ disabled: false })
    expect(readProfileData({ profiles: 2, images: 3 })).toEqual({
      profiles: 2,
      images: 3,
    })
    expect(readProfileData(null)).toEqual({ profiles: 0, images: 0 })
    expect(readSshData({ configured: true })).toEqual({ configured: true })
    expect(readSshData({ configured: false })).toEqual({ configured: false })
    expect(readSshData(null)).toEqual({ configured: null })
  })
})

describe('итог шага в перечне — по результату (FR-ONB-01)', () => {
  const step = (
    id: string,
    status: OnboardingStepView['status'],
    data: unknown,
  ): OnboardingStepView => ({ id, status, data })
  const outcome = (view: OnboardingStepView, passed = true, sbxFound = true) =>
    stepOutcomeOf(view, { current: false, passed, sbxFound })

  it('открытый шаг: условие выполнено — сразу зелёный, иначе «текущий»', () => {
    const current = (view: OnboardingStepView) =>
      stepOutcomeOf(view, { current: true, passed: false, sbxFound: true })
    expect(current(step('login', 'pending', 'not_authenticated'))).toBe(
      'current',
    )
    // Условие выполнено — зелёный, не дожидаясь перехода
    expect(current(step('login', 'pending', 'authenticated'))).toBe('done')
    // Действие на шаге выполнено, факт ещё не прочитан — по статусу
    expect(current(step('login', 'done', 'unknown'))).toBe('done')
    // Факт отстаёт (телеметрия вступает после перезапуска демона) — по статусу
    expect(current(step('telemetry', 'done', { disabled: false }))).toBe('done')
    // Сделанный раньше шаг, открытый снова, судится по факту: авторизация
    // слетела — красный; необязательный шаг — серый
    expect(current(step('login', 'done', 'not_authenticated'))).toBe('failed')
    expect(current(step('ssh', 'done', { configured: false }))).toBe('skipped')
    // Шаг, который только пропустили, открытым остаётся нейтральным
    expect(current(step('policy', 'skipped', 'allow-all'))).toBe('current')
    // Последний шаг после пропуска остаётся открытым — серый и на месте
    expect(
      current(step('profile', 'skipped', { profiles: 0, images: 3 })),
    ).toBe('skipped')
  })

  it('зелёный: условие выполнено по живому факту — даже если шаг пропущен', () => {
    expect(outcome(step('sbx', 'skipped', { found: true }))).toBe('done')
    expect(outcome(step('login', 'skipped', 'authenticated'))).toBe('done')
    expect(outcome(step('store', 'pending', { count: 1 }))).toBe('done')
    expect(outcome(step('policy', 'pending', 'deny-all'))).toBe('done')
    expect(outcome(step('telemetry', 'done', { disabled: true }))).toBe('done')
    expect(
      outcome(
        step('library', 'pending', { connected: true, id: 'a', name: 'A' }),
      ),
    ).toBe('done')
    expect(
      outcome(step('profile', 'skipped', { profiles: 1, images: 3 })),
    ).toBe('done')
    expect(
      outcome(
        step('key', 'pending', {
          providers: [{ name: 'a', title: 'A', keyPresent: true }],
          total: 1,
          withKey: 1,
        }),
      ),
    ).toBe('done')
  })

  it('красный: обязательный шаг пройден, а условие не выполнено — красный важнее серого', () => {
    // «Вход в Docker»: отмечен выполненным раньше, а авторизация слетела
    expect(outcome(step('login', 'done', 'not_authenticated'))).toBe('failed')
    expect(outcome(step('login', 'skipped', 'not_authenticated'))).toBe(
      'failed',
    )
    expect(outcome(step('policy', 'skipped', 'allow-all'))).toBe('failed')
    expect(outcome(step('telemetry', 'skipped', { disabled: false }))).toBe(
      'failed',
    )
    expect(
      outcome(
        step('library', 'skipped', { connected: false, id: null, name: null }),
      ),
    ).toBe('failed')
    expect(outcome(step('store', 'skipped', { count: 0 }))).toBe('failed')
    expect(outcome(step('sbx', 'skipped', { found: false }), true, false)).toBe(
      'failed',
    )
    // Установка: платформа гипервизора выключена или sbx нет
    expect(outcome(step('install', 'done', false))).toBe('failed')
    expect(outcome(step('install', 'done', true), true, false)).toBe('failed')
    // Гипервизор доступен или состояние неизвестно — установка в порядке
    expect(outcome(step('install', 'done', true))).toBe('done')
    expect(outcome(step('install', 'done', null))).toBe('done')
  })

  it('серый: необязательный шаг пропущен или отложен', () => {
    expect(outcome(step('ssh', 'skipped', { configured: false }))).toBe(
      'skipped',
    )
    expect(outcome(step('image', 'skipped', { count: 3 }))).toBe('skipped')
    expect(
      outcome(
        step('key', 'skipped', {
          providers: [{ name: 'a', title: 'A', keyPresent: false }],
          total: 1,
          withKey: 0,
        }),
      ),
    ).toBe('skipped')
    expect(
      outcome(step('profile', 'skipped', { profiles: 0, images: 3 })),
    ).toBe('skipped')
  })

  it('состояние неизвестно — по сохранённому статусу; первый образ знает только статус', () => {
    expect(outcome(step('login', 'done', 'unknown'))).toBe('done')
    expect(outcome(step('telemetry', 'skipped', { disabled: null }))).toBe(
      'skipped',
    )
    expect(outcome(step('telemetry', 'pending', { disabled: null }))).toBe(
      'skipped',
    )
    expect(outcome(step('image', 'done', { count: 3 }))).toBe('done')
    // Минули кликом по перечню, не откладывая
    expect(outcome(step('image', 'pending', { count: 0 }))).toBe('skipped')
    // Хранилище без данных — состояние неизвестно, остаётся сохранённый статус
    expect(outcome(step('store', 'done', null))).toBe('done')
  })

  it('первый образ выполнен, когда в библиотеке есть готовый образ (шаблон и тар)', () => {
    expect(isReadyImage({ template: 't', tar: 'a.tar' })).toBe(true)
    expect(isReadyImage({ template: 't', tar: null })).toBe(false)
    expect(isReadyImage({ template: null, tar: 'a.tar' })).toBe(false)
    expect(isReadyImage({ template: 't', tar: 'a.tar', tarKnown: false })).toBe(
      false,
    )
    const step = (status: OnboardingStepView['status']) => ({
      id: 'image',
      status,
      data: { count: 5 },
    })
    const outcome = (
      imageReady: boolean | null,
      status: OnboardingStepView['status'] = 'pending',
      current = false,
    ) =>
      stepOutcomeOf(step(status), {
        current,
        passed: true,
        sbxFound: true,
        imageReady,
      })
    expect(outcome(true)).toBe('done')
    expect(outcome(true, 'pending', true)).toBe('done')
    expect(outcome(false)).toBe('skipped')
    expect(outcome(null, 'pending', true)).toBe('current')
    expect(outcome(null, 'done')).toBe('done')
  })

  it('непройденный шаг с невыполненным условием — «впереди»', () => {
    expect(outcome(step('login', 'pending', 'not_authenticated'), false)).toBe(
      'pending',
    )
    expect(outcome(step('key', 'pending', null), false)).toBe('pending')
    // Выполненное условие видно и впереди
    expect(
      outcome(step('profile', 'pending', { profiles: 1, images: 3 }), false),
    ).toBe('done')
  })

  it('обязательные шаги — все, кроме SSH-доступа, первого образа, ключа и первого профиля', () => {
    expect(ONBOARDING_STEP_IDS.filter((id) => !isRequiredStep(id))).toEqual([
      'ssh',
      'image',
      'key',
      'profile',
    ])
    // Хранилище обязательно (FR-ONB-12), ключ модели — нет (FR-ONB-09)
    expect(isRequiredStep('store')).toBe(true)
    expect(isRequiredStep('key')).toBe(false)
  })
})

describe('первый открываемый шаг (T-3.12.42)', () => {
  it('возвращает первый шаг с итогом «впереди» или «не выполнен»', () => {
    expect(
      firstOpenStep([
        { id: 'sbx', outcome: 'done' },
        { id: 'install', outcome: 'skipped' },
        { id: 'login', outcome: 'failed' },
        { id: 'policy', outcome: 'pending' },
      ]),
    ).toBe('login')
    expect(
      firstOpenStep([
        { id: 'sbx', outcome: 'done' },
        { id: 'ssh', outcome: 'skipped' },
        { id: 'image', outcome: 'pending' },
      ]),
    ).toBe('image')
  })

  it('выполненные и пропущенные шаги считаются пройденными; когда открывать нечего — null', () => {
    expect(
      firstOpenStep([
        { id: 'sbx', outcome: 'done' },
        { id: 'install', outcome: 'done' },
        { id: 'ssh', outcome: 'skipped' },
        { id: 'profile', outcome: 'skipped' },
      ]),
    ).toBeNull()
    expect(firstOpenStep([])).toBeNull()
  })
})

describe('инструкция установки по ОС', () => {
  it('определяет ОС по строке браузера и даёт команды', () => {
    expect(detectOs('Mozilla/5.0 (Windows NT 10.0; Win64; x64)')).toBe(
      'windows',
    )
    expect(detectOs('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)')).toBe(
      'macos',
    )
    expect(detectOs('Mozilla/5.0 (X11; Linux x86_64)')).toBe('linux')
    expect(installCommands('windows')).toContain('winget install -h Docker.sbx')
    expect(installCommands('macos')).toContain('brew install docker/tap/sbx')
    expect(installCommands('linux').join(' ')).toContain('get.docker.com')
    expect(updateCommand('windows')).toContain('winget upgrade')
    expect(WINDOWS_HYPERVISOR_COMMAND).toContain('HypervisorPlatform')
  })
})

describe('заглушка домена онбординга', () => {
  it('сохраняет статусы, пропускает и завершает мастер', async () => {
    let state = defaultMockOnboardingState()
    state = { ...state, completed: false, completedAt: null, steps: steps() }
    const api = createMockOnboardingApi({
      getState: () => state,
      setState: (next) => {
        state = next
      },
      getStepData: () => null,
      createOperation: () => {
        throw new Error('operation is not expected')
      },
      createLibrary: async () => {
        throw new Error('library is not expected')
      },
    })

    const initial = await api.getOnboarding()
    expect(initial.nextStep).toBe('sbx')
    expect(initial.steps.map((step) => step.id)).toEqual([
      ...FULL_ONBOARDING_STEP_IDS,
    ])

    const skipped = await api.setOnboardingStep('sbx', 'skipped')
    expect(skipped.state.started).toBe(true)
    expect(skipped.steps[0]?.status).toBe('skipped')
    expect(skipped.nextStep).toBe('install')

    const finished = await api.finishOnboarding(true)
    expect(finished.state.completed).toBe(true)
    expect(finished.nextStep).toBeNull()
    expect(
      finished.steps
        .filter((step) => step.id !== 'sbx')
        .every((step) => step.status === 'skipped'),
    ).toBe(true)

    await expect(
      api.setOnboardingStep('unknown', 'done'),
    ).rejects.toMatchObject({
      status: 404,
      body: { code: 'onboarding.step_unknown' },
    })
  })

  it('режим сотрудника: пять шагов, шаг store отмечается общим маршрутом', async () => {
    let state = defaultMockOnboardingState()
    state = { ...state, completed: false, completedAt: null, steps: steps() }
    const api = createMockOnboardingApi({
      getState: () => state,
      setState: (next) => {
        state = next
      },
      isSimpleMode: () => true,
      getStepData: (id) => (id === 'store' ? { count: 0 } : null),
      createOperation: () => {
        throw new Error('operation is not expected')
      },
      createLibrary: async () => {
        throw new Error('library is not expected')
      },
    })

    const initial = await api.getOnboarding()
    expect(initial.steps.map((step) => step.id)).toEqual([
      ...EMPLOYEE_ONBOARDING_STEP_IDS,
    ])
    expect(initial.steps.find((step) => step.id === 'store')?.data).toEqual({
      count: 0,
    })
    expect(initial.nextStep).toBe('sbx')

    const marked = await api.setOnboardingStep('store', 'done')
    expect(marked.state.steps?.store?.status).toBe('done')
    // Статусы хранятся общим словарём: полный режим их тоже видит
    expect(marked.state.steps?.ssh?.status).toBe('pending')
  })
})
