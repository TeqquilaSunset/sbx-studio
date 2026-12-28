// Экран журнала демона (SC-19, T-2.1.12, FR-DIA-03): хвост с фильтром по
// тексту (подстрока без учёта регистра, задержка 150 мс) и песочнице,
// пауза с буфером, автопрокрутка, очистка, виртуализация на TanStack Virtual.
// Фильтрация — в useMemo по отложенным значениям, чтобы 100 тысяч строк
// оставались отзывчивыми. Состояния по 6.7: скелет, карточка ошибки с
// повтором, отдельное состояние без sbx, пустой результат фильтра.

import { useDeferredValue, useEffect, useMemo, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { Link } from '@tanstack/react-router'
import { useVirtualizer } from '@tanstack/react-virtual'
import { useTranslation } from 'react-i18next'
import { ArrowDownToLine, Pause, Play, RefreshCw, Trash2 } from 'lucide-react'

import { ApiError } from '@/shared/api'
import type { DaemonLogLine } from '@/shared/api/contracts'
import { formatNumber } from '@/shared/lib/format'
import { useLocale } from '@/shared/lib/language'
import { Button } from '@/shared/ui/button'
import { EmptyState, EmptyStateAction } from '@/shared/ui/empty-state'
import { ErrorCard } from '@/shared/ui/error-card'
import { Input } from '@/shared/ui/input'
import { Select } from '@/shared/ui/select'
import { Switch } from '@/shared/ui/switch'
import { LoadingState } from '@/features/shell/states'

import {
  ALL_SANDBOXES,
  sandboxNamesInLine,
  splitHighlight,
} from './daemon-log-filter'
import { useDaemonLog } from './use-daemon-log'

const ROW_HEIGHT = 22
const FILTER_DEBOUNCE_MS = 150
/** Порог «у низа журнала»: прокрутка вверх дальше выключает автопрокрутку */
const AUTO_SCROLL_THRESHOLD_PX = 40

/** Отложенное значение строкового фильтра */
function useDebouncedValue(value: string, delayMs: number): string {
  const [debounced, setDebounced] = useState(value)
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), delayMs)
    return () => clearTimeout(timer)
  }, [value, delayMs])
  return debounced
}

/** Текст строки с подсветкой найденной подстроки */
function HighlightedText({
  text,
  needle,
}: {
  text: string
  needle: string
}): ReactNode {
  if (needle === '') return text
  return splitHighlight(text, needle).map((part, index) =>
    part.match ? (
      <mark
        key={index}
        className="rounded-xs bg-warning-bg text-fg"
        data-highlight="true"
      >
        {part.text}
      </mark>
    ) : (
      <span key={index}>{part.text}</span>
    ),
  )
}

/** Ошибка запроса: карточка из трёх частей; без sbx — ссылка на «Доктора» */
function DaemonLogError({
  error,
  retry,
}: {
  error: unknown
  retry: () => void
}) {
  const { t } = useTranslation('diagnostics')
  const code = error instanceof ApiError ? error.body.code : null
  if (code === 'daemon_logs.unavailable') {
    return (
      <div className="flex flex-col items-start gap-3">
        <ErrorCard
          title={t('daemonLog.unavailableTitle')}
          what={
            <>
              {t('daemon_logs.unavailable')}
              {code ? (
                <>
                  {' '}
                  <code className="rounded-xs bg-surface-2 px-1 font-mono text-base">
                    {code}
                  </code>
                </>
              ) : null}
            </>
          }
          why={t('daemonLog.unavailableWhy')}
          whatToDo={t('daemonLog.unavailableWhatToDo')}
        />
        <Button asChild variant="secondary" size="sm">
          <Link to="/diagnostics">{t('daemonLog.openDoctor')}</Link>
        </Button>
      </div>
    )
  }
  return (
    <div className="flex flex-col items-start gap-3">
      <ErrorCard
        title={t('daemonLog.errorTitle')}
        what={
          <>
            {t('daemonLog.errorWhat')}
            {code ? (
              <>
                {' '}
                <code className="rounded-xs bg-surface-2 px-1 font-mono text-base">
                  {code}
                </code>
              </>
            ) : null}
          </>
        }
        why={t('daemonLog.errorWhy')}
        whatToDo={t('daemonLog.errorWhatToDo')}
      />
      <Button variant="secondary" size="sm" onClick={retry}>
        <RefreshCw aria-hidden />
        {t('daemonLog.retry')}
      </Button>
    </div>
  )
}

