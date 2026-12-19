// Полоса прогресса операции раздачи: байты (готово/всего, скорость) или
// единицы; используется строкой операции в разделе таров и диалогом кита.

import { useTranslation } from 'react-i18next'

import type { OperationProgress } from '@/shared/api/contracts'
import { formatNumber, formatSize } from '@/shared/lib/format'
import { Progress } from '@/shared/ui/progress'

export function OperationProgressView({
  progress,
}: {
  progress: OperationProgress
}) {
  const { t, i18n } = useTranslation('distribution')
  const lang = i18n.language
  const done = progress.done ?? 0
  const total = progress.total ?? null
  const hasTotal = total !== null && total > 0
  const rate = progress.rate ?? null
  let label: string
  if (progress.unit === 'bytes') {
    const doneText = formatSize(done, { lang })
    const totalText =
      hasTotal && total !== null ? formatSize(total, { lang }) : '—'
    if (rate === 0) {
      label = t('tars.progressStalled', { done: doneText, total: totalText })
    } else if (rate !== null) {
      label = t('tars.progressBytesRate', {
        done: doneText,
        total: totalText,
        rate: formatSize(rate, { lang }),
      })
    } else {
      label = t('tars.progressBytes', { done: doneText, total: totalText })
    }
  } else {
    const doneText = formatNumber(done, { lang })
    const totalText = total !== null ? formatNumber(total, { lang }) : '—'
    const unit = progress.unit ?? ''
    if (rate !== null) {
      label = t('tars.progressUnitsRate', {
        done: doneText,
        total: totalText,
        unit,
        rate: formatNumber(rate, { lang, maximumFractionDigits: 1 }),
      })
    } else {
      label = t('tars.progressUnits', {
        done: doneText,
        total: totalText,
        unit,
      })
    }
  }
  return (
    <Progress
      value={hasTotal && total !== null ? Math.min(done, total) : undefined}
      max={hasTotal && total !== null ? total : 100}
      label={label}
      ariaLabel={t('tars.progressAria')}
    />
  )
}
