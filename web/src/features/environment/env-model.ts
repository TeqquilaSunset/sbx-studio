// Логика экрана переменных без компонентов (FR-ENV-01/02/03): разбор строк
// KEY=VALUE, проверка таблицы env до сохранения, предупреждения переменных
// образа и человекочитаемые источники.

import { isValidEnvName } from '@/features/images/model'

export interface EnvRow {
  key: string
  value: string
}

export interface EnvIssue {
  code: string
  params: Record<string, string>
  /** Номер строки таблицы (с нуля); -1 — предупреждение не привязано к строке */
  row: number
}

export interface EnvValidation {
  errors: EnvIssue[]
  warnings: EnvIssue[]
  /** Ошибки по строкам таблицы: строка → коды ошибок */
  rowErrors: Map<number, EnvIssue[]>
}

const PROXY_NAMES = new Set([
  'HTTP_PROXY',
  'HTTPS_PROXY',
  'NO_PROXY',
  'ALL_PROXY',
])
const SBX_MANAGED_NAMES = new Set([
  'BASH_ENV',
  'NODE_EXTRA_CA_CERTS',
  'JAVA_TOOL_OPTIONS',
  'PROXY_CA_CERT_B64',
  'SSL_CERT_FILE',
  'REQUESTS_CA_BUNDLE',
])

/**
 * Разбор вставленных строк KEY=VALUE: деление по первому «=», поэтому
 * значение со знаком равенства сохраняется целиком. Пустые строки, строки
 * с решёткой и строки без «=» пропускаются.
 */
export function parseEnvLines(text: string): EnvRow[] {
  const rows: EnvRow[] = []
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.replace(/\r$/, '')
    const trimmed = line.trim()
    if (trimmed === '' || trimmed.startsWith('#')) continue
    const separator = line.indexOf('=')
    if (separator === -1) continue
    const key = line.slice(0, separator).trim()
    if (key === '') continue
    rows.push({ key, value: line.slice(separator + 1) })
  }
  return rows
}

/** Таблица строк из поля env документа образа */
export function rowsFromEnv(env: Record<string, string>): EnvRow[] {
  return Object.entries(env).map(([key, value]) => ({ key, value }))
}

/** Поле env документа из таблицы (порядок строк сохраняется) */
export function envFromRows(rows: readonly EnvRow[]): Record<string, string> {
  const env: Record<string, string> = {}
  for (const row of rows) {
    env[row.key.trim()] = row.value
  }
  return env
}

/** Проверка таблицы переменных образа: ошибки и предупреждения ядра */
export function validateEnvRows(rows: readonly EnvRow[]): EnvValidation {
  const errors: EnvIssue[] = []
  const warnings: EnvIssue[] = []
  const rowErrors = new Map<number, EnvIssue[]>()
  const seen = new Map<string, number>()

  rows.forEach((row, index) => {
    const key = row.key
    if (!isValidEnvName(key)) {
      const issue: EnvIssue = {
        code: 'env.invalid_name',
        params: { name: key },
        row: index,
      }
      errors.push(issue)
      rowErrors.set(index, [...(rowErrors.get(index) ?? []), issue])
    }
    if (key !== '') {
      const lowered = key.toLowerCase()
      const firstIndex = seen.get(lowered)
      if (firstIndex !== undefined) {
        const issue: EnvIssue = {
          code: 'env.duplicate_name',
          params: { key, first: rows[firstIndex]?.key ?? key },
          row: index,
        }
        errors.push(issue)
        rowErrors.set(index, [...(rowErrors.get(index) ?? []), issue])
      } else {
        seen.set(lowered, index)
      }
    }
    if (key !== '') {
      if (row.value === '') {
        warnings.push({
          code: 'env.empty_value',
          params: { name: key },
          row: index,
        })
      }
      const upper = key.toUpperCase()
      if (upper === 'PATH') {
        warnings.push({
          code: 'env.warning.path',
          params: { name: key },
          row: index,
        })
      } else if (PROXY_NAMES.has(upper)) {
        warnings.push({
          code: 'env.warning.proxy',
          params: { name: key },
          row: index,
        })
      } else if (SBX_MANAGED_NAMES.has(upper)) {
        warnings.push({
          code: 'env.warning.sbx_managed',
          params: { name: key },
          row: index,
        })
      }
    }
  })

  return { errors, warnings, rowErrors }
}

/** Обмен двух строк местами (перестановка порядка env) */
export function moveRow(
  rows: readonly EnvRow[],
  index: number,
  delta: -1 | 1,
): EnvRow[] {
  const target = index + delta
  if (target < 0 || target >= rows.length) return [...rows]
  const next = rows.map((row) => ({ ...row }))
  const item = next[index]
  const swap = next[target]
  if (!item || !swap) return next
  next[index] = swap
  next[target] = item
  return next
}

export type EnvTableKind = 'image' | 'sandbox'

/** Человекочитаемый источник переменной: инструмент dotnet, агент opencode, sbx… */
export function envSourceText(
  source: string,
  kind: EnvTableKind,
  t: (key: string, options?: Record<string, unknown>) => string,
): string {
  if (kind === 'sandbox') {
    if (source === 'sbx') return t('variables.sandboxSection.source.sbx')
    if (source === 'sandbox')
      return t('variables.sandboxSection.source.sandbox')
    return source
  }
  if (source === 'image') return t('variables.imageSection.source.image')
  const match = /^(tool|agent):(.+)$/.exec(source)
  if (match) {
    const kindName = match[1]
    const id = match[2] ?? ''
    return t(`variables.imageSection.source.${kindName}`, { id })
  }
  return source
}
