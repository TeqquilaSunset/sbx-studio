// Логика шагов мастера: чтение живых фактов из ответа ядра, выбор текущего
// шага и условие перехода «Далее» (FR-ONB-01, FR-ONB-10, SC-23).

import type {
  OnboardingStepStatus,
  OnboardingStepView,
  OnboardingView,
} from '@/shared/api/contracts'
import type { OnboardingStepId } from '@/shared/api/domains/onboarding'

export interface SbxStepData {
  found: boolean
  path: string | null
  clientVersion: string | null
  verified: boolean
  verifiedRange: string | null
}

export interface SshStepData {
  configured: boolean | null
}

export interface TelemetryStepData {
  disabled: boolean | null
}

export interface LibraryStepData {
  connected: boolean
  id: string | null
  name: string | null
}

export interface ImageStepData {
  count: number
}

/** Провайдер шага «Ключ модели»: задан ли ключ (null — неизвестно без sbx) */
export interface KeyStepProvider {
  name: string
  title: string
  keyPresent: boolean | null
}

export interface KeyStepData {
  providers: KeyStepProvider[]
  total: number
  withKey: number
}

export interface ProfileStepData {
  profiles: number
  images: number
}

const asRecord = (value: unknown): Record<string, unknown> =>
  value !== null && typeof value === 'object'
    ? (value as Record<string, unknown>)
    : {}

const asString = (value: unknown): string | null =>
  typeof value === 'string' ? value : null

export function readSbxData(value: unknown): SbxStepData {
  const data = asRecord(value)
  return {
    found: data['found'] === true,
    path: asString(data['path']),
    clientVersion: asString(data['clientVersion']),
    verified: data['verified'] === true,
    verifiedRange: asString(data['verifiedRange']),
  }
}

export function readVirtualizationData(value: unknown): boolean | null {
  if (value === true) return true
  if (value === false) return false
  return null
}

export function readAuthData(value: unknown): string {
  return typeof value === 'string' ? value : 'unknown'
}

export function readPolicyData(value: unknown): string {
  return typeof value === 'string' ? value : 'unknown'
}

export function readSshData(value: unknown): SshStepData {
  const data = asRecord(value)
  const configured = data['configured']
  return {
    configured:
      configured === true ? true : configured === false ? false : null,
  }
}

export function readTelemetryData(value: unknown): TelemetryStepData {
  const data = asRecord(value)
  const disabled = data['disabled']
  return {
    disabled: disabled === true ? true : disabled === false ? false : null,
  }
}

export function readLibraryData(value: unknown): LibraryStepData {
  const data = asRecord(value)
  return {
    connected: data['connected'] === true,
    id: asString(data['id']),
    name: asString(data['name']),
  }
}

export function readImageData(value: unknown): ImageStepData {
  const data = asRecord(value)
  const count = data['count']
  return { count: typeof count === 'number' ? count : 0 }
}

export function readKeyData(value: unknown): KeyStepData {
  const data = asRecord(value)
  const providers: KeyStepProvider[] = []
  if (Array.isArray(data['providers'])) {
    for (const item of data['providers']) {
      if (item === null || typeof item !== 'object') continue
      const record = item as Record<string, unknown>
      const name = asString(record['name'])
      if (name === null) continue
      const keyPresent = record['keyPresent']
      providers.push({
        name,
        title: asString(record['title']) ?? name,
        keyPresent:
          keyPresent === true ? true : keyPresent === false ? false : null,
      })
    }
  }
  const total = data['total']
  const withKey = data['withKey']
  return {
    providers,
    total: typeof total === 'number' ? total : providers.length,
    withKey: typeof withKey === 'number' ? withKey : 0,
  }
}

export function readProfileData(value: unknown): ProfileStepData {
  const data = asRecord(value)
  const profiles = data['profiles']
  const images = data['images']
  return {
    profiles: typeof profiles === 'number' ? profiles : 0,
    images: typeof images === 'number' ? images : 0,
  }
}

/**
 * Статус шага для показа: шаг первого профиля считается выполненным, когда
 * в библиотеке уже есть профиль запуска (живой факт), даже если в состоянии
 * мастера он ещё не отмечен.
 */
export function stepStatusOf(step: OnboardingStepView): OnboardingStepStatus {
  if (step.id === 'profile' && readProfileData(step.data).profiles > 0) {
    return 'done'
  }
  return step.status
}

/** Шаг, на котором открывается мастер: nextStep, иначе первый pending/первый */
export function initialStepId(view: OnboardingView): OnboardingStepId {
  const ids = view.steps.map((step) => step.id)
  if (view.nextStep && ids.includes(view.nextStep)) {
    return view.nextStep as OnboardingStepId
  }
  const pending = view.steps.find((step) => step.status === 'pending')
  if (pending) return pending.id as OnboardingStepId
  return (ids[0] ?? 'sbx') as OnboardingStepId
}

/** Следующий шаг по порядку после текущего */
export function nextStepId(
  view: OnboardingView,
  currentId: OnboardingStepId,
): OnboardingStepId | null {
  const index = view.steps.findIndex((step) => step.id === currentId)
  if (index < 0) return null
  const next = view.steps[index + 1]
  return next ? (next.id as OnboardingStepId) : null
}

/** Доступна ли кнопка «Далее» для шага */
export function canAdvance(step: OnboardingStepView | undefined): boolean {
  if (!step) return false
  if (step.status === 'done' || step.status === 'skipped') return true
  switch (step.id) {
    case 'sbx':
      return readSbxData(step.data).found
    case 'install':
      return true
    case 'login':
      return readAuthData(step.data) === 'authenticated'
    case 'ssh':
      // Шаг необязательный: перейти дальше можно всегда
      return true
    case 'policy':
      return readPolicyData(step.data) === 'deny-all'
    case 'telemetry':
      return readTelemetryData(step.data).disabled === true
    case 'library':
      return readLibraryData(step.data).connected
    case 'image':
      return false
    case 'key':
      // Шаг необязательный (FR-ONB-09): перейти дальше можно всегда
      return true
    case 'profile':
      return readProfileData(step.data).profiles > 0
    default:
      return false
  }
}
