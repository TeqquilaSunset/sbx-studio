// Ресурсы профиля поверх образа (T-3.14.13, FR-REG-13): порядок значений по
// умолчанию — профиль → образ → настройка компании → половина машины sbx,
// плейсхолдеры пустых полей и предупреждение о нехватке ресурсов машины.

import type { DefaultResources, SystemResources } from '@/shared/api/contracts'
import type { ImageResourcesDocument } from '@/features/images/model'
import { parseCpus, parseMemory } from '@/features/sandboxes/model'

/** Байт в одном МиБ: память профиля и образа задаётся строкой `2g`/`512m` */
export const MIB = 1024 * 1024

export type ResourceSource = 'profile' | 'image' | 'company' | 'machine'

export interface ResourceChoice {
  value: number | null
  source: ResourceSource | null
}

/** Положительное целое число CPU из значения настроек; иначе null */
function cpusNumber(value: number | null | undefined): number | null {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1
    ? value
    : null
}

/** Память строкой sbx (`2g`, `512m`) в МиБ; пусто или неверно — null */
function memoryMib(text: string | null | undefined): number | null {
  if (text === null || text === undefined || text.trim() === '') return null
  const parsed = parseMemory(text)
  return parsed.ok && parsed.mib !== null ? parsed.mib : null
}

/** Половина машины sbx по CPU: при одном CPU — один */
export function halfMachineCpus(
  machine: { cpus: number } | null | undefined,
): number | null {
  const cpus = machine?.cpus ?? 0
  if (!Number.isInteger(cpus) || cpus <= 0) return null
  return Math.max(1, Math.floor(cpus / 2))
}

/** Половина машины sbx по памяти в МиБ; меньше минимума sbx (512m) — null */
export function halfMachineMib(
  machine: { memoryBytes?: number | null } | null | undefined,
): number | null {
  const bytes = machine?.memoryBytes
  if (bytes === null || bytes === undefined || bytes <= 0) return null
  const mib = Math.floor(bytes / 2 / MIB)
  return mib >= 512 ? mib : null
}

/** Память в записи sbx для плейсхолдера поля: `4g` или `768m` */
export function memoryInputValue(mib: number | null): string | null {
  if (mib === null || mib <= 0) return null
  return mib % 1024 === 0 ? `${mib / 1024}g` : `${mib}m`
}

function pickCpus(
  profile: number | null,
  image: number | null,
  company: number | null,
  machine: number | null,
): ResourceChoice {
  if (profile !== null) return { value: profile, source: 'profile' }
  if (image !== null) return { value: image, source: 'image' }
  if (company !== null) return { value: company, source: 'company' }
  if (machine !== null) return { value: machine, source: 'machine' }
  return { value: null, source: null }
}

function pickMemory(
  profile: number | null,
  image: number | null,
  company: number | null,
  machine: number | null,
): ResourceChoice {
  if (profile !== null) return { value: profile, source: 'profile' }
  if (image !== null) return { value: image, source: 'image' }
  if (company !== null) return { value: company, source: 'company' }
  if (machine !== null) return { value: machine, source: 'machine' }
  return { value: null, source: null }
}

export interface ResourceDraftValues {
  /** Поле CPU как введено */
  cpus: string
  /** Поле «Память» как введено */
  memory: string
  /** Ресурсы образа из документа (`image.resources`) */
  image: ImageResourcesDocument | null | undefined
  /** Настройка компании (`settings.defaultResources`) */
  company: DefaultResources | null | undefined
  /** Возможности машины и занятость (GET /system/resources) */
  system: SystemResources | undefined
}

export type ResourceWarning =
  | { kind: 'cpusOverMachine'; requested: number; machine: number }
  | { kind: 'memoryOverMachine'; requestedBytes: number; machineBytes: number }
  | {
      kind: 'cpusWithUsed'
      requested: number
      used: number
      total: number
      machine: number
    }
  | {
      kind: 'memoryWithUsed'
      requestedBytes: number
      usedBytes: number
      totalBytes: number
      machineBytes: number
    }

