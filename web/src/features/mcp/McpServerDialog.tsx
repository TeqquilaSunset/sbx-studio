// Карточка MCP-сервера (FR-MCP-06, SC-27): подробности из `readServer`
// списком «поле — значение» (заголовки — шаблонами без значений секретов) и
// те же действия, что в строке списка. В демо-режиме действия скрыты.

import { useState, type ReactNode } from 'react'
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
  empty: boolean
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
  const isEmptyText = (value: string | null | undefined): boolean =>
    value == null || value === ''
  const text = (value: string | null | undefined): string =>
    value == null || value === '' ? '—' : value
  const yesNo = (value: boolean): string => t(value ? 'card.yes' : 'card.no')

  const fields: CardField[] = []
  if (detail) {
    const add = (
      key: string,
      label: string,
      value: ReactNode,
      empty: boolean,
      mono = false,
    ) => {
      fields.push({ key, label, value, empty, mono })
    }
    const args = detail.args ?? []
    const headers = detail.headers ?? []
    const scopes = detail.scopes ?? []
    // URL не дублирует адрес или команду, следующий шаг не повторяет другое поле
    const showUrl = detail.url !== detail.endpoint
    const nextStepRepeats =
      !isEmptyText(detail.nextStep) &&
      [
        detail.name,
        detail.endpoint,
        detail.url,
        detail.command,
        args.length > 0 ? args.join(' ') : null,
        detail.workingDir,
        detail.description,
        detail.sandbox,
        detail.source,
        detail.oauthAuthorizationServer,
        detail.clientId,
        scopes.length > 0 ? scopes.join(', ') : null,
        detail.resource,
      ].includes(detail.nextStep)
    add(
      'name',
      t('card.name'),
      text(detail.name),
      isEmptyText(detail.name),
      true,
    )
    add(
      'transport',
      t('card.transport'),
      t(`transport.${detail.transport}`),
      false,
    )
    add(
      'endpoint',
      t('card.endpoint'),
      text(detail.endpoint),
      isEmptyText(detail.endpoint),
      true,
    )
    if (showUrl) {
      add('url', t('card.url'), text(detail.url), isEmptyText(detail.url), true)
    }
    add(
      'command',
      t('card.command'),
      text(detail.command),
      isEmptyText(detail.command),
      true,
    )
    add(
      'args',
      t('card.args'),
      args.length > 0 ? args.join(' ') : '—',
      args.length === 0,
      true,
    )
    add(
      'workingDir',
      t('card.workingDir'),
      text(detail.workingDir),
      isEmptyText(detail.workingDir),
      true,
    )
    add(
      'description',
      t('card.description'),
      text(detail.description),
      isEmptyText(detail.description),
    )
    add(
      'requiresOauth',
      t('card.requiresOauth'),
      yesNo(detail.requiresOauth),
      false,
    )
    add(
      'authStatus',
      t('card.authStatus'),
      t(authStatusKey(detail.authStatus)),
      false,
    )
    add(
      'usable',
      t('card.usable'),
      detail.usable === true
        ? t('usable.available')
        : detail.usable === false
          ? t('usable.unavailable')
          : t('usable.unknown'),
      false,
    )
    if (!nextStepRepeats) {
      add(
        'nextStep',
        t('card.nextStep'),
        text(detail.nextStep),
        isEmptyText(detail.nextStep),
        true,
      )
    }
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
      headers.length === 0,
    )
    add(
      'sandboxIdentityHeaders',
      t('card.sandboxIdentityHeaders'),
      yesNo(detail.sandboxIdentityHeaders),
      false,
    )
    add(
      'sandbox',
      t('card.sandbox'),
      text(detail.sandbox),
      isEmptyText(detail.sandbox),
      true,
    )
    add(
      'source',
      t('card.source'),
      text(detail.source),
      isEmptyText(detail.source),
      true,
    )
    add('local', t('card.local'), yesNo(detail.local), false)
    add(
      'oauthAuthorizationServer',
      t('card.oauthAuthorizationServer'),
      text(detail.oauthAuthorizationServer),
      isEmptyText(detail.oauthAuthorizationServer),
      true,
    )
    add(
      'clientId',
      t('card.clientId'),
      text(detail.clientId),
      isEmptyText(detail.clientId),
      true,
    )
    add(
      'scopes',
      t('card.scopes'),
      scopes.length > 0 ? scopes.join(', ') : '—',
      scopes.length === 0,
      true,
    )
    add(
      'resource',
      t('card.resource'),
      text(detail.resource),
      isEmptyText(detail.resource),
      true,
    )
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
            <ServerFields key={name ?? ''} fields={fields} />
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

// Поля карточки: заполненные видны сразу, пустые — по кнопке. Состояние
// живёт внутри и сбрасывается при закрытии диалога и смене сервера (key).
function ServerFields({ fields }: { fields: CardField[] }) {
  const { t } = useTranslation('mcp')
  const [showEmpty, setShowEmpty] = useState(false)
  const filled = fields.filter((field) => !field.empty)
  const empty = fields.filter((field) => field.empty)
  const list = (items: CardField[]) => (
    <dl className="m-0 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-sm">
      {items.map((field) => (
        <div key={field.key} className="contents">
          <dt className="sbx-muted">{field.label}</dt>
          <dd
            className={field.mono ? 'sbx-mono m-0 break-all' : 'm-0 break-all'}
          >
            {field.value}
          </dd>
        </div>
      ))}
    </dl>
  )
  if (empty.length === 0 || filled.length === 0) {
    return list(fields)
  }
  return (
    <>
      {list(filled)}
      <Button
        variant="ghost"
        size="sm"
        className="self-start"
        aria-expanded={showEmpty}
        onClick={() => setShowEmpty((value) => !value)}
      >
        {showEmpty
          ? t('card.hideEmpty')
          : t('card.showEmpty', { count: empty.length })}
      </Button>
      {showEmpty ? list(empty) : null}
    </>
  )
}
