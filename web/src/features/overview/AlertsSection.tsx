// Блок «Требует внимания» обзора (FR-DASH-04, T-3.6.13, SC-01): оповещения
// ядра из GET /alerts — профили без шаблона и тара, образы после сборки,
// ключи провайдеров, сертификаты и оставшиеся сборочные песочницы. Каждая
// строка ведёт на экран исправления; пустой блок скрыт, непроверенные виды
// перечислены отдельной строкой.

import { useId } from 'react'
import { Link } from '@tanstack/react-router'
import { useTranslation } from 'react-i18next'
import { CircleAlert, TriangleAlert } from 'lucide-react'

import { ApiError } from '@/shared/api'
import { useUpdateSettings } from '@/shared/api/queries'
import type { Alert, AlertAction } from '@/shared/api/domains/alerts'
import { messageText } from '@/features/shell/message-text'
import {
  hiddenInSimpleMode,
  useSimpleInterface,
} from '@/features/shell/interface-mode'
import { SaveErrorCard } from '@/features/settings/SaveErrorCard'
import { ErrorCard } from '@/features/shell/states'
import { Button } from '@/shared/ui/button'
import { useAlerts } from './use-alerts'

function errorBodyOf(error: unknown) {
  if (error instanceof ApiError) return error.body
  return {
    code: 'internal.error',
    params: {},
    technical: error instanceof Error ? error.message : String(error),
    details: [],
    hints: [],
    output: '',
  }
}

function paramText(action: AlertAction, key: string): string {
  const value = action.params[key]
  return typeof value === 'string' ? value : ''
}

/** Адрес раздела, куда ведёт действие оповещения; null — действия нет */
function alertTargetPath(item: Alert): string | null {
  const action = item.action
  switch (action.code) {
    case 'alert.action.build_image': {
      const image = paramText(action, 'image')
      return image === '' ? null : `/images/${image}/build`
    }
    case 'alert.action.add_key': {
      const env = paramText(action, 'env')
      return env === '' ? null : '/environment/keys'
    }
    case 'alert.action.open_certificates':
      return '/environment/certificates'
    case 'alert.action.open_sandboxes':
      return '/sandboxes'
    default:
      return null
  }
}

function alertHiddenInSimple(item: Alert): boolean {
  const path = alertTargetPath(item)
  return path !== null && hiddenInSimpleMode(path)
}

function AlertFixLink({ action }: { action: AlertAction }) {
  const { t } = useTranslation('common')
  const label = t(action.code, { keySeparator: false })
  switch (action.code) {
    case 'alert.action.build_image': {
      const image = paramText(action, 'image')
      if (image === '') return null
      return (
        <Button asChild variant="secondary" size="sm">
          <Link to="/images/$imageId/build" params={{ imageId: image }}>
            {label}
          </Link>
        </Button>
      )
    }
    case 'alert.action.add_key': {
      const env = paramText(action, 'env')
      if (env === '') return null
      return (
        <Button asChild variant="secondary" size="sm">
          <Link to="/environment/keys" search={{ env }}>
            {label}
          </Link>
        </Button>
      )
    }
    case 'alert.action.open_certificates':
      return (
        <Button asChild variant="secondary" size="sm">
          <Link to="/environment/certificates">{label}</Link>
        </Button>
      )
    case 'alert.action.open_sandboxes':
      return (
        <Button asChild variant="secondary" size="sm">
          <Link to="/sandboxes">{label}</Link>
        </Button>
      )
    default:
      return null
  }
}

function AlertRow({ item }: { item: Alert }) {
  const { i18n } = useTranslation('overview')
  return (
    <li
      data-testid="overview-alert"
      data-kind={item.kind}
      className="flex flex-wrap items-start gap-x-3 gap-y-1 border-b border-line px-1 py-2.5 last:border-b-0"
    >
      {item.severity === 'fail' ? (
        <CircleAlert
          aria-hidden
          className="mt-0.5 size-4 flex-none text-danger"
        />
      ) : (
        <TriangleAlert
          aria-hidden
          className="mt-0.5 size-4 flex-none text-warning"
        />
      )}
      <div className="min-w-0 flex-1">
        <p className="m-0 text-md leading-snug">
          {messageText(i18n, item.message)}
        </p>
      </div>
      <AlertFixLink action={item.action} />
    </li>
  )
}

function alertKey(item: Alert, index: number): string {
  const file = item.action.params.file ?? item.message.params?.file
  const marker =
    item.action.params.image ??
    item.action.params.provider ??
    item.action.params.env ??
    file ??
    ''
  return `${item.kind}:${String(marker)}:${index}`
}

export function AlertsSection() {
  const { t } = useTranslation('overview')
  const titleId = useId()
  const alerts = useAlerts()
  const simple = useSimpleInterface()
  const update = useUpdateSettings()

  if (alerts.isPending) return null
  if (alerts.isError) {
    return (
      <section
        aria-labelledby={titleId}
        className="sbx-surface flex flex-col gap-2 rounded-lg p-3"
        data-testid="overview-alerts"
      >
        <h2 id={titleId} className="m-0 text-lg font-medium">
          {t('alerts.title')}
        </h2>
        <p className="m-0 text-md font-medium">{t('alerts.error')}</p>
        <ErrorCard error={errorBodyOf(alerts.error)} />
        <div>
          <Button
            variant="secondary"
            size="sm"
            onClick={() => void alerts.refetch()}
          >
            {t('healthRetry')}
          </Button>
        </div>
      </section>
    )
  }

  const data = alerts.data
  if (data === undefined) return null
  const items = data.items
  const unchecked = data.unchecked
  if (items.length === 0 && unchecked.length === 0) return null
  const hiddenItems = simple ? items.filter(alertHiddenInSimple) : []
  const shownItems = simple
    ? items.filter((item) => !alertHiddenInSimple(item))
    : items

  const kinds = Array.from(
    new Set(unchecked.map((kind) => t(`alerts.kind.${kind}`))),
  ).join(', ')

  return (
    <section
      aria-labelledby={titleId}
      className="sbx-surface flex flex-col gap-2 rounded-lg p-3"
      data-testid="overview-alerts"
    >
      <h2 id={titleId} className="m-0 text-lg font-medium">
        {shownItems.length > 0
          ? t('alerts.titleCount', { count: shownItems.length })
          : t('alerts.title')}
      </h2>
      {shownItems.length > 0 ? (
        <ul className="m-0 flex list-none flex-col">
          {shownItems.map((item, index) => (
            <AlertRow key={alertKey(item, index)} item={item} />
          ))}
        </ul>
      ) : null}
      {hiddenItems.length > 0 ? (
        <>
          <p
            role="status"
            className="m-0 text-sm"
            data-testid="alerts-hidden-in-simple"
          >
            {t('alerts.hiddenInSimple', { count: hiddenItems.length })}{' '}
            <Button
              variant="ghost"
              size="sm"
              loading={update.isPending}
              onClick={() => update.mutate({ simpleInterface: false })}
            >
              {t('shell:simpleMode.switchToFull', { ns: 'shell' })}
            </Button>
          </p>
          {update.error ? <SaveErrorCard error={update.error} /> : null}
        </>
      ) : null}
      {unchecked.length > 0 ? (
        <p
          className="sbx-muted m-0 text-sm"
          data-testid="overview-alerts-unchecked"
        >
          {t('alerts.unchecked', { kinds })}
        </p>
      ) : null}
    </section>
  )
}
