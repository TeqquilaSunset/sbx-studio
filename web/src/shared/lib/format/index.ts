/*
   Форматирование чисел, дат, размеров, длительностей и множественного
   числа — единая точка входа (правило 5 AGENTS.md, NFR-L10N-04).
*/
export {
  formatNumber,
  formatPercent,
  type FormatNumberOptions,
} from '@/shared/lib/format/number'
export {
  formatSize,
  formatVolumeSize,
  parseVolumeSize,
} from '@/shared/lib/format/size'
export {
  formatClock,
  formatDuration,
  formatLogTimestamp,
} from '@/shared/lib/format/duration'
export {
  formatDate,
  formatDateTime,
  formatRelativeTime,
  formatTime,
} from '@/shared/lib/format/date-time'
export { formatPlural, type PluralForms } from '@/shared/lib/format/plural'
