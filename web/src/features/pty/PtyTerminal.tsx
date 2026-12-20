// Встроенный терминал песочницы (T-3.3.4, FR-SBX-08, 10.60): xterm с
// DOM-рендером и FitAddon, вывод и ввод через WebSocket домена pty. Грузится
// лениво (React.lazy + Suspense), чтобы xterm не попадал в основной пакет.
// Переподключение при обрыве или закрытии 1013 — до 5 попыток с паузой
// 500 мс; перед повтором экран очищается (term.reset), при завершении сеанса
// переподключения нет.

import { useEffect, useRef } from 'react'
import { FitAddon } from '@xterm/addon-fit'
import { Terminal, type ITheme } from '@xterm/xterm'
import '@xterm/xterm/css/xterm.css'

import { api } from '@/shared/api'
import type { PtyAttachment, PtySessionKind } from '@/shared/api/contracts'

const RECONNECT_DELAY_MS = 500
const RECONNECT_MAX_ATTEMPTS = 5
const DEFAULT_FONT_FAMILY = 'monospace'

/** Состояние подключения терминала для вкладки */
export type PtyTerminalPhase =
  'connecting' | 'open' | 'reconnecting' | 'lost' | 'exited'

export interface PtyTerminalProps {
  /** Имя песочницы */
  sandbox: string
  /** Вид сеанса: агент, OpenCode или оболочка */
  session: PtySessionKind
  /** Идентификатор сеанса */
  sessionId: string
  /** Демо-сеанс без настоящего процесса */
  demo: boolean
  /** Название сеанса для диктора (aria-label) */
  label: string
  /** Процесс сеанса завершился; код выхода — или null */
  onEnded?: (code: number | null) => void
  /** Смена состояния подключения */
  onPhaseChange?: (phase: PtyTerminalPhase) => void
}

/** Гарнитура терминала — значение переменной темы, псевдоним для тестовой среды */
function readFontFamily(): string {
  if (typeof getComputedStyle !== 'function') return DEFAULT_FONT_FAMILY
  const value = getComputedStyle(document.documentElement)
    .getPropertyValue('--font-mono')
    .trim()
  return value !== '' ? value : DEFAULT_FONT_FAMILY
}

/** Тема терминала из переменных оформления контейнера (светлая и тёмная) */
function readTheme(element: HTMLElement): ITheme {
  if (typeof getComputedStyle !== 'function') return {}
  const styles = getComputedStyle(element)
  const background =
    styles.backgroundColor ||
    styles.getPropertyValue('--color-surface').trim() ||
    styles.getPropertyValue('--surface').trim()
  const foreground =
    styles.getPropertyValue('--fg').trim() ||
    styles.getPropertyValue('--color-fg').trim()
  const accent =
    styles.getPropertyValue('--accent-solid').trim() ||
    styles.getPropertyValue('--color-accent-solid').trim()
  const selection =
    styles.getPropertyValue('--surface-3').trim() ||
    styles.getPropertyValue('--color-surface-3').trim()
  return {
    background: background || undefined,
    foreground: foreground || undefined,
    cursor: accent || foreground || undefined,
    cursorAccent: background || undefined,
    selectionBackground: selection || undefined,
  }
}

