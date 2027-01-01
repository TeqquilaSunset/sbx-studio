// Виджет входа в Docker (FR-ONB-04, T-2.1.5): моноширинный вывод с
// автопрокруткой, ввод с клавиатуры (автофокус), ссылка на страницу входа
// в новой вкладке, «Отменить» и «Повторить»; статусы по 6.7, тексты по 6.8.

import { useEffect, useRef, useState, type KeyboardEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { ExternalLink, RotateCcw, Square, Terminal } from 'lucide-react'

import { messageText } from '@/features/shell/message-text'
import { LoadingState } from '@/features/shell/states'
import type { LoginStatus } from '@/shared/api/contracts'
import { cn } from '@/shared/lib/cn'
import { Button, buttonVariants } from '@/shared/ui/button'
import { StatusBadge, type StatusTone } from '@/shared/ui/status-badge'

import {
  isTerminalLoginStatus,
  useLoginSession,
  type LoginSessionController,
} from './use-login-session'

const STATUS_TONE: Record<LoginStatus, StatusTone> = {
  pending: 'running',
  authenticated: 'success',
  failed: 'danger',
  expired: 'warning',
  cancelled: 'neutral',
}

const TERMINAL_ROWS_FALLBACK = 24
const CHAR_WIDTH = 8
const LINE_HEIGHT = 18

export interface LoginTerminalViewProps {
  login: LoginSessionController
  /** Смена статуса сессии: вход выполнен или сессия завершилась иначе */
  onStatusChange?: (status: LoginStatus | null) => void
}

/** Виджет терминала с переданным контроллером сессии (для оверлея входа) */
export function LoginTerminalView({
  login,
  onStatusChange,
}: LoginTerminalViewProps) {
  const { t, i18n } = useTranslation('login')
  const [draft, setDraft] = useState('')

  const inputRef = useRef<HTMLInputElement>(null)
  const scrollRef = useRef<HTMLDivElement>(null)
  const lastSizeRef = useRef<{ cols: number; rows: number } | null>(null)

  const status = login.session?.status ?? null

  // Мастер первого запуска узнаёт о завершении входа по смене статуса.
  // Свежий колбэк хранится в ссылке: новый рендер родителя не должен
  // повторно уведомлять о том же статусе и запускать обновления по кругу.
  const onStatusChangeRef = useRef(onStatusChange)
  useEffect(() => {
    onStatusChangeRef.current = onStatusChange
  })
  const notifiedStatusRef = useRef<LoginStatus | null | undefined>(undefined)
  useEffect(() => {
    if (notifiedStatusRef.current === status) return
    notifiedStatusRef.current = status
    onStatusChangeRef.current?.(status)
  }, [status])
  const pending = status === 'pending'
  const authUrl = login.session?.authUrl ?? null
  const canRetry =
    status !== null &&
    status !== 'pending' &&
    isTerminalLoginStatus(status) &&
    status !== 'authenticated'

  // Автофокус ввода, пока сессия ждёт подтверждения.
  useEffect(() => {
    if (pending) inputRef.current?.focus()
  }, [pending])

  // Автопрокрутка вывода ко дну при новых строках.
  useEffect(() => {
    const element = scrollRef.current
    if (element) element.scrollTop = element.scrollHeight
  }, [login.output, login.lines.length])

  // Размер терминала — по размеру области вывода; ядро получает его после опроса.
  const resize = login.resize
  useEffect(() => {
    if (!pending) return
    const element = scrollRef.current
    if (!element) return
    const measure = () => {
      if (element.clientWidth <= 0 || element.clientHeight <= 0) return
      const cols = Math.max(20, Math.floor(element.clientWidth / CHAR_WIDTH))
      const rows = Math.max(
        4,
        Math.floor(element.clientHeight / LINE_HEIGHT) ||
          TERMINAL_ROWS_FALLBACK,
      )
      const last = lastSizeRef.current
      if (last && last.cols === cols && last.rows === rows) return
      lastSizeRef.current = { cols, rows }
      void resize(cols, rows)
    }
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [pending, resize])

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (!pending) return
    if (event.ctrlKey && event.key.toLowerCase() === 'c') {
      event.preventDefault()
      void login.sendInput('\u0003')
      return
    }
    if (event.key === 'Enter') {
      event.preventDefault()
      const value = draft
      setDraft('')
      // Строку завершает ядро (CR); пустой Enter — просто перевод строки.
      void login.sendInput(value === '' ? '\r' : value)
    }
  }

  const statusLabel = status === null ? t('status.none') : t(`status.${status}`)
  const tone: StatusTone = status === null ? 'neutral' : STATUS_TONE[status]

  return (
    <section className="flex flex-col gap-4" aria-label={t('widgetLabel')}>
      {login.loading ? <LoadingState label={t('title')} /> : null}

      {!login.loading ? (
        <>
          <div className="flex flex-wrap items-center gap-3">
            <StatusBadge tone={tone} variant="pill">
              {statusLabel}
            </StatusBadge>
            {login.session ? (
              <span className="sbx-mono sbx-subtle text-xs">
                {login.session.id}
              </span>
            ) : null}
            {authUrl ? (
              <a
                href={authUrl}
                target="_blank"
                rel="noopener noreferrer"
                className={cn(
                  buttonVariants({ variant: 'primary', size: 'sm' }),
                )}
              >
                <ExternalLink size={14} aria-hidden="true" />
                {t('actions.openAuthPage')}
              </a>
            ) : null}
            <div className="ml-auto flex items-center gap-2">
              {status === null ? (
                <Button
                  variant="primary"
                  size="sm"
                  loading={login.action === 'starting'}
                  disabled={login.busy}
                  onClick={() => void login.start()}
                >
                  {t('actions.start')}
                </Button>
              ) : null}
              {pending ? (
                <Button
                  variant="destructive"
                  size="sm"
                  loading={login.action === 'cancelling'}
                  disabled={login.busy}
                  onClick={() => void login.cancel()}
                >
                  <Square size={14} aria-hidden="true" />
                  {t('actions.cancel')}
                </Button>
              ) : null}
              {canRetry ? (
                <Button
                  variant="primary"
                  size="sm"
                  loading={login.action === 'starting'}
                  disabled={login.busy}
                  onClick={() => void login.start()}
                >
                  <RotateCcw size={14} aria-hidden="true" />
                  {t('actions.retry')}
                </Button>
              ) : null}
            </div>
          </div>

          {status === null ? (
            <p className="sbx-muted m-0 max-w-2xl text-sm">{t('intro')}</p>
          ) : null}

          {login.error ? (
            <div
              role="alert"
              className="rounded-sm border border-danger bg-surface px-4 py-3"
            >
              <p className="m-0 mb-1 text-sm font-medium text-danger">
                {t('error.title')}
              </p>
              <p className="m-0 text-sm">
                {messageText(i18n, {
                  code: login.error.code,
                  params: login.error.params,
                })}
              </p>
            </div>
          ) : null}

          {login.session ? (
            <div
              ref={scrollRef}
              role="log"
              aria-label={t('terminal.label')}
              tabIndex={0}
              className="sbx-mono h-80 overflow-auto rounded-sm border border-border bg-surface-2 p-3 text-sm leading-[18px]"
              onClick={() => inputRef.current?.focus()}
            >
              {login.lines.length === 0 ? (
                <p className="sbx-muted m-0">
                  <Terminal
                    size={14}
                    aria-hidden="true"
                    className="mr-1 inline"
                  />
                  {pending ? t('terminal.waiting') : t('terminal.empty')}
                </p>
              ) : (
                login.lines.map((line, index) => (
                  <div key={index} className="whitespace-pre-wrap">
                    {line === '' ? '\u00a0' : line}
                  </div>
                ))
              )}
            </div>
          ) : null}

          {login.session ? (
            <div className="flex items-center gap-2">
              <input
                ref={inputRef}
                type="text"
                value={draft}
                onChange={(event) => setDraft(event.target.value)}
                onKeyDown={onKeyDown}
                disabled={!pending}
                autoFocus
                aria-label={t('terminal.inputLabel')}
                placeholder={t('terminal.inputPlaceholder')}
                className="sbx-mono h-8 w-full rounded-xs border border-border bg-surface px-2 text-sm text-fg placeholder:text-fg-subtle disabled:opacity-60"
              />
            </div>
          ) : null}
        </>
      ) : null}
    </section>
  )
}

export interface LoginTerminalProps {
  /** Смена статуса сессии: вход выполнен или сессия завершилась иначе */
  onStatusChange?: (status: LoginStatus | null) => void
}

/** Виджет входа со своей сессией: страница «Вход» и шаг мастера */
export function LoginTerminal({ onStatusChange }: LoginTerminalProps = {}) {
  const login = useLoginSession()
  return <LoginTerminalView login={login} onStatusChange={onStatusChange} />
}
