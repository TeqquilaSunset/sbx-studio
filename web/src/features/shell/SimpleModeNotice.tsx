// Пояснение вместо скрытого раздела в упрощённом режиме (FR-APP-08): по
// прямому адресу или старой ссылке раздел не показывается — сказано, почему,
// и предложено перейти в полный интерфейс.

import { useId } from 'react'
import { Link } from '@tanstack/react-router'
import { useTranslation } from 'react-i18next'

import { useUpdateSettings } from '@/shared/api/queries'
import { Button } from '@/shared/ui/button'

import { SaveErrorCard } from '@/features/settings/SaveErrorCard'

export function SimpleModeNotice() {
  const { t } = useTranslation('shell')
  const update = useUpdateSettings()
  const titleId = useId()
  return (
    <section
      aria-labelledby={titleId}
      className="sbx-surface flex max-w-[640px] flex-col gap-3 rounded-lg p-6"
      data-testid="simple-mode-notice"
    >
      <h1 id={titleId} className="m-0 text-xl font-medium tracking-[-0.01em]">
        {t('simpleMode.title')}
      </h1>
      <p className="m-0 text-md">{t('simpleMode.text')}</p>
      <p className="sbx-muted m-0 text-sm">{t('simpleMode.hint')}</p>
      {update.error ? <SaveErrorCard error={update.error} /> : null}
      <div className="flex flex-wrap items-center gap-2">
        <Button
          variant="primary"
          loading={update.isPending}
          onClick={() => update.mutate({ simpleInterface: false })}
        >
          {t('simpleMode.switchToFull')}
        </Button>
        <Button variant="secondary" asChild>
          <Link to="/">{t('simpleMode.toOverview')}</Link>
        </Button>
      </div>
    </section>
  )
}
