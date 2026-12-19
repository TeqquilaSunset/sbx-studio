// Блок «Скорость записи» на «Докторе» (T-3.6.3, FR-DIA-04): пробная
// запись в каталог состояния sbx — скорость, объём и время пробы,
// вердикт «Качается» (норма) или «Стоит» (проблема) цветом и текстом.
// Демон для замера не нужен; ошибки — карточкой, отчасти «демон не
// работает» — с кнопкой запуска.

import { useTranslation } from 'react-i18next'

import { formatDuration, formatSize } from '@/shared/lib/format'
import { useLocale } from '@/shared/lib/language'
import { ApiErrorCard } from '@/features/network/ApiErrorCard'
import { ErrorState } from '@/features/shell/states'
import { Button } from '@/shared/ui/button'

import { apiErrorBody, useMeasureDiskSpeed } from './disk-queries'
import { DaemonNotRunningBlock } from './disk-operation'

export function SpeedSection() {
  const { t } = useTranslation('diagnostics')
  const locale = useLocale()
  const measure = useMeasureDiskSpeed()
  const result = measure.data
  const errorBody = apiErrorBody(measure.error)
  const daemonDown = errorBody?.code === 'daemon.not_running'

  return (
    <section
      aria-label={t('speed.title')}
      className="sbx-surface rounded-lg p-4"
      data-testid="speed-card"
    >
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <h2 className="m-0 text-lg font-medium">{t('speed.title')}</h2>
        <Button
          variant="secondary"
          size="sm"
          className="ml-auto"
          disabled={measure.isPending}
          onClick={() => measure.mutate()}
        >
          {measure.isPending ? t('speed.measuring') : t('speed.measure')}
        </Button>
      </div>
      <p className="sbx-muted m-0 mt-1 text-sm">{t('speed.hint')}</p>

      {measure.isPending ? (
        <p className="m-0 mt-2 text-md" role="status">
          {t('speed.measuring')}
        </p>
      ) : null}
      {measure.isError ? (
        daemonDown ? (
          <div className="mt-2">
            <DaemonNotRunningBlock
              title={t('speed.failedTitle')}
              error={measure.error}
            />
          </div>
        ) : errorBody !== null ? (
          <div className="mt-2">
            <ApiErrorCard
              title={t('speed.failedTitle')}
              error={errorBody}
              namespaces={['diagnostics', 'common']}
            />
          </div>
        ) : (
          <div className="mt-2">
            <ErrorState error={measure.error} retry={() => measure.mutate()} />
          </div>
        )
      ) : null}

      {result ? (
        <div className="mt-2 flex flex-col gap-1" data-testid="speed-result">
          <p className="m-0 flex flex-wrap items-center gap-2 text-md font-medium">
            <span
              className={
                result.verdict === 'flowing' ? 'text-success' : 'text-danger'
              }
              data-testid="speed-verdict"
            >
              {result.verdict === 'flowing'
                ? t('speed.verdictFlowing')
                : t('speed.verdictStalled')}
            </span>
            <span className="sbx-muted font-normal text-sm">
              {result.verdict === 'flowing'
                ? t('speed.verdictHintFlowing')
                : t('speed.verdictHintStalled')}
            </span>
          </p>
          <p className="m-0 text-md" data-testid="speed-value">
            {t('speed.result', {
              speed: formatSize(result.bytesPerSecond, { lang: locale }),
            })}
          </p>
          <p className="sbx-muted m-0 text-sm">
            {t('speed.volume', {
              volume: formatSize(result.bytesWritten, { lang: locale }),
            })}
          </p>
          <p className="sbx-muted m-0 text-sm">
            {t('speed.elapsed', {
              elapsed: formatDuration(result.elapsedMs / 1000, {
                lang: locale,
              }),
            })}
          </p>
        </div>
      ) : null}
    </section>
  )
}
