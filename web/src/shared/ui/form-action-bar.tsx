import { ArrowLeft } from 'lucide-react'
import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'

import { cn } from '@/shared/lib/cn'
import { formatNumber } from '@/shared/lib/format'
import { Button } from '@/shared/ui/button'

/*
   Закреплённая полоса действий формы (T-3.12.19, шаг 1): возврат,
   состояние сохранения, переход к ошибкам и основное действие внизу экрана
   при любой прокрутке. Ставится последним элементом корневого контейнера
   страницы-формы (`flex min-h-full flex-col`), чтобы полоса стояла у нижнего
   края и на короткой форме.
*/
export interface FormActionBarProps {
  /** Возврат к списку без сохранения (черновик остаётся); без него кнопки «Назад» нет */
  onBack?: () => void
  /** Название экрана, куда ведёт «Назад» — доступное имя кнопки: «Назад к образам» */
  backAria?: string
  /** Основное действие: «Сохранить», «Создать» */
  submitLabel: string
  onSubmit: () => void
  /** Нет изменений или форма недопустима */
  disabled?: boolean
  /** Действие выполняется */
  loading?: boolean
  /** Только что сохранено и новых изменений нет: показывается слово «Сохранено» */
  saved?: boolean
  /** Число ошибок в форме; больше нуля — кнопка недоступна, рядом переход к первому ошибочному полю */
  errorCount?: number
  /** Показывать счётчик ошибок (по умолчанию да); false — до touch показывается число обязательных */
  showErrorCount?: boolean
  /** Число незаполненных обязательных полей на нетронутой форме */
  requiredCount?: number
  /** Фокус на первом ошибочном поле */
  onErrorClick?: () => void
  /** Дополнительные действия перед основным: «Собрать», «Создать и собрать» */
  children?: ReactNode
  className?: string
}

export function FormActionBar({
  onBack,
  backAria,
  submitLabel,
  onSubmit,
  disabled = false,
  loading = false,
  saved = false,
  errorCount = 0,
  showErrorCount = true,
  requiredCount = 0,
  onErrorClick,
  children,
  className,
}: FormActionBarProps) {
  const { t, i18n } = useTranslation('ui')
  const hasErrors = errorCount > 0
  // Ошибка важнее: «Сохранено» не показывается вместе с ошибками
  const showSaved = saved && !hasErrors
  const showErrors = showErrorCount && hasErrors
  const showRequired = !showErrorCount && requiredCount > 0
  return (
    <div
      role="region"
      aria-label={t('formBar.region')}
      data-testid="form-action-bar"
      className={cn(
        'sticky bottom-0 z-10 -mx-6 mt-auto flex flex-wrap items-center gap-3 border-t border-border bg-surface px-6 py-3',
        className,
      )}
    >
      {onBack ? (
        <Button variant="secondary" onClick={onBack} aria-label={backAria}>
          <ArrowLeft aria-hidden /> {t('formBar.back')}
        </Button>
      ) : null}

      {showSaved ? <span role="status">{t('formBar.saved')}</span> : null}
      {showErrors && onErrorClick ? (
        <Button
          variant="ghost"
          size="sm"
          className="text-danger"
          onClick={onErrorClick}
        >
          {t('formBar.errors', {
            count: errorCount,
            replace: {
              count: formatNumber(errorCount, { lang: i18n.language }),
            },
          })}
        </Button>
      ) : null}
      {showRequired ? (
        <span className="sbx-muted text-sm">
          {t('formBar.requiredFields', {
            count: requiredCount,
            replace: {
              count: formatNumber(requiredCount, { lang: i18n.language }),
            },
          })}
        </span>
      ) : null}

      <div className="ml-auto flex flex-wrap items-center gap-2">
        {children}
        <Button
          variant="primary"
          onClick={onSubmit}
          disabled={disabled || loading || hasErrors}
          loading={loading}
        >
          {submitLabel}
        </Button>
      </div>
    </div>
  )
}
