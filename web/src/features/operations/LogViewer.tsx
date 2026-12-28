// Просмотр журнала (T-1.7.6, FR-OPS-02, NFR-PERF-05): виртуализация на
// TanStack Virtual — 100 тысяч строк без задержки; фильтр по тексту; пауза
// с накоплением и счётчиком «+N новых»; автопрокрутка прижата ко дну, пока
// пользователь не прокрутил вверх; скачивание файла журнала. Строки —
// моноширинно с табличными цифрами; ошибки и предупреждения — цветами
// --danger и --warning. Живая область — только для последней строки (12.12).

import { useEffect, useMemo, useRef, useState } from 'react'
import { useVirtualizer } from '@tanstack/react-virtual'
import { useTranslation } from 'react-i18next'
import { ArrowDownToLine, Download, Pause, Play } from 'lucide-react'

import { formatTime } from '@/shared/lib/format'
import { useLocale } from '@/shared/lib/language'
import { ErrorState, LoadingState } from '@/features/shell/states'

import { LogDownloadError } from './LogDownloadError'
import { downloadOperationLog, type LogDownloadFailure } from './log-download'
import { useOperationLog } from './use-operation-log'

const ROW_HEIGHT = 22
const BOTTOM_SLACK_PX = 8

export function LogViewer({
  operationId,
  height = 480,
}: {
  operationId: string
  /** Высота области прокрутки, px */
  height?: number
}) {
  const { t } = useTranslation('operations')
  const locale = useLocale()
  const log = useOperationLog(operationId)

  const [filter, setFilter] = useState('')
  const [atBottom, setAtBottom] = useState(true)
  const [downloadBusy, setDownloadBusy] = useState(false)
  const [downloadError, setDownloadError] = useState<LogDownloadFailure | null>(
    null,
  )

  const needle = filter.trim().toLowerCase()
  const visible = useMemo(
    () =>
      needle === ''
        ? log.lines
        : log.lines.filter((line) => line.text.toLowerCase().includes(needle)),
    [log.lines, needle],
  )

  const scrollRef = useRef<HTMLDivElement>(null)
  const virtualizer = useVirtualizer({
    count: visible.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => ROW_HEIGHT,
    overscan: 12,
  })

  // Автопрокрутка прижата ко дну, пока пользователь не прокрутил вверх
  useEffect(() => {
    if (!atBottom || log.paused) return
    const element = scrollRef.current
    if (!element) return
    element.scrollTop = element.scrollHeight
  }, [visible.length, atBottom, log.paused])

  const handleScroll = () => {
    const element = scrollRef.current
    if (!element) return
    const bottom =
      element.scrollTop + element.clientHeight >=
      element.scrollHeight - BOTTOM_SLACK_PX
    setAtBottom(bottom)
  }

  const scrollToEnd = () => {
    const element = scrollRef.current
    if (!element) return
    element.scrollTop = element.scrollHeight
    setAtBottom(true)
  }

  const resume = () => {
    log.setPaused(false)
    setAtBottom(true)
  }

  const download = async () => {
    setDownloadBusy(true)
    setDownloadError(null)
    const failure = await downloadOperationLog(operationId)
    setDownloadError(failure)
    setDownloadBusy(false)
  }

  const lastLine = visible.at(-1)
  const isEmpty = !log.loading && log.lines.length === 0 && log.endReached

  return (
    <section className="sbx-log-viewer" aria-label={t('log.regionLabel')}>
      <div className="sbx-log-toolbar">
        <input
          type="search"
          className="sbx-log-input"
          value={filter}
          onChange={(event) => setFilter(event.target.value)}
          placeholder={t('log.filter')}
          aria-label={t('log.filterAria')}
        />
        <button
          type="button"
          className="sbx-btn"
          onClick={() => (log.paused ? resume() : log.setPaused(true))}
          aria-pressed={log.paused}
        >
          {log.paused ? (
            <Play size={14} aria-hidden="true" />
          ) : (
            <Pause size={14} aria-hidden="true" />
          )}
          {log.paused ? t('log.resume') : t('log.pause')}
        </button>
        {log.paused && log.pending > 0 ? (
          <span className="sbx-chip" data-tone="accent">
            {t('log.newLines', { count: log.pending })}
          </span>
        ) : null}
        <button
          type="button"
          className="sbx-btn"
          onClick={() => void download()}
          disabled={downloadBusy}
        >
          <Download size={14} aria-hidden="true" />
          {t('log.download')}
        </button>
        <span className="sbx-mono sbx-subtle text-xs">
          {t('log.linesCount', { count: visible.length })}
        </span>
      </div>

      {downloadError !== null ? (
        <LogDownloadError failure={downloadError} />
      ) : null}

      {log.loading ? <LoadingState label={t('log.loading')} /> : null}
      {log.error !== null ? (
        <ErrorState error={log.error} retry={() => void log.refill()} />
      ) : null}
      {isEmpty ? (
        <p className="sbx-muted m-0 p-4 text-sm">{t('log.empty')}</p>
      ) : null}

      {/* Область прокрутки: имя региона даёт внешний section (12.12) */}
      {!log.loading ? (
        <div
          ref={scrollRef}
          className="sbx-log-scroll"
          style={{ height }}
          onScroll={handleScroll}
          tabIndex={0}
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
                  key={line.line}
                  className="sbx-log-row"
                  data-level={line.level}
                  data-log-row="true"
                  style={{
                    height: virtualItem.size,
                    transform: `translateY(${virtualItem.start}px)`,
                  }}
                >
                  <span className="sbx-log-line-no">{line.line}</span>
                  <span className="sbx-log-ts">
                    {formatTime(new Date(line.ts), {
                      lang: locale,
                      seconds: true,
                    })}
                  </span>
                  <span className="sbx-log-text">{line.text}</span>
                </div>
              )
            })}
          </div>
          {!atBottom ? (
            <button
              type="button"
              className="sbx-btn sbx-log-end"
              onClick={scrollToEnd}
            >
              <ArrowDownToLine size={14} aria-hidden="true" />
              {t('log.toEnd')}
            </button>
          ) : null}
        </div>
      ) : null}

      {/* Диктору читается только последняя строка, не весь поток (12.12) */}
      <div aria-live="polite" className="sr-only">
        {lastLine ? `${lastLine.line} ${lastLine.text}` : ''}
      </div>
    </section>
  )
}