export interface ResourceSummary {
  /** Плейсхолдер пустого поля CPU: первое значение цепочки без профиля */
  placeholderCpus: number | null
  /** Плейсхолдер пустого поля «Память» в записи sbx (`4g`, `768m`) */
  placeholderMemory: string | null
  /** Фактическое значение с учётом профиля (для предупреждения) */
  effectiveCpus: number | null
  effectiveCpusSource: ResourceSource | null
  effectiveMemoryMib: number | null
  effectiveMemorySource: ResourceSource | null
  /** Предупреждение о нехватке ресурсов машины; пусто — хватает */
  warnings: ResourceWarning[]
}

/** Цепочка ресурсов формы, плейсхолдеры и предупреждение о нехватке */
export function summarizeResources(
  input: ResourceDraftValues,
): ResourceSummary {
  const imageCpus = cpusNumber(input.image?.cpus ?? null)
  const imageMemory = memoryMib(input.image?.memory ?? null)
  const companyCpus = cpusNumber(input.company?.cpus ?? null)
  const companyMemory = memoryMib(input.company?.memory ?? null)
  const machineCpus = input.system?.machine.cpus ?? 0
  const machineMemoryBytes = input.system?.machine.memoryBytes ?? null
  const fallbackCpus = halfMachineCpus(
    input.system ? input.system.machine : null,
  )
  const fallbackMemory = halfMachineMib(
    input.system ? input.system.machine : null,
  )

  const defaultsCpus = pickCpus(null, imageCpus, companyCpus, fallbackCpus)
  const defaultsMemory = pickMemory(
    null,
    imageMemory,
    companyMemory,
    fallbackMemory,
  )

  const cpusText = input.cpus.trim()
  const explicitCpus = cpusText === '' ? null : parseCpus(cpusText)
  const effectiveCpus =
    cpusText === ''
      ? defaultsCpus
      : {
          value: explicitCpus,
          source: explicitCpus === null ? null : ('profile' as const),
        }
  const memoryText = input.memory.trim()
  const explicitMemory = memoryText === '' ? null : memoryMib(memoryText)
  const effectiveMemory =
    memoryText === ''
      ? defaultsMemory
      : {
          value: explicitMemory,
          source: explicitMemory === null ? null : ('profile' as const),
        }

  const warnings: ResourceWarning[] = []
  const used = input.system?.used ?? null
  const knownMachineCpus = machineCpus > 0 ? machineCpus : null
  const knownMachineBytes =
    machineMemoryBytes !== null && machineMemoryBytes > 0
      ? machineMemoryBytes
      : null
  const requestedCpus = effectiveCpus.value
  const requestedBytes =
    effectiveMemory.value === null ? null : effectiveMemory.value * MIB
  if (knownMachineCpus !== null && requestedCpus !== null) {
    if (requestedCpus > knownMachineCpus) {
      warnings.push({
        kind: 'cpusOverMachine',
        requested: requestedCpus,
        machine: knownMachineCpus,
      })
    } else if (used !== null && used.cpus + requestedCpus > knownMachineCpus) {
      warnings.push({
        kind: 'cpusWithUsed',
        requested: requestedCpus,
        used: used.cpus,
        total: used.cpus + requestedCpus,
        machine: knownMachineCpus,
      })
    }
  }
  if (knownMachineBytes !== null && requestedBytes !== null) {
    if (requestedBytes > knownMachineBytes) {
      warnings.push({
        kind: 'memoryOverMachine',
        requestedBytes,
        machineBytes: knownMachineBytes,
      })
    } else if (
      used !== null &&
      used.memoryBytes + requestedBytes > knownMachineBytes
    ) {
      warnings.push({
        kind: 'memoryWithUsed',
        requestedBytes,
        usedBytes: used.memoryBytes,
        totalBytes: used.memoryBytes + requestedBytes,
        machineBytes: knownMachineBytes,
      })
    }
  }

  return {
    placeholderCpus: defaultsCpus.value,
    placeholderMemory: memoryInputValue(defaultsMemory.value),
    effectiveCpus: effectiveCpus.value,
    effectiveCpusSource: effectiveCpus.source,
    effectiveMemoryMib: effectiveMemory.value,
    effectiveMemorySource: effectiveMemory.source,
    warnings,
  }
}
