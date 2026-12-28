// Общие состояния интерфейса (6.7): загрузка со скелетом, пусто с
// подсказкой и действием, нет входа, «ядро перезапускается», ошибка.

import { type ReactNode, useEffect } from 'react'
import { useNavigate, useRouterState } from '@tanstack/react-router'
import { useTranslation } from 'react-i18next'

import { useIsConnectionLost } from '@/shared/api/bridge-context'
import { useUpdateSettings } from '@/shared/api/queries'
import { SaveErrorCard } from '@/features/settings/SaveErrorCard'
import { hintText, messageText } from './message-text'
import { useDelayedFlag } from '@/shared/lib/use-delayed-flag'
import { ApiError } from '@/shared/api/client'
import type { ErrorBody } from '@/shared/api/contracts'
import { Button } from '@/shared/ui/button'
import { ErrorCard as SharedErrorCard } from '@/shared/ui/error-card'
import { hiddenInSimpleMode, useSimpleInterface } from './interface-mode'
import { setTrailSuppressed } from './trail-state'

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

/** Действие карточки ошибки: ссылка или кнопка на журнал операции */
export interface ErrorCardLogLink {
  label?: ReactNode
  href?: string
  onClick?: () => void
}

/** Карточка ошибки из трёх частей (12.13): что случилось, почему, что сделать */
export function ErrorCard({
  error,
  logLink,
}: {
  error: ErrorBody
  logLink?: ErrorCardLogLink
}) {
  const { t, i18n } = useTranslation('operations')
  const details = error.details ?? []
  const hints = error.hints ?? []
  const exitCode = error.params?.exitCode
  const output = error.output ?? ''
  const recognized = details.length > 0 || hints.length > 0
  const logLabel = logLink?.label ?? t('detail.errorOpenLog')
  return (
    <div className="sbx-surface p-4" role="alert">
      <p className="m-0 mb-2 text-sm font-medium">
        {t('detail.errorWhatHappened')}
      </p>
      <p className="m-0 mb-3 text-sm">
        {messageText(i18n, { code: error.code, params: error.params })}
      </p>
      {exitCode !== undefined && exitCode !== null ? (
        <p className="sbx-mono m-0 mb-3 text-sm">
          {`${t('detail.errorExitCode')}: ${String(exitCode)}`}
        </p>
      ) : null}
      {output !== '' ? (
        <details className="mb-3 text-sm">
          <summary className="sbx-muted mb-1 cursor-pointer text-sm font-medium">
            {t('detail.errorOutput')}
          </summary>
          <pre className="sbx-mono m-0 max-h-64 overflow-auto rounded-xs border border-border bg-surface-2 p-2 font-mono text-xs break-words whitespace-pre-wrap">
            {output}
          </pre>
        </details>
      ) : null}
      {details.length > 0 ? (
        <>
          <p className="sbx-muted m-0 mb-1 text-sm font-medium">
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
          <p className="sbx-muted m-0 mb-1 text-sm font-medium">
            {t('detail.errorWhatToDo')}
          </p>
          <ul className="m-0 list-disc pl-5 text-sm">
            {hints.map((hint) => (
              <li key={hint}>{hintText(i18n, hint)}</li>
            ))}
          </ul>
        </>
      ) : null}
      {!recognized && logLink ? (
        <>
          <p className="sbx-muted m-0 mb-1 text-sm font-medium">
            {t('detail.errorWhatToDo')}
          </p>
          <p className="m-0 text-sm">
            {logLink.href ? (
              <a
                href={logLink.href}
                onClick={logLink.onClick}
                className="cursor-pointer underline underline-offset-2 hover:text-fg-muted"
              >
                {logLabel}
              </a>
            ) : (
              <button
                type="button"
                onClick={logLink.onClick}
                className="cursor-pointer underline underline-offset-2 hover:text-fg-muted"
              >
                {logLabel}
              </button>
            )}
          </p>
        </>
      ) : null}
    </div>
  )
}

/** Общее состояние «не найдено»: заголовок, техническая строка (имя или
 *  адрес), пояснение и действие возврата к списку */
export function NotFoundState({
  title,
  detail,
  hint,
  action,
}: {
  title: string
  detail?: string
  hint?: ReactNode
  action?: ReactNode
}) {
  const pathname = useRouterState({
    select: (state) => state.location.pathname,
  })
  // Хлебная крошка несуществующего объекта имя не показывает (T-3.13.106)
  useEffect(() => {
    setTrailSuppressed(pathname, true)
    return () => setTrailSuppressed(pathname, false)
  }, [pathname])
  return (
    <div className="flex flex-col items-center justify-center gap-3 p-12 text-center">
      <h1 className="m-0 text-xl font-medium tracking-[-0.01em]">{title}</h1>
      {detail ? (
        <p className="sbx-mono sbx-muted m-0 max-w-md text-sm break-all">
          {detail}
        </p>
      ) : null}
      {hint ? <p className="sbx-muted m-0 max-w-md text-sm">{hint}</p> : null}
      {action ? (
        <div className="mt-1 flex flex-wrap items-center justify-center gap-2">
          {action}
        </div>
      ) : null}
    </div>
  )
}

