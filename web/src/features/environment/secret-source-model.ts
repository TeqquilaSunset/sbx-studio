// Источники значения ключа (FR-SEC-07, SC-16): состояние формы для четырёх
// видов источников и сборка полей тела запроса. Значение живёт только в
// состоянии формы и уходит отдельным аргументом домена — как в версии 0.1.

import type { SecretSource } from '@/shared/api/contracts'

export interface SecretSourceState {
  kind: SecretSource
  /** source=value: значение из парольного поля */
  value: string
  /** source=env: имя переменной окружения хоста */
  envName: string
  /** source=command: команда, печатающая значение */
  command: string
  /** source=ref: ссылка на хранилище (op://…, arn:aws:secretsmanager:…) */
  ref: string
  /** source=ref: политика обновления (необязательно) */
  refresh: string
}

export const INITIAL_SOURCE_STATE: SecretSourceState = {
  kind: 'value',
  value: '',
  envName: '',
  command: '',
  ref: '',
  refresh: '',
}

export const SOURCE_KINDS: SecretSource[] = ['value', 'env', 'command', 'ref']

/** Какого поля источника не хватает; null — источник полный */
export function sourceMissingField(
  state: SecretSourceState,
): SecretSource | null {
  switch (state.kind) {
    case 'value':
      return state.value === '' ? 'value' : null
    case 'env':
      return state.envName.trim() === '' ? 'env' : null
    case 'command':
      return state.command.trim() === '' ? 'command' : null
    case 'ref':
      return state.ref.trim() === '' ? 'ref' : null
  }
}

/** Поля тела запроса для выбранного источника; значение уходит отдельно */
export function sourceRequestFields(state: SecretSourceState): {
  source: SecretSource
  sourceName?: string
  sourceCommand?: string
  sourceRef?: string
  sourceRefresh?: string
} {
  switch (state.kind) {
    case 'env':
      return { source: 'env', sourceName: state.envName.trim() }
    case 'command':
      return { source: 'command', sourceCommand: state.command.trim() }
    case 'ref':
      return {
        source: 'ref',
        sourceRef: state.ref.trim(),
        ...(state.refresh.trim() !== ''
          ? { sourceRefresh: state.refresh.trim() }
          : {}),
      }
    case 'value':
      return { source: 'value' }
  }
}
