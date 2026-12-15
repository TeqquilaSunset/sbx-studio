// Общие состояния интерфейса (6.7): загрузка со скелетом, пусто с
// подсказкой и действием, нет входа, «ядро перезапускается», ошибка.

import { useEffect, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { CircleAlert } from 'lucide-react'
import type { i18n as I18nInstance } from 'i18next'

import { useIsConnectionLost } from '@/shared/api/bridge'
import { ApiError } from '@/shared/api/client'
import type { ErrorBody, MessageCode, Params } from '@/shared/api/contracts'
import { Button } from '@/shared/ui/button'
import { Banner } from '@/shared/ui/banner'
import { StatusBadge } from '@/shared/ui/status-badge'

const OPERATIONS_NS = 'operations'

/**
 * Текст сообщения ядра по коду; неизвестный код — нейтральная заглушка.
 * Коды лежат в operations плоскими ключами (в кодах есть точки), запасной
 * слой — common, где переведены все коды ядра, включая каркасные.
 */
export function messageText(
  i18next: I18nInstance,
  message: MessageCode,
): string {
  const params = message.params ?? {}
  for (const ns of [OPERATIONS_NS, 'common']) {
    const options = { ns, keySeparator: false as const, ...params }
    if (i18next.exists(message.code, options)) {
      return i18next.t(message.code, options)
    }
  }
  return i18next.t('message.unknown', {
    ns: OPERATIONS_NS,
    keySeparator: false,
    code: message.code,
  })
}

/** Текст параметров без кода (OperationStep.detail): «ключ: значение, …» */
export function paramsText(params: Params): string {
  return Object.entries(params)
    .map(([key, value]) =>
      typeof value === 'string' ||
      typeof value === 'number' ||
      typeof value === 'boolean'
        ? `${key}: ${value}`
        : `${key}: ${JSON.stringify(value)}`,
    )
    .join(', ')
}

/** Текст подсказки по коду; неизвестный код — нейтральная заглушка */
export function hintText(i18next: I18nInstance, code: string): string {
  for (const ns of [OPERATIONS_NS, 'common']) {
    if (i18next.exists(code, { ns, keySeparator: false })) {
      return i18next.t(code, { ns, keySeparator: false })
    }
  }
  return i18next.t('error.unknownHint', {
    ns: OPERATIONS_NS,
    keySeparator: false,
    code,
  })
}

/** Флаг включается через delay мс — для сообщения о медленной загрузке */
export function useDelayedFlag(delayMs: number): boolean {
  const [flag, setFlag] = useState(false)
  useEffect(() => {
    const timer = setTimeout(() => setFlag(true), delayMs)
    return () => clearTimeout(timer)
  }, [delayMs])
  return flag
}

export function Skeleton({ width }: { width?: string }) {
  return <div className="sbx-skeleton" style={{ width }} aria-hidden="true" />
}

/** Загрузка: скелет списка; дольше 2 с — строка «Читаю…» */
export function LoadingState({ label }: { label: string }) {
  const slow = useDelayedFlag(2_000)
  const { t } = useTranslation('shell')
  return (
    <div className="flex flex-col gap-3 p-1" role="status">
      <Skeleton width="60%" />
      <Skeleton width="85%" />
      <Skeleton width="75%" />
      <Skeleton width="80%" />
      <p className="sbx-muted m-0 text-sm">
        {slow ? label : t('states.loading')}
      </p>
    </div>
  )
}

export function EmptyState({
  title,
  hint,
  action,
}: {
  title: string
  hint?: string
  action?: ReactNode
}) {
  return (
    <div className="flex flex-col items-center gap-2 p-10 text-center">
      <p className="m-0 text-sm font-medium">{title}</p>
      {hint ? <p className="sbx-muted m-0 text-sm">{hint}</p> : null}
      {action}
    </div>
  )
}

/** Карточка ошибки из трёх частей (12.13): что случилось, почему, что сделать */
export function ErrorCard({ error }: { error: ErrorBody }) {
  const { t, i18n } = useTranslation('operations')
  const details = error.details ?? []
  const hints = error.hints ?? []
  return (
    <div className="sbx-surface p-4" role="alert">
      <p className="m-0 mb-2 text-sm font-semibold">
        {t('detail.errorWhatHappened')}
      </p>
      <p className="m-0 mb-3 text-sm">
        {messageText(i18n, { code: error.code, params: error.params })}
      </p>
      {details.length > 0 ? (
        <>
          <p className="sbx-muted m-0 mb-1 text-sm font-semibold">
            {t('detail.errorWhy')}
          </p>
          <ul className="m-0 mb-3 list-disc pl-5 text-sm">
            {details.map((detail, index) => (
              <li key={index}>
                {messageText(i18n, {
                  code: detail.code,
                  params: {
                    ...(detail.file !== undefined && detail.file !== null
                      ? { file: detail.file }
                      : {}),
                    ...(detail.line !== undefined && detail.line !== null
                      ? { line: detail.line }
                      : {}),
                    ...(detail.column !== undefined && detail.column !== null
                      ? { column: detail.column }
                      : {}),
                    ...detail.params,
                  },
                })}
                {detail.hint ? (
                  <span className="sbx-subtle">
                    {' '}
                    — {hintText(i18n, detail.hint)}
                  </span>
                ) : null}
              </li>
            ))}
          </ul>
        </>
      ) : null}
      {hints.length > 0 ? (
        <>
          <p className="sbx-muted m-0 mb-1 text-sm font-semibold">
            {t('detail.errorWhatToDo')}
          </p>
          <ul className="m-0 list-disc pl-5 text-sm">
            {hints.map((hint) => (
              <li key={hint}>{hintText(i18n, hint)}</li>
            ))}
          </ul>
        </>
      ) : null}
    </div>
  )
}

/** Ошибка загрузки данных с кодом из ErrorBody и кнопкой повтора */
export function ErrorState({
  error,
  retry,
}: {
  error: unknown
  retry?: () => void
}) {
  const { t } = useTranslation('shell')
  const code = error instanceof ApiError ? error.body.code : null
  return (
    <div role="alert" className="flex flex-col items-start gap-2 p-4">
      <p className="m-0 text-sm font-medium">{t('states.loadError')}</p>
      {code ? (
        <p className="sbx-mono sbx-muted m-0 text-xs">
          {t('states.errorCode', { code })}
        </p>
      ) : null}
      {retry ? (
        <Button variant="secondary" size="sm" onClick={retry}>
          {t('states.retry')}
        </Button>
      ) : null}
    </div>
  )
}

/** Состояние «Нет входа» (auth.required) */
export function NotAuthorizedState({ code }: { code: string }) {
  const { t } = useTranslation('shell')
  return (
    <div className="flex flex-col items-center justify-center gap-3 p-12 text-center">
      <h1 className="m-0 text-xl font-semibold">{t('states.notAuthorized')}</h1>
      <p className="sbx-muted m-0 max-w-md text-sm">
        {t('states.notAuthorizedHint')}
      </p>
      <p className="sbx-mono sbx-subtle m-0 text-xs">
        {t('states.errorCode', { code })}
      </p>
    </div>
  )
}

/** Баннер «Ядро перезапускается» при разрыве соединения */
export function ConnectionLostBanner() {
  const { t } = useTranslation('shell')
  const lost = useIsConnectionLost()
  if (!lost) return null
  return (
    <div className="sbx-banner" data-tone="warning" role="status">
      <span>{t('states.connectionLost')}</span>
      <span className="sbx-muted">{t('states.connectionLostHint')}</span>
    </div>
  )
}

/** Заглушка раздела без готового экрана */
export function PlaceholderSection({ title }: { title: string }) {
  const { t } = useTranslation('shell')
  return (
    <div className="flex flex-col items-center justify-center gap-2 p-12 text-center">
      <h1 className="m-0 text-xl font-semibold">{title}</h1>
      <p className="sbx-muted m-0 text-sm">{t('states.placeholder')}</p>
      <p className="sbx-subtle m-0 text-sm">{t('states.placeholderHint')}</p>
    </div>
  )
}

/** «sbx не найден»: ограниченный режим (FR-GEN-10); действие — по месту */
export function SbxMissingState({ action }: { action?: ReactNode }) {
  const { t } = useTranslation('shell')
  return (
    <Banner
      icon={CircleAlert}
      title={t('states.sbxMissing')}
      description={t('states.sbxMissingHint')}
      action={action}
    />
  )
}

/** Метка демо-режима: без настоящего sbx (10.12) */
export function DemoMark() {
  const { t } = useTranslation('shell')
  return (
    <StatusBadge tone="warning" variant="pill">
      {t('demo')}
    </StatusBadge>
  )
}