export default function PtyTerminal({
  sandbox,
  session,
  sessionId,
  demo,
  label,
  onEnded,
  onPhaseChange,
}: PtyTerminalProps) {
  const containerRef = useRef<HTMLDivElement | null>(null)
  const hostRef = useRef<HTMLDivElement | null>(null)
  const termRef = useRef<Terminal | null>(null)
  const onEndedRef = useRef(onEnded)
  const onPhaseChangeRef = useRef(onPhaseChange)
  const labelRef = useRef(label)

  useEffect(() => {
    onEndedRef.current = onEnded
    onPhaseChangeRef.current = onPhaseChange
    labelRef.current = label
  })

  // Смена подписи для диктора без пересоздания терминала
  useEffect(() => {
    const textarea = termRef.current?.textarea
    if (textarea) textarea.setAttribute('aria-label', label)
  }, [label])

  useEffect(() => {
    const container = containerRef.current
    const host = hostRef.current
    if (!container || !host) return

    const notifyPhase = (next: PtyTerminalPhase) => {
      onPhaseChangeRef.current?.(next)
    }

    const term = new Terminal({
      cursorBlink: true,
      scrollback: 10_000,
      fontFamily: readFontFamily(),
      fontSize: 13,
      theme: readTheme(container),
    })
    termRef.current = term
    const fitAddon = new FitAddon()
    term.loadAddon(fitAddon)
    term.open(host)
    term.textarea?.setAttribute('aria-label', labelRef.current)

    let disposed = false
    let exited = false
    let fatal = false
    let ready = false
    let attempt = 0
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null
    let attachment: PtyAttachment | null = null

    term.onData((data) => {
      attachment?.sendInput(data)
    })

    // Ctrl+C при непустом выделении копирует его; иначе xterm сам шлёт \x03.
    // Ctrl+V обрабатывает xterm (стандартная вставка по событию paste).
    term.attachCustomKeyEventHandler((event) => {
      if (event.type !== 'keydown') return true
      if (!event.ctrlKey || event.altKey || event.metaKey) return true
      if (event.key.toLowerCase() !== 'c') return true
      const selection = term.getSelection()
      if (selection === '') return true
      const clipboard = navigator.clipboard
      if (clipboard) {
        void clipboard
          .writeText(selection)
          .then(() => term.clearSelection())
          .catch(() => undefined)
      }
      event.preventDefault()
      return false
    })

    const fitAndResize = () => {
      if (disposed) return
      try {
        fitAddon.fit()
      } catch {
        // контейнер ещё без размера — подгонка повторится по ResizeObserver
        return
      }
      if (ready && attachment !== null) {
        attachment.resize(term.rows, term.cols)
      }
    }

    const observer =
      typeof ResizeObserver === 'undefined'
        ? null
        : new ResizeObserver(() => fitAndResize())
    observer?.observe(container)

    const scheduleReconnect = () => {
      if (disposed || exited) return
      if (fatal || attempt >= RECONNECT_MAX_ATTEMPTS) {
        notifyPhase('lost')
        return
      }
      attempt += 1
      notifyPhase('reconnecting')
      reconnectTimer = setTimeout(() => {
        reconnectTimer = null
        if (disposed || exited) return
        ready = false
        term.reset()
        connect()
      }, RECONNECT_DELAY_MS)
    }

    const connect = () => {
      if (disposed || exited) return
      notifyPhase(attempt === 0 ? 'connecting' : 'reconnecting')
      attachment = api.attach(sessionId, {
        onReady() {
          if (disposed) return
          ready = true
          attempt = 0
          notifyPhase('open')
          fitAndResize()
        },
        onOutput(data) {
          if (disposed) return
          term.write(data)
        },
        onExit(code) {
          if (disposed) return
          exited = true
          ready = false
          notifyPhase('exited')
          onEndedRef.current?.(code)
        },
        onStateChange(state) {
          if (disposed || exited) return
          if (state === 'closed') {
            attachment = null
            scheduleReconnect()
          }
        },
        onError() {
          // Ошибка протокола (сеанса нет): повтор не поможет
          fatal = true
        },
      })
    }

    connect()

    return () => {
      disposed = true
      if (reconnectTimer !== null) clearTimeout(reconnectTimer)
      observer?.disconnect()
      const current = attachment
      attachment = null
      current?.close()
      term.dispose()
      termRef.current = null
    }
  }, [sessionId])

  return (
    <div
      ref={containerRef}
      data-testid="sandbox-terminal"
      data-sandbox={sandbox}
      data-session={session}
      data-demo={demo ? 'true' : 'false'}
      role="region"
      aria-label={label}
      className="h-full min-h-[320px] w-full overflow-hidden rounded-xs border border-border bg-surface"
    >
      <div ref={hostRef} className="h-full w-full" />
    </div>
  )
}
