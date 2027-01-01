// Модель профиля компании (SC-35, FR-REG-14, T-3.14.16): подписи изменений
// предпросмотра, значения «сейчас → станет» и разбор итога операции
// `company.apply` (шаги profile/sbx/app/certificates/providers/applied).

import type { TFunction } from 'i18next'

import type {
  CompanyChange,
  ErrorBody,
  Operation,
  OperationStep,
} from '@/shared/api/contracts'
import { formatNumber } from '@/shared/lib/format'

/** Подпись параметра профиля по стабильному идентификатору изменения */
export function changeLabel(id: string, t: TFunction<'company'>): string {
  switch (id) {
    case 'sbx.proxy':
      return t('changes.sbx.proxy')
    case 'sbx.noProxy':
      return t('changes.sbx.noProxy')
    case 'sbx.telemetry':
      return t('changes.sbx.telemetry')
    case 'sbx.policyMode':
      return t('changes.sbx.policyMode')
    case 'app.proxyBypass':
      return t('changes.app.proxyBypass')
    case 'app.defaultResources':
      return t('changes.app.defaultResources')
    case 'certificates':
      return t('changes.certificates')
    case 'providers':
      return t('changes.providers')
    default:
      return id
  }
}

/** Человеческая метка режима глобальной политики (значения ядра → словарь) */
export function policyModeLabel(
  value: unknown,
  t: TFunction<'company'>,
): string {
  if (value === 'deny-all') return t('policyMode.denyAll')
  if (value === 'balanced') return t('policyMode.balanced')
  if (value === 'allow-all') return t('policyMode.allowAll')
  if (value === 'not_initialized') return t('policyMode.notInitialized')
  return t('policyMode.unknown')
}

function stringValue(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function stringList(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  return value.filter((item): item is string => typeof item === 'string')
}

function resourcesValue(
  value: unknown,
): { cpus: number | null; memory: string | null } | null {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return null
  }
  const record = value as Record<string, unknown>
  const cpus = typeof record.cpus === 'number' ? record.cpus : null
  const memory = stringValue(record.memory)
  if (cpus === null && memory === '') return null
  return { cpus, memory: memory === '' ? null : memory }
}

/** Значение параметра профиля для показа в строке «Сейчас → Станет» */
export function formatChangeValue(
  id: string,
  value: unknown,
  t: TFunction<'company'>,
  lang: string,
): string {
  switch (id) {
    case 'sbx.proxy': {
      const proxy = stringValue(value)
      return proxy === '' ? t('value.notSet') : proxy
    }
    case 'sbx.noProxy':
    case 'app.proxyBypass':
    case 'certificates':
    case 'providers': {
      const list = stringList(value)
      return list.length === 0 ? t('value.none') : list.join(', ')
    }
    case 'sbx.telemetry': {
      if (typeof value === 'boolean') {
        return value ? t('value.telemetryOn') : t('value.telemetryOff')
      }
      return t('value.unknown')
    }
    case 'sbx.policyMode':
      return policyModeLabel(value, t)
    case 'app.defaultResources': {
      const resources = resourcesValue(value)
      if (resources === null) return t('value.resourcesNone')
      const parts: string[] = []
      if (resources.cpus !== null) {
        parts.push(
          t('value.cpus', {
            cpus: formatNumber(resources.cpus, { lang }),
          }),
        )
      }
      if (resources.memory !== null) {
        parts.push(t('value.memory', { memory: resources.memory }))
      }
      return parts.length === 0 ? t('value.resourcesNone') : parts.join(' · ')
    }
    default: {
      if (value === null || value === undefined) return t('value.unknown')
      if (
        typeof value === 'string' ||
        typeof value === 'number' ||
        typeof value === 'boolean'
      ) {
        return String(value)
      }
      return JSON.stringify(value)
    }
  }
}

/** Изменения предпросмотра, разделённые на изменяемые и совпадающие */
export function splitCompanyChanges(changes: readonly CompanyChange[]): {
  changed: CompanyChange[]
  unchanged: CompanyChange[]
} {
  const changed: CompanyChange[] = []
  const unchanged: CompanyChange[] = []
  for (const change of changes) {
    if (change.changed) changed.push(change)
    else unchanged.push(change)
  }
  return { changed, unchanged }
}

export interface CompanyApplyOutcome {
  title: string | null
  version: string | null
  digest: string | null
  requiresRestart: boolean
  appApplied: string[]
  appAlready: string[]
  certificatesCreated: string[]
  certificatesDifferent: string[]
  providersCreated: string[]
  providersExisting: string[]
}

function stepDetail(step: OperationStep | undefined): Record<string, unknown> {
  const detail = step?.detail
  return detail !== null && typeof detail === 'object' && !Array.isArray(detail)
    ? (detail as Record<string, unknown>)
    : {}
}

function textField(value: unknown): string | null {
  return typeof value === 'string' && value !== '' ? value : null
}

function listField(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === 'string')
    : []
}

/** Итог операции `company.apply` из шагов и их detail */
export function companyApplyOutcome(operation: Operation): CompanyApplyOutcome {
  const steps = operation.steps ?? []
  const byId = (id: string) => steps.find((step) => step.id === id)
  const profile = stepDetail(byId('profile'))
  const sbx = stepDetail(byId('sbx'))
  const app = stepDetail(byId('app'))
  const certificates = stepDetail(byId('certificates'))
  const providers = stepDetail(byId('providers'))
  const applied = stepDetail(byId('applied'))
  return {
    title: textField(applied.title) ?? textField(profile.title),
    version: textField(applied.version) ?? textField(profile.version),
    digest: textField(applied.digest) ?? textField(profile.digest),
    requiresRestart:
      sbx.requiresRestart === true || applied.requiresRestart === true,
    appApplied: listField(app.applied),
    appAlready: listField(app.already),
    certificatesCreated: listField(certificates.created),
    certificatesDifferent: listField(certificates.different),
    providersCreated: listField(providers.created),
    providersExisting: listField(providers.existing),
  }
}

/**
 * Тело ошибки для карточки: у конфликта режима политики значения `current`
 * и `target` заменяются человеческими метками, чтобы перевод ядра читался
 * как «сейчас “запрет по умолчанию”, профиль требует “разрешено всё”».
 */
export function localizeCompanyError(
  error: ErrorBody,
  t: TFunction<'company'>,
): ErrorBody {
  if (error.code !== 'company.policy_mode_conflict') return error
  const params = error.params ?? {}
  return {
    ...error,
    params: {
      ...params,
      current: policyModeLabel(params.current, t),
      target: policyModeLabel(params.target, t),
    },
  }
}
