// Тексты подробностей шагов запуска профиля по коду шага и detail из ядра.

import type { TFunction } from 'i18next'

import type { OperationStep } from '@/shared/api/contracts'
import { formatNumber } from '@/shared/lib/format'

type Detail = Record<string, unknown>

function asDetail(step: OperationStep): Detail {
  return (step.detail ?? {}) as Detail
}

function textOf(value: unknown): string | null {
  return typeof value === 'string' && value !== '' ? value : null
}

function numberOf(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function boolOf(value: unknown): boolean | null {
  return typeof value === 'boolean' ? value : null
}

function sourceLabel(t: TFunction<'runs'>, source: string | null): string {
  if (source === 'keyring') return t('password.sources.keyring')
  if (source === 'memory') return t('password.sources.memory')
  if (source === 'file') return t('password.sources.file')
  return source ?? ''
}

/** Подпись сеанса терминала запуска; null — сеанс не задан */
export function terminalSessionLabel(
  t: TFunction<'runs'>,
  session: string | null,
): string | null {
  if (session === 'agent') return t('launch.sessionAgent')
  if (session === 'shell') return t('launch.sessionShell')
  if (session === 'opencode') return t('launch.sessionOpencode')
  return null
}

/** Подпись окна терминала; null — вид окна не задан */
export function terminalKindLabel(
  t: TFunction<'runs'>,
  kind: string | null,
): string | null {
  if (kind === 'windows_terminal') return t('launch.kindWindowsTerminal')
  if (kind === 'console') return t('launch.kindConsole')
  return kind
}

/** Подпись подробности шага; null — подробности нет */
export function launchStepDetail(
  t: TFunction<'runs'>,
  step: OperationStep,
  lang: string,
): string | null {
  const detail = asDetail(step)
  switch (step.id) {
    case 'check': {
      const port = numberOf(detail.port)
      if (port !== null) {
        return t('launch.details.checkPort', {
          port: formatNumber(port, { lang }),
        })
      }
      const path = textOf(detail.path)
      if (path !== null) return t('launch.details.checkPath', { path })
      const image = textOf(detail.image)
      if (image !== null) return t('launch.details.checkImage', { image })
      const reason = textOf(detail.reason)
      if (reason !== null) return t('launch.details.checkReason', { reason })
      const template = boolOf(detail.template)
      const tar = boolOf(detail.tar)
      if (template !== null || tar !== null) {
        return t('launch.details.checkTemplate', {
          template: template ? t('launch.details.yes') : t('launch.details.no'),
          tar: tar ? t('launch.details.yes') : t('launch.details.no'),
        })
      }
      return null
    }
    case 'template': {
      if (textOf(detail.templateSource) === 'registry') {
        const store = textOf(detail.storeTitle) ?? textOf(detail.store) ?? ''
        if (boolOf(detail.cache) === true) {
          return t('launch.details.templateRegistryCache', { store })
        }
        const reference = textOf(detail.reference) ?? ''
        return t('launch.details.templateRegistry', { reference, store })
      }
      if (step.status === 'skipped') return t('launch.details.templateSkipped')
      if (step.status === 'succeeded') return t('launch.details.templateOk')
      if (step.status === 'failed') {
        const expected = textOf(detail.expected)
        const actual = textOf(detail.actual)
        if (expected !== null && actual !== null) {
          return t('launch.details.templateChecksum', { expected, actual })
        }
        const reference = textOf(detail.reference)
        if (reference !== null) {
          return t('launch.details.templateFailed', { reference })
        }
      }
      return null
    }
    case 'sandbox': {
      if (step.status === 'skipped') return t('launch.details.sandboxSkipped')
      if (step.status === 'failed') {
        const state = textOf(detail.state)
        return state ? t('launch.details.sandboxFailed', { state }) : null
      }
      if (step.status === 'succeeded') {
        return boolOf(detail.existing) === true
          ? t('launch.details.sandboxStarted')
          : t('launch.details.sandboxCreated')
      }
      return null
    }
    case 'link': {
      if (step.status === 'skipped') {
        return detail.mounted === false
          ? t('launch.details.linkUnmounted')
          : t('launch.details.linkSkipped')
      }
      const target = textOf(detail.target)
      return target ? t('launch.details.linkTarget', { target }) : null
    }
    case 'rules': {
      const added = numberOf(detail.added)
      const total = numberOf(detail.total)
      if (added === null || total === null) return null
      return t('launch.details.rules', {
        added: formatNumber(added, { lang }),
        total: formatNumber(total, { lang }),
      })
    }
    case 'password': {
      if (step.status === 'skipped') {
        return t('launch.details.passwordSkipped')
      }
      const source = sourceLabel(t, textOf(detail.source))
      if (boolOf(detail.generated) === true) {
        return t('launch.details.passwordGenerated', { source })
      }
      return t('launch.details.passwordSet', { source })
    }
    case 'server': {
      if (step.status === 'skipped') {
        return t('launch.details.serverSkipped')
      }
      const port = numberOf(detail.port)
      return port !== null
        ? t('launch.details.serverPort', {
            port: formatNumber(port, { lang }),
          })
        : null
    }
    case 'wait': {
      if (step.status === 'skipped') return t('launch.details.waitSkipped')
      const seconds = numberOf(detail.seconds)
      if (seconds === null) return null
      return t('launch.details.waitSeconds', {
        seconds: formatNumber(seconds, { lang, maximumFractionDigits: 2 }),
      })
    }
    case 'guard': {
      if (step.status === 'skipped') return t('launch.details.guardSkipped')
      const protectedValue = boolOf(detail.protected)
      if (protectedValue === null) return null
      const base = protectedValue
        ? t('launch.details.guardProtected')
        : t('launch.details.guardUnprotected')
      const passwordSet = detail.passwordSet
      const passwordText =
        passwordSet === true
          ? t('launch.details.guardPasswordSet')
          : passwordSet === null
            ? t('launch.details.guardPasswordEarlier')
            : passwordSet === false
              ? t('launch.details.guardPasswordUnknown')
              : null
      return passwordText ? `${base} · ${passwordText}` : base
    }
    case 'open': {
      const client = textOf(detail.client)
      if (client === 'terminal') {
        if (textOf(detail.reason) === 'demo') {
          return t('launch.details.openTerminalDemo')
        }
        const parts = [t('launch.details.openTerminal')]
        const session = terminalSessionLabel(t, textOf(detail.session))
        if (session !== null) parts.push(session)
        const kind = terminalKindLabel(t, textOf(detail.kind))
        if (kind !== null) parts.push(kind)
        return parts.join(' · ')
      }
      if (step.status === 'skipped') {
        if (client === 'none') return t('launch.details.openNone')
        if (detail.supported === false && client !== null) {
          return t('launch.details.openUnsupported', { client })
        }
        return t('launch.details.openSkipped')
      }
      if (step.status === 'succeeded') {
        if (client === 'browser') {
          return t('launch.details.openBrowser')
        }
      }
      return null
    }
    case 'done': {
      const address = textOf(detail.address)
      if (address !== null) return t('launch.details.doneAddress', { address })
      const sandbox = textOf(detail.sandbox)
      return sandbox ? t('launch.details.doneNoAddress', { sandbox }) : null
    }
    default:
      return null
  }
}
