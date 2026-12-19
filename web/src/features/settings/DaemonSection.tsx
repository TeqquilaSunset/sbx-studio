// Раздел «Демон sbx» (T-3.6.1, FR-DIA-07): автоматический запуск демона при
// старте приложения, если sbx установлен и демон не отвечает. Настройка
// действует и в режиме браузера — в отличие от настроек окна оболочки.

import { useId } from 'react'
import { useTranslation } from 'react-i18next'

import type { Settings } from '@/shared/api/contracts'
import { useUpdateSettings } from '@/shared/api/queries'
import { Switch } from '@/shared/ui/switch'

import { SaveErrorCard } from './SaveErrorCard'

export function DaemonSection({ settings }: { settings: Settings }) {
  const { t } = useTranslation('settings')
  const update = useUpdateSettings()
  const titleId = useId()
  // Ядро хранит настройку с включённым значением по умолчанию
  const enabled = settings.daemonAutoStart ?? true

  return (
    <section aria-labelledby={titleId} className="flex flex-col gap-4">
      <h2 id={titleId} className="m-0 text-lg font-medium">
        {t('daemon.title')}
      </h2>
      <div className="flex flex-col gap-1">
        <Switch
          label={t('daemon.toggle')}
          checked={enabled}
          onCheckedChange={(checked) => {
            update.mutate({ daemonAutoStart: checked })
          }}
        />
        <p className="m-0 text-sm tracking-[0.01em] text-fg-muted">
          {t('daemon.toggleHint')}
        </p>
      </div>
      {update.error ? <SaveErrorCard error={update.error} /> : null}
    </section>
  )
}
