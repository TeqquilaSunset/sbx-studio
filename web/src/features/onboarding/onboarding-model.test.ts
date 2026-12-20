// Логика мастера первого запуска: порядок шагов, nextStep, переходы,
// установка по ОС и заглушка домена.

import { describe, expect, it } from 'vitest'

import type { OnboardingView } from '@/shared/api/contracts'
import {
  createMockOnboardingApi,
  defaultMockOnboardingState,
  ONBOARDING_STEP_IDS,
} from '@/shared/api/domains/onboarding'
import {
  canAdvance,
  initialStepId,
  nextStepId,
  readKeyData,
  readProfileData,
  readSbxData,
  readSshData,
  readTelemetryData,
  stepStatusOf,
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
      'ssh',
      'policy',
      'telemetry',
      'library',
      'image',
      'key',
      'profile',
    ])
    expect(initialStepId(current)).toBe('login')
    expect(nextStepId(current, 'login')).toBe('ssh')
    expect(nextStepId(current, 'ssh')).toBe('policy')
    expect(nextStepId(current, 'image')).toBe('key')
    expect(nextStepId(current, 'key')).toBe('profile')
    expect(nextStepId(current, 'profile')).toBeNull()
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
    expect(
      stepStatusOf({
        id: 'profile',
        status: 'pending',
        data: { profiles: 1, images: 3 },
      }),
    ).toBe('done')
    expect(
      stepStatusOf({
        id: 'profile',
        status: 'pending',
        data: { profiles: 0, images: 3 },
      }),
    ).toBe('pending')
    expect(readSshData({ configured: true })).toEqual({ configured: true })
    expect(readSshData({ configured: false })).toEqual({ configured: false })
    expect(readSshData(null)).toEqual({ configured: null })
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
      ...ONBOARDING_STEP_IDS,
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
})
