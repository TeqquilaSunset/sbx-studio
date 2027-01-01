// Логика шагов мастера: чтение живых фактов из ответа ядра, выбор текущего
// шага, условие перехода «Далее» и итог шага в перечне по результату
// (FR-ONB-01, FR-ONB-10, SC-23).

import type { OnboardingStepView, OnboardingView } from '@/shared/api/contracts'
import type { OnboardingStepId } from '@/shared/api/domains/onboarding'

export { toErrorBody } from '@/shared/api'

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

/** Живой факт шага «Хранилище»: сколько хранилищ подключено (FR-ONB-12) */
export interface StoreStepData {
  count: number
}

export interface ImageStepData {
  count: number
}

/** Образ, у которого есть и шаблон, и тар, — готов к запуску */
export interface ReadyImageLike {
  template: string | null
  tar: string | null
  templateKnown?: boolean
  tarKnown?: boolean
}

export function isReadyImage(image: ReadyImageLike): boolean {
  return (
    image.template !== null &&
    image.tar !== null &&
    image.templateKnown !== false &&
    image.tarKnown !== false
  )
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

export function readStoreData(value: unknown): StoreStepData {
  const data = asRecord(value)
  const count = data['count']
  return { count: typeof count === 'number' ? count : 0 }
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

/** Живое состояние условия шага: выполнено, не выполнено или неизвестно */
export type StepLiveState = 'fulfilled' | 'unfulfilled' | 'unknown'

/**
 * Условие шага по живому факту из ответа ядра — то же, что открывает «Далее».
 * Установка сделана, когда sbx на месте, а платформа гипервизора не выключена;
 * хранилище подключено, если в библиотеке есть хотя бы одно;
 * первый образ выполнен, если в библиотеке есть готовый образ (шаблон и тар);
 * `imageReady === null` — готовность ещё неизвестна.
 */
export function stepLiveState(
  step: OnboardingStepView,
  sbxFound: boolean,
  imageReady: boolean | null = null,
): StepLiveState {
  // Без факта состояние неизвестно; для установки факта и не нужно —
  // она решается наличием sbx
  const noData = step.data === null || step.data === undefined
  if (noData && step.id !== 'install') return 'unknown'
  switch (step.id) {
    case 'sbx':
      return readSbxData(step.data).found ? 'fulfilled' : 'unfulfilled'
    case 'install':
      return sbxFound && readVirtualizationData(step.data) !== false
        ? 'fulfilled'
        : 'unfulfilled'
    case 'login': {
      const auth = readAuthData(step.data)
      return auth === 'authenticated'
        ? 'fulfilled'
        : auth === 'unknown'
          ? 'unknown'
          : 'unfulfilled'
    }
    case 'ssh': {
      const { configured } = readSshData(step.data)
      return configured === null
        ? 'unknown'
        : configured
          ? 'fulfilled'
          : 'unfulfilled'
    }
    case 'policy': {
      const mode = readPolicyData(step.data)
      return mode === 'unknown'
        ? 'unknown'
        : mode === 'deny-all'
          ? 'fulfilled'
          : 'unfulfilled'
    }
    case 'telemetry': {
      const { disabled } = readTelemetryData(step.data)
      return disabled === null
        ? 'unknown'
        : disabled
          ? 'fulfilled'
          : 'unfulfilled'
    }
    case 'library':
      return readLibraryData(step.data).connected ? 'fulfilled' : 'unfulfilled'
    case 'store':
      return readStoreData(step.data).count > 0 ? 'fulfilled' : 'unfulfilled'
    case 'image':
      if (imageReady === null) return 'unknown'
      return imageReady ? 'fulfilled' : 'unfulfilled'
    case 'key': {
      const data = readKeyData(step.data)
      if (data.withKey > 0) return 'fulfilled'
      // Без клиента sbx состояние каждого ключа неизвестно
      return data.providers.some((provider) => provider.keyPresent !== null)
        ? 'unfulfilled'
        : 'unknown'
    }
    case 'profile':
      return readProfileData(step.data).profiles > 0
        ? 'fulfilled'
        : 'unfulfilled'
    default:
      return 'unknown'
  }
}

/** Необязательные шаги: пропуск — норма. Шаг «Хранилище» обязательный:
 *  без него сотрудник не видит каталог компании (FR-ONB-12). Первый образ —
 *  отложить, ключ модели — FR-ONB-09. */
const OPTIONAL_STEPS: ReadonlySet<string> = new Set([
  'ssh',
  'image',
  'key',
  'profile',
])

/** Шаг обязателен: без его условия окружение не работает */
export function isRequiredStep(stepId: string): boolean {
  return !OPTIONAL_STEPS.has(stepId)
}

/** Итог шага в перечне мастера: зелёный — выполнен, серый — пропущен,
 *  красный — обязательный шаг не выполнен, «впереди» — ещё не пройден,
 *  «текущий» — открыт */
export type StepOutcome = 'current' | 'done' | 'skipped' | 'failed' | 'pending'

/**
 * Итог шага по результату (FR-ONB-01): цвет решает живое состояние машины,
 * а не сохранённый статус — после перезагрузки «Вход в Docker» сам станет
 * красным, если авторизация слетела. Пройденным (`passed`) шаг считается,
 * когда пользователь его минул; у обязательного шага красный важнее серого.
 * Когда состояние неизвестно, остаётся сохранённый статус.
 * Открытый шаг («текущий») зеленеет сразу, как условие выполнено или действие
 * на нём завершено; пропущенный необязательный шаг серый и на месте (последний
 * шаг после пропуска остаётся открытым). Красным бывает пройденный шаг —
 * в том числе сделанный раньше и открытый снова, если условие к этому моменту
 * не выполнено; шаг, который ещё не проходили, открытым бывает только
 * нейтральным. Исключение — телеметрия: её факт отстаёт от статуса.
 */
export function stepOutcomeOf(
  step: OnboardingStepView,
  options: {
    current: boolean
    passed: boolean
    sbxFound: boolean
    /** Есть ли в библиотеке готовый образ (шаблон и тар); null — неизвестно */
    imageReady?: boolean | null
  },
): StepOutcome {
  const live = stepLiveState(step, options.sbxFound, options.imageReady ?? null)
  if (live === 'fulfilled') return 'done'
  if (options.current) {
    if (step.status === 'done') {
      // Сделанный раньше шаг, открытый снова: авторизация слетела — красный.
      // Телеметрия вступает после перезапуска демона — верим статусу
      if (live === 'unfulfilled' && step.id !== 'telemetry') {
        return isRequiredStep(step.id) ? 'failed' : 'skipped'
      }
      return 'done'
    }
    return step.status === 'skipped' && !isRequiredStep(step.id)
      ? 'skipped'
      : 'current'
  }
  if (!options.passed) return 'pending'
  if (live === 'unfulfilled') {
    return isRequiredStep(step.id) ? 'failed' : 'skipped'
  }
  // Состояние неизвестно — остаётся сохранённый статус
  return step.status === 'done' ? 'done' : 'skipped'
}

/** Шаг с готовым итогом для выбора первого открываемого шага */
export interface StepOutcomeItem {
  id: OnboardingStepId
  outcome: StepOutcome
}

/**
 * Первый шаг, который мастер должен открыть: с итогом «впереди» или «не
 * выполнен». Выполненные и пропущенные (необязательные) считаются пройденными;
 * если таких шагов нет — null (T-3.12.42).
 */
export function firstOpenStep(
  outcomes: readonly StepOutcomeItem[],
): OnboardingStepId | null {
  const open = outcomes.find(
    (item) => item.outcome === 'pending' || item.outcome === 'failed',
  )
  return open ? open.id : null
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
    case 'store':
      return readStoreData(step.data).count > 0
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