export function DaemonLogViewer({ height = 480 }: { height?: number }) {
  const { t } = useTranslation('diagnostics')
  const locale = useLocale()
  const log = useDaemonLog()

  const [textFilter, setTextFilter] = useState('')
  const [sandboxFilter, setSandboxFilter] = useState<string>(ALL_SANDBOXES)
  const debouncedText = useDebouncedValue(textFilter, FILTER_DEBOUNCE_MS)
  const deferredText = useDeferredValue(debouncedText)
  const deferredSandbox = useDeferredValue(sandboxFilter)
  const needle = useMemo(
    () => deferredText.trim().toLowerCase(),
    [deferredText],
  )

  // Имена песочниц — из загруженных строк (живой JSON-формат sandboxd).
  // Новые строки приходят каждые 200 мс: уже разобранные не пересчитываются,
  // к прежним именам добавляются имена только из хвоста списка
  const sandboxCacheRef = useRef<{
    lines: DaemonLogLine[]
    count: number
    names: string[]
  } | null>(null)
  const sandboxNames = useMemo(() => {
    const lines = log.lines
    const cache = sandboxCacheRef.current
    if (cache !== null && cache.lines === lines) return cache.names
    let names = new Set<string>()
    let start = 0
    if (
      cache !== null &&
      cache.count > 0 &&
      lines.length >= cache.count &&
      lines[cache.count - 1] === cache.lines[cache.count - 1]
    ) {
      names = new Set(cache.names)
      start = cache.count
    }
    for (let index = start; index < lines.length; index += 1) {
      const line = lines[index]
      if (!line) continue
      for (const name of sandboxNamesInLine(line.text)) names.add(name)
    }
    const sorted = [...names].sort((a, b) => a.localeCompare(b))
    sandboxCacheRef.current = { lines, count: lines.length, names: sorted }
    return sorted
  }, [log.lines])
  useEffect(() => {
    if (
      sandboxFilter !== ALL_SANDBOXES &&
      !sandboxNames.includes(sandboxFilter)
    ) {
      setSandboxFilter(ALL_SANDBOXES)
    }
  }, [sandboxFilter, sandboxNames])

  // Точное совпадение имени песочницы: alpha не должна захватывать alpha-2
  const sandboxMatcher = useMemo(() => {
    if (deferredSandbox === ALL_SANDBOXES) return null
    const escaped = deferredSandbox.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    return new RegExp(`(^|[^A-Za-z0-9._-])${escaped}($|[^A-Za-z0-9._-])`)
  }, [deferredSandbox])

  const visible = useMemo(() => {
    if (needle === '' && sandboxMatcher === null) return log.lines
    return log.lines.filter((line: DaemonLogLine) => {
      if (sandboxMatcher) {
        if (
          !line.text.includes(deferredSandbox) ||
          !sandboxMatcher.test(line.text)
        ) {
          return false
        }
      }
      return needle === '' || line.text.toLowerCase().includes(needle)
    })
  }, [log.lines, needle, deferredSandbox, sandboxMatcher])

  const [atBottom, setAtBottom] = useState(true)
  const scrollRef = useRef<HTMLDivElement>(null)
  const virtualizer = useVirtualizer({
    count: visible.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => ROW_HEIGHT,
    overscan: 8,
  })

  // Автопрокрутка прижата ко дну, пока флаг включён, журнал не на паузе и
  // пользователь сам не прокрутил вверх (порог — «у низа журнала»)
  const visibleCount = visible.length
  const lastVisibleNumber = visible.at(-1)?.n
  useEffect(() => {
    if (!log.autoScroll || log.paused || !atBottom) return
    const element = scrollRef.current
    if (!element) return
    element.scrollTop = element.scrollHeight
  }, [
    visibleCount,
    lastVisibleNumber,
    log.autoScroll,
    log.paused,
    atBottom,
    needle,
    deferredSandbox,
  ])

  const handleScroll = () => {
    const element = scrollRef.current
    if (!element) return
    const distance =
      element.scrollHeight - element.scrollTop - element.clientHeight
    setAtBottom(distance <= AUTO_SCROLL_THRESHOLD_PX)
  }

  const scrollToNewLines = () => {
    const element = scrollRef.current
    if (!element) return
    element.scrollTop = element.scrollHeight
    setAtBottom(true)
  }

  const total = formatNumber(log.lines.length, { lang: locale })
  const shown = formatNumber(visible.length, { lang: locale })
  const resetFilters = () => {
    setTextFilter('')
    setSandboxFilter(ALL_SANDBOXES)
    setAtBottom(true)
  }
  const hasFilter = needle !== '' || deferredSandbox !== ALL_SANDBOXES

  return (
    <section className="sbx-log-viewer" aria-label={t('daemonLog.regionLabel')}>
      {log.loading ? <LoadingState label={t('daemonLog.loading')} /> : null}
      {!log.loading && log.error !== null ? (
        <DaemonLogError error={log.error} retry={log.retry} />
      ) : null}

      {!log.loading && log.error === null ? (
        <>
          <div className="sbx-log-toolbar">
            <Input
              type="search"
              value={textFilter}
              onChange={(event) => {
                setTextFilter(event.target.value)
                setAtBottom(true)
              }}
              placeholder={t('daemonLog.filterPlaceholder')}
              aria-label={t('daemonLog.filterAria')}
              className="w-64 max-w-full"
            />
            <div className="w-44 max-w-full">
              <Select
                value={sandboxFilter}
                onChange={(event) => {
                  setSandboxFilter(event.target.value)
                  setAtBottom(true)
                }}
                aria-label={t('daemonLog.sandboxFilterAria')}
              >
                <option value={ALL_SANDBOXES}>
                  {t('daemonLog.allSandboxes')}
                </option>
                {sandboxNames.map((name) => (
                  <option key={name} value={name}>
                    {name}
                  </option>
                ))}
              </Select>
            </div>
            <Button
              variant="secondary"
              size="sm"
              onClick={() => (log.paused ? log.resume() : log.pause())}
              aria-pressed={log.paused}
              data-testid="daemon-log-pause"
            >
              {log.paused ? <Play aria-hidden /> : <Pause aria-hidden />}
              {log.paused ? t('daemonLog.resume') : t('daemonLog.pause')}
            </Button>
            {log.paused && log.pending > 0 ? (
              <span
                className="sbx-chip"
                data-tone="accent"
                data-testid="daemon-log-pending"
              >
                {t('daemonLog.newLines', {
                  count: formatNumber(log.pending, { lang: locale }),
                })}
              </span>
            ) : null}
            <Switch
              label={t('daemonLog.autoScroll')}
              checked={log.autoScroll}
              onCheckedChange={log.setAutoScroll}
            />
            <Button
              variant="secondary"
              size="sm"
              onClick={log.clear}
              disabled={log.lines.length === 0}
            >
              <Trash2 aria-hidden />
              {t('daemonLog.clear')}
            </Button>
            <span
              className="sbx-mono sbx-subtle text-sm"
              data-testid="daemon-log-count"
            >
              {t('daemonLog.shownOf', { shown, total })}
            </span>
          </div>

          {visible.length === 0 ? (
            hasFilter ? (
              <EmptyState
                title={t('daemonLog.filterEmpty')}
                description={t('daemonLog.filterEmptyHint')}
                action={
                  <EmptyStateAction onClick={resetFilters}>
                    {t('daemonLog.resetFilter')}
                  </EmptyStateAction>
                }
              />
            ) : (
              <EmptyState
                title={t('daemonLog.empty')}
                description={t('daemonLog.emptyHint')}
              />
            )
          ) : (
            <div
              ref={scrollRef}
              className="sbx-log-scroll"
              style={{ height }}
              tabIndex={0}
              onScroll={handleScroll}
            >
              <div
                className="sbx-log-rows"
                style={{ height: virtualizer.getTotalSize() }}
              >
                {virtualizer.getVirtualItems().map((virtualItem) => {
                  const line = visible[virtualItem.index]
                  if (!line) return null
                  return (
                    <div
                      key={line.n}
                      className="sbx-log-row"
                      data-log-row="true"
                      data-line-no={line.n}
                      style={{
                        height: virtualItem.size,
                        transform: `translateY(${virtualItem.start}px)`,
                      }}
                    >
                      <span className="sbx-log-line-no">
                        {formatNumber(line.n, { lang: locale })}
                      </span>
                      <span className="sbx-log-text">
                        <HighlightedText text={line.text} needle={needle} />
                      </span>
                    </div>
                  )
                })}
              </div>
              {!atBottom ? (
                <Button
                  variant="secondary"
                  size="sm"
                  className="sbx-log-end"
                  onClick={scrollToNewLines}
                >
                  <ArrowDownToLine aria-hidden />
                  {t('daemonLog.toNewLines')}
                </Button>
              ) : null}
            </div>
          )}
        </>
      ) : null}
    </section>
  )
}
