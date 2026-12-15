// Схема параметров инструмента и операции над записью `{имя: параметры}` —
// чистые функции без компонентов (FR-IMG-04, 5.2.5). Форма параметров и
// редактор инструментов делят их.

import type { ToolEntry } from '@/shared/api/contracts'

import type { ImageToolEntry } from './model'

export type ToolParamKind = 'string' | 'number' | 'boolean' | 'enum' | 'unknown'

export interface ToolParamOption {
  value: string
  label: string
}

export interface ToolParamField {
  name: string
  kind: ToolParamKind
  label: string
  description: string | null
  required: boolean
  /** Исходный тип схемы — для пояснения неизвестного типа */
  rawType: string | null
  options: ToolParamOption[]
}

export const asRecord = (value: unknown): Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}

/** Поля формы параметров инструмента по порядку свойств схемы */
export function toolParamFields(
  tool: ToolEntry,
  exclude: readonly string[] = [],
): ToolParamField[] {
  const schema = asRecord(tool.paramsSchema)
  const properties = asRecord(schema.properties)
  const required = Array.isArray(schema.required)
    ? schema.required.filter((name): name is string => typeof name === 'string')
    : []
  const skipped = new Set(exclude)
  return Object.entries(properties)
    .filter(([name]) => !skipped.has(name))
    .map(([name, raw]) => {
      const property = asRecord(raw)
      const description =
        typeof property.description === 'string' ? property.description : null
      const label =
        typeof property.title === 'string' && property.title !== ''
          ? property.title
          : name
      const rawType = typeof property.type === 'string' ? property.type : null
      const enumValues = Array.isArray(property.enum) ? property.enum : null
      const options: ToolParamOption[] = (enumValues ?? []).map((value) => ({
        value: String(value),
        label: String(value),
      }))
      let kind: ToolParamKind = 'unknown'
      if (options.length > 0) kind = 'enum'
      else if (rawType === 'string') kind = 'string'
      else if (rawType === 'boolean') kind = 'boolean'
      else if (rawType === 'number' || rawType === 'integer') kind = 'number'
      return {
        name,
        kind,
        label,
        description,
        required: required.includes(name),
        rawType,
        options,
      }
    })
}

/** Параметры записи `{имя: параметры}`; просто имя — пустой набор */
export function toolEntryParams(
  entry: ImageToolEntry,
): Record<string, unknown> {
  if (typeof entry === 'string') return {}
  return { ...asRecord(Object.values(entry)[0]) }
}

/** Запись документа по параметрам: пустой набор — просто имя */
export function toolParamsEntry(
  name: string,
  params: Record<string, unknown>,
): ImageToolEntry {
  return Object.keys(params).length === 0 ? name : { [name]: params }
}

/** Инструмент для добавления: параметры по умолчанию из каталога */
export function catalogToolEntry(tool: ToolEntry): ImageToolEntry {
  const params = { ...asRecord(tool.defaultParams) }
  const versionParam = tool.versionParam ?? null
  if (versionParam !== null && params[versionParam] === undefined) {
    const release =
      tool.releases.find((item) => item.default) ?? tool.releases[0]
    if (release !== undefined) params[versionParam] = release.version
  }
  return toolParamsEntry(tool.id, params)
}
