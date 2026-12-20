// Модель формы регистрации MCP-сервера и подписи состояний (FR-MCP-01…02):
// проверка полей до подачи операции (те же коды, что у ядра), разбор
// аргументов и областей, подбор подписей и тонов для меток.

import { ApiError } from '@/shared/api'
import type {
  ErrorBody,
  McpServerBody,
  McpServerView,
} from '@/shared/api/contracts'

export type McpTone = 'success' | 'warning' | 'danger' | 'neutral'

export interface McpValidationIssue {
  code:
    | 'mcp.name_invalid'
    | 'mcp.target_required'
    | 'mcp.target_ambiguous'
    | 'mcp.dir_without_command'
  params: Record<string, string>
}

export interface McpAddFormState {
  name: string
  kind: 'url' | 'command'
  url: string
  command: string
  argsText: string
  workingDir: string
  local: boolean
  sandboxIdentityHeaders: boolean
  skipSsrfCheck: boolean
  clientId: string
  oauthAuthorizationServer: string
  scopesText: string
  resource: string
}

export const INITIAL_MCP_ADD_FORM: McpAddFormState = {
  name: '',
  kind: 'url',
  url: '',
  command: '',
  argsText: '',
  workingDir: '',
  local: false,
  sandboxIdentityHeaders: false,
  skipSsrfCheck: false,
  clientId: '',
  oauthAuthorizationServer: '',
  scopesText: '',
  resource: '',
}

const NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/
const RESERVED_NAME = 'none'

/** Текст ошибки API или нейтральное тело для карточки ошибки */
export function toErrorBody(error: unknown): ErrorBody {
  if (error instanceof ApiError) return error.body
  return {
    code: 'api.unknown',
    params: {},
    technical: error instanceof Error ? error.message : String(error),
    details: [],
    hints: [],
    output: '',
  }
}

/** Области доступа: через запятую или пробел */
export function parseScopes(text: string): string[] {
  return text
    .split(/[\s,]+/)
    .map((part) => part.trim())
    .filter((part) => part !== '')
}

/** Аргументы команды: по одному в строке */
export function parseArgs(text: string): string[] {
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line !== '')
}

/** Проверка формы регистрации теми же правилами, что у ядра (FR-MCP-02) */
export function validateMcpAddForm(
  form: McpAddFormState,
): McpValidationIssue | null {
  const name = form.name.trim()
  if (!NAME_PATTERN.test(name) || name === RESERVED_NAME) {
    return { code: 'mcp.name_invalid', params: { name } }
  }
  const url = form.url.trim()
  const command = form.command.trim()
  const workingDir = form.workingDir.trim()
  if (url !== '' && command !== '') {
    return { code: 'mcp.target_ambiguous', params: {} }
  }
  if (url === '' && command === '') {
    if (workingDir !== '') {
      return { code: 'mcp.dir_without_command', params: {} }
    }
    return { code: 'mcp.target_required', params: {} }
  }
  if (command === '' && workingDir !== '') {
    return { code: 'mcp.dir_without_command', params: {} }
  }
  return null
}

/** Тело `POST /mcp/servers` из формы: пустые необязательные поля опускаются */
export function buildMcpAddBody(form: McpAddFormState): McpServerBody {
  const url = form.url.trim()
  const command = form.command.trim()
  const workingDir = form.workingDir.trim()
  const clientId = form.clientId.trim()
  const oauthAuthorizationServer = form.oauthAuthorizationServer.trim()
  const resource = form.resource.trim()
  const scopes = parseScopes(form.scopesText)
  return {
    name: form.name.trim(),
    ...(url !== '' ? { url } : {}),
    ...(command !== '' ? { command } : {}),
    args: command !== '' ? parseArgs(form.argsText) : [],
    ...(workingDir !== '' ? { workingDir } : {}),
    headers: [],
    sandboxIdentityHeaders: form.sandboxIdentityHeaders,
    local: form.local,
    ...(clientId !== '' ? { clientId } : {}),
    ...(oauthAuthorizationServer !== '' ? { oauthAuthorizationServer } : {}),
    scopes,
    ...(resource !== '' ? { resource } : {}),
    skipSsrfCheck: form.skipSsrfCheck,
  }
}

/** Ключ подписи состояния авторизации: истёкшая — «нужна авторизация» */
export function authStatusKey(status: McpServerView['authStatus']): string {
  switch (status) {
    case 'authorized':
      return 'authStatus.authorized'
    case 'unauthorized':
    case 'expired':
      return 'authStatus.unauthorized'
    case 'not_required':
      return 'authStatus.notRequired'
    default:
      return 'authStatus.unknown'
  }
}

export function authStatusTone(status: McpServerView['authStatus']): McpTone {
  switch (status) {
    case 'authorized':
      return 'success'
    case 'unauthorized':
    case 'expired':
      return 'warning'
    default:
      return 'neutral'
  }
}

/** Ключ подписи доступности сервера */
export function usableKey(usable: boolean | null | undefined): string {
  if (usable === true) return 'usable.available'
  if (usable === false) return 'usable.unavailable'
  return 'usable.unknown'
}

export function usableTone(usable: boolean | null | undefined): McpTone {
  if (usable === true) return 'success'
  if (usable === false) return 'danger'
  return 'neutral'
}