/** Неизвестный адрес (P2-32): «Страница не найдена» на языке интерфейса,
 *  путь, возврат на обзор; для адреса скрытого в упрощённом режиме раздела —
 *  подсказка перейти в полный интерфейс */
export function PageNotFoundState() {
  const { t } = useTranslation('shell')
  const navigate = useNavigate()
  const pathname = useRouterState({
    select: (state) => state.location.pathname,
  })
  const simple = useSimpleInterface()
  const update = useUpdateSettings()
  const hidden = simple && hiddenInSimpleMode(pathname)
  return (
    <div className="flex flex-col items-center gap-2">
      <NotFoundState
        title={t('notFound.title')}
        detail={pathname}
        hint={hidden ? t('notFound.hiddenHint') : t('notFound.hint')}
        action={
          <>
            <Button
              variant="primary"
              onClick={() => void navigate({ to: '/' })}
            >
              {t('notFound.toOverview')}
            </Button>
            {hidden ? (
              <Button
                variant="secondary"
                loading={update.isPending}
                onClick={() => update.mutate({ simpleInterface: false })}
              >
                {t('simpleMode.switchToFull')}
              </Button>
            ) : null}
          </>
        }
      />
      {update.error ? <SaveErrorCard error={update.error} /> : null}
    </div>
  )
}

/** Экран, где отрисовка страницы бросила исключение (граница ошибок
 *  маршрутизатора, P2-31): карточка с повтором и переходом в журнал операций;
 *  техническое сообщение — под раскрытием */
export function RenderErrorState({
  error,
  reset,
}: {
  error: unknown
  reset?: () => void
}) {
  const { t } = useTranslation('shell')
  const navigate = useNavigate()
  const message =
    error instanceof Error
      ? error.message
      : typeof error === 'string'
        ? error
        : ''
  return (
    <div className="flex flex-col gap-3 p-1">
      <SharedErrorCard
        title={t('states.renderErrorTitle')}
        what={t('states.renderErrorText')}
        why={
          message !== '' ? (
            <details className="text-sm">
              <summary className="sbx-muted cursor-pointer text-sm font-medium">
                {t('states.renderErrorDetails')}
              </summary>
              <pre className="sbx-mono m-0 mt-2 max-h-64 overflow-auto rounded-xs border border-border bg-surface-2 p-2 font-mono text-xs break-words whitespace-pre-wrap">
                {message}
              </pre>
            </details>
          ) : undefined
        }
      />
      <div className="flex flex-wrap gap-2">
        {reset ? (
          <Button variant="secondary" size="sm" onClick={reset}>
            {t('states.retry')}
          </Button>
        ) : null}
        <Button
          variant="secondary"
          size="sm"
          onClick={() => void navigate({ to: '/operations' })}
        >
          {t('states.openOperationsLog')}
        </Button>
      </div>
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

/** Состояние «Нет входа» (auth.required): пояснение, код и повторная проверка.
 * Вход — по адресу с билетом от команды запуска (10.4); повтор помогает, когда
 * сеанс появился в другом окне — cookie общая. */
export function NotAuthorizedState({
  code,
  retry,
}: {
  code: string
  retry?: () => void
}) {
  const { t } = useTranslation('shell')
  return (
    <div className="flex flex-col items-center justify-center gap-3 p-12 text-center">
      <h1 className="m-0 text-xl font-medium tracking-[-0.01em]">
        {t('states.notAuthorized')}
      </h1>
      <p className="sbx-muted m-0 max-w-md text-sm">
        {t('states.notAuthorizedHint')}
      </p>
      <p className="sbx-mono sbx-subtle m-0 text-xs">
        {t('states.errorCode', { code })}
      </p>
      {retry ? (
        <Button variant="secondary" size="sm" onClick={retry}>
          {t('states.notAuthorizedRetry')}
        </Button>
      ) : null}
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
      <h1 className="m-0 text-xl font-medium tracking-[-0.01em]">{title}</h1>
      <p className="sbx-muted m-0 text-sm">{t('states.placeholder')}</p>
      <p className="sbx-subtle m-0 text-sm">{t('states.placeholderHint')}</p>
    </div>
  )
}
