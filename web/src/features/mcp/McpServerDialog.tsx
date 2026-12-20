// Карточка MCP-сервера (FR-MCP-06, SC-27): подробности из `readServer`
// списком «поле — значение» (заголовки — шаблонами без значений секретов) и
// те же действия, что в строке списка. В демо-режиме действия скрыты.

import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'

import { ApiErrorCard } from '@/features/network/ApiErrorCard'
import { LoadingState } from '@/features/shell/states'
import { Button } from '@/shared/ui/button'
import { Dialog } from '@/shared/ui/dialog'

import { authStatusKey, toErrorBody } from './mcp-model'
import { useMcpServer } from './use-mcp'

export interface McpServerDialogProps {
  open: boolean
  name: string | null
  onClose: () => void
  demo: boolean
  onLoad: (name: string) => void
  onUnload: (name: string) => void
  onAuth: (name: string) => void
  onRemoveAuth: (name: string) => void
  onRemove: (name: string) => void
}

interface CardField {
  key: string
  label: string
  value: ReactNode
  mono?: boolean
}

export function McpServerDialog({
  open,
  name,
  onClose,
  demo,
  onLoad,
  onUnload,
  onAuth,
  onRemoveAuth,
  onRemove,
}: McpServerDialogProps) {
  const { t } = useTranslation(['mcp', 'common'])
  const detailQuery = useMcpServer(name ?? '', open && name !== null)
  const detail = detailQuery.data
  const text = (value: string | null | undefined): string =>
    value == null || value === '' ? '—' : value
  const yesNo = (value: boolean): string => t(value ? 'card.yes' : 'card.no')

  const fields: CardField[] = []
  if (detail) {
    const add = (
      key: string,
      label: string,
      value: ReactNode,
      mono = false,
    ) => {
      fields.push({ key, label, value, mono })
    }
    add('name', t('card.name'), detail.name, true)
    add('transport', t('card.transport'), t(`transport.${detail.transport}`))
    add('endpoint', t('card.endpoint'), detail.endpoint, true)
    add('url', t('card.url'), text(detail.url), true)
    add('command', t('card.command'), text(detail.command), true)
    add(
      'args',
      t('card.args'),
      (detail.args ?? []).length > 0 ? (detail.args ?? []).join(' ') : '—',
      true,
    )
    add('workingDir', t('card.workingDir'), text(detail.workingDir), true)
    add('description', t('card.description'), text(detail.description))
    add('requiresOauth', t('card.requiresOauth'), yesNo(detail.requiresOauth))
    add('authStatus', t('card.authStatus'), t(authStatusKey(detail.authStatus)))
    add(
      'usable',
      t('card.usable'),
      detail.usable === true
        ? t('usable.available')
        : detail.usable === false
          ? t('usable.unavailable')
          : t('usable.unknown'),
    )
    add('nextStep', t('card.nextStep'), text(detail.nextStep), true)
    const headers = detail.headers ?? []
    add(
      'headers',
      t('card.headers'),
      headers.length > 0 ? (
        <span className="flex flex-col gap-0.5">
          {headers.map((header, index) => (
            <span
              key={`${header.name}:${index}`}
              className="sbx-mono break-all"
            >
              {header.name}: {header.value}
            </span>
          ))}
        </span>
      ) : (
        '—'
      ),
    )
    add(
      'sandboxIdentityHeaders',
      t('card.sandboxIdentityHeaders'),
      yesNo(detail.sandboxIdentityHeaders),
    )
    add('sandbox', t('card.sandbox'), text(detail.sandbox), true)
    add('source', t('card.source'), text(detail.source), true)
    add('local', t('card.local'), yesNo(detail.local))
    add(
      'oauthAuthorizationServer',
      t('card.oauthAuthorizationServer'),
      text(detail.oauthAuthorizationServer),
      true,
    )
    add('clientId', t('card.clientId'), text(detail.clientId), true)
    add(
      'scopes',
      t('card.scopes'),
      (detail.scopes ?? []).length > 0 ? (detail.scopes ?? []).join(', ') : '—',
      true,
    )
    add('resource', t('card.resource'), text(detail.resource), true)
  }

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={t('card.title', { name: name ?? '' })}
      size="md"
      footer={
        <Button variant="secondary" onClick={onClose}>
          {t('common:actions.close')}
        </Button>
      }
    >
      <div className="flex flex-col gap-3" data-testid="mcp-server-card">
        {detailQuery.isPending ? (
          <LoadingState label={t('card.loading')} />
        ) : detailQuery.isError ? (
          <div className="flex flex-col items-start gap-2">
            <ApiErrorCard
              title={t('card.loadFailed')}
              error={toErrorBody(detailQuery.error)}
              namespaces={['mcp', 'common']}
            />
            <Button
              variant="secondary"
              size="sm"
              onClick={() => void detailQuery.refetch()}
            >
              {t('common:actions.retry')}
            </Button>
          </div>
        ) : detail ? (
          <>
            <dl className="m-0 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-sm">
              {fields.map((field) => (
                <div key={field.key} className="contents">
                  <dt className="sbx-muted">{field.label}</dt>
                  <dd
                    className={
                      field.mono ? 'sbx-mono m-0 break-all' : 'm-0 break-all'
                    }
                  >
                    {field.value}
                  </dd>
                </div>
              ))}
            </dl>
            {demo ? (
              <p role="status" className="sbx-muted m-0 text-sm">
                {t('card.demo')}
              </p>
            ) : (
              <div className="flex flex-wrap gap-2 border-t border-border pt-3">
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => {
                    if (name !== null) onLoad(name)
                  }}
                >
                  {t('actions.load')}
                </Button>
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => {
                    if (name !== null) onUnload(name)
                  }}
                >
                  {t('actions.unload')}
                </Button>
                {detail.requiresOauth ? (
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() => {
                      if (name !== null) onAuth(name)
                    }}
                  >
                    {t('actions.auth')}
                  </Button>
                ) : null}
                {detail.requiresOauth ? (
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() => {
                      if (name !== null) onRemoveAuth(name)
                    }}
                  >
                    {t('actions.removeAuth')}
                  </Button>
                ) : null}
                <Button
                  variant="destructive"
                  size="sm"
                  onClick={() => {
                    if (name !== null) onRemove(name)
                  }}
                >
                  {t('actions.remove')}
                </Button>
              </div>
            )}
          </>
        ) : null}
      </div>
    </Dialog>
  )
}
