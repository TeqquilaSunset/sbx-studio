// Документ провайдера `providers/<имя>.yaml` (5.2.3) - поля как у ядра
// (core/sbx_studio/library/models.py Provider), camelCase. Неизвестные поля
// ядром запрещены (extra="forbid"), поэтому документ собирается только из
// известных полей формы.

export interface ProviderSecretDocument {
  host?: string | null
  env?: string | null
}

export interface ProviderAuthDocument {
  secret?: ProviderSecretDocument | null
  header?: string | null
}

export interface ProviderNetworkDocument {
  groups: string[]
  hostServices: string[]
}

export interface ProviderModelDocument {
  id: string
  title?: string | null
  context?: number | null
  output?: number | null
}

export interface ProviderOpenCodeDocument {
  name?: string | null
  npm?: string | null
}

export interface ProviderAgentDocument {
  opencode?: ProviderOpenCodeDocument | null
}

export interface ProviderDocument {
  schema: number
  title: string
  endpoint: string
  local: boolean
  auth: ProviderAuthDocument
  network: ProviderNetworkDocument
  certificates: string[]
  models: ProviderModelDocument[]
  defaultModel?: string | null
  agent?: ProviderAgentDocument | null
}

/** Строка модели в форме: лимиты - строки ввода, чтобы пустое значение было null */
export interface ProviderModelRow {
  key: number
  id: string
  title: string
  context: string
  output: string
}

export interface ProviderFormState {
  name: string
  title: string
  endpoint: string
  local: boolean
  secretHost: string
  secretEnv: string
  header: string
  groups: string[]
  hostServices: string[]
  certificates: string[]
  models: ProviderModelRow[]
  defaultModel: string
  opencodeName: string
  opencodeNpm: string
}

const PROVIDER_NAME_RE = /^[a-zA-Z0-9-]{2,41}$/

export function isValidProviderName(name: string): boolean {
  return PROVIDER_NAME_RE.test(name)
}

const asRecord = (value: unknown): Record<string, unknown> =>
  value !== null && typeof value === 'object'
    ? (value as Record<string, unknown>)
    : {}

const asString = (value: unknown): string =>
  typeof value === 'string' ? value : ''

const asStringList = (value: unknown): string[] =>
  Array.isArray(value)
    ? value.filter((item): item is string => typeof item === 'string')
    : []

export function emptyProviderForm(): ProviderFormState {
  return {
    name: '',
    title: '',
    endpoint: '',
    local: false,
    secretHost: '',
    secretEnv: '',
    header: '',
    groups: [],
    hostServices: [],
    certificates: [],
    models: [],
    defaultModel: '',
    opencodeName: '',
    opencodeNpm: '',
  }
}

/** Прочитанный документ → состояние формы */
export function providerToForm(
  raw: Record<string, unknown>,
): ProviderFormState {
  const auth = asRecord(raw.auth)
  const secret = asRecord(auth.secret)
  const network = asRecord(raw.network)
  const agent = asRecord(raw.agent)
  const opencode = asRecord(agent.opencode)
  const models: ProviderModelRow[] = []
  if (Array.isArray(raw.models)) {
    raw.models.forEach((item, index) => {
      const model = asRecord(item)
      models.push({
        key: index,
        id: asString(model.id),
        title: asString(model.title),
        context: typeof model.context === 'number' ? String(model.context) : '',
        output: typeof model.output === 'number' ? String(model.output) : '',
      })
    })
  }
  return {
    name: '',
    title: asString(raw.title),
    endpoint: asString(raw.endpoint),
    local: raw.local === true,
    secretHost: asString(secret.host),
    secretEnv: asString(secret.env),
    header: asString(auth.header),
    groups: asStringList(network.groups),
    hostServices: asStringList(network.hostServices),
    certificates: asStringList(raw.certificates),
    models,
    defaultModel: asString(raw.defaultModel),
    opencodeName: asString(opencode.name),
    opencodeNpm: asString(opencode.npm),
  }
}

/** Пустое поле лимита - null; нечисловое значение тоже null (ловится проверкой) */
export function parseModelLimit(value: string): number | null {
  const trimmed = value.trim()
  if (trimmed === '') return null
  if (!/^\d+$/.test(trimmed)) return null
  const parsed = Number(trimmed)
  return Number.isSafeInteger(parsed) && parsed >= 1 ? parsed : null
}

export function isModelLimitValid(value: string): boolean {
  const trimmed = value.trim()
  return trimmed === '' || parseModelLimit(trimmed) !== null
}

/** Состояние формы → документ для PUT (пустые строки и блоки убираются) */
export function buildProviderDocument(
  form: ProviderFormState,
): ProviderDocument {
  const host = form.secretHost.trim()
  const env = form.secretEnv.trim()
  const header = form.header.trim()
  const secret =
    host !== '' || env !== '' ? { host: host || null, env: env || null } : null
  const opencodeName = form.opencodeName.trim()
  const opencodeNpm = form.opencodeNpm.trim()
  return {
    schema: 1,
    title: form.title.trim(),
    endpoint: form.endpoint.trim(),
    local: form.local,
    auth: { secret, header: header || null },
    network: {
      groups: [...form.groups],
      hostServices: form.hostServices
        .map((entry) => entry.trim())
        .filter((entry) => entry !== ''),
    },
    certificates: [...form.certificates],
    models: form.models.map((row) => ({
      id: row.id.trim(),
      title: row.title.trim() || null,
      context: parseModelLimit(row.context),
      output: parseModelLimit(row.output),
    })),
    defaultModel: form.defaultModel.trim() || null,
    agent:
      opencodeName !== '' || opencodeNpm !== ''
        ? {
            opencode: {
              name: opencodeName || null,
              npm: opencodeNpm || null,
            },
          }
        : null,
  }
}

export interface ModelRowErrors {
  id?: 'required' | 'duplicate'
  context?: boolean
  output?: boolean
}

/** Проверка строк моделей: обязательный id, дубликаты, положительные лимиты */
export function validateModelRows(
  rows: ProviderModelRow[],
): Map<number, ModelRowErrors> {
  const errors = new Map<number, ModelRowErrors>()
  const seen = new Map<string, number>()
  for (const row of rows) {
    const entry: ModelRowErrors = {}
    const id = row.id.trim()
    if (id === '') {
      entry.id = 'required'
    } else {
      const first = seen.get(id)
      if (first !== undefined) {
        entry.id = 'duplicate'
        const firstErrors = errors.get(first) ?? {}
        errors.set(first, { ...firstErrors, id: 'duplicate' })
      } else {
        seen.set(id, row.key)
      }
    }
    if (!isModelLimitValid(row.context)) entry.context = true
    if (!isModelLimitValid(row.output)) entry.output = true
    if (entry.id !== undefined || entry.context || entry.output) {
      const previous = errors.get(row.key) ?? {}
      errors.set(row.key, { ...previous, ...entry })
    }
  }
  return errors
}

export function moveModelRow(
  rows: ProviderModelRow[],
  index: number,
  delta: -1 | 1,
): ProviderModelRow[] {
  const target = index + delta
  if (target < 0 || target >= rows.length) return rows
  const next = [...rows]
  const current = next[index]
  const other = next[target]
  if (current === undefined || other === undefined) return rows
  next[index] = other
  next[target] = current
  return next
}
