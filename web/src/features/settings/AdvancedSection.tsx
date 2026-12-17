// Раздел «Расширенный режим» (T-3.4.5, FR-APP-07): включение требует
// подтверждения с перечнем того, что разрешает режим; отключение — сразу.

import { useId, useState } from 'react'
import { useTranslation } from 'react-i18next'

import type { Settings } from '@/shared/api/contracts'
import { useUpdateSettings } from '@/shared/api/queries'
import { ConfirmDialog } from '@/shared/ui/confirm-dialog'
import { Switch } from '@/shared/ui/switch'

import { SaveErrorCard } from './SaveErrorCard'

export function AdvancedSection({ settings }: { settings: Settings }) {
  const { t } = useTranslation('settings')
  const update = useUpdateSettings()
  const titleId = useId()
  const [confirmOpen, setConfirmOpen] = useState(false)
  const enabled = settings.advancedMode === true

  const toggle = (checked: boolean) => {
    if (checked) {
      setConfirmOpen(true)
      return
    }
    update.mutate({ advancedMode: false })
  }

  const confirmEnable = () => {
    setConfirmOpen(false)
    update.mutate({ advancedMode: true })
  }

  return (
    <section aria-labelledby={titleId} className="flex flex-col gap-4">
      <h2 id={titleId} className="m-0 text-lg font-medium">
        {t('advanced.title')}
      </h2>
      <div className="flex flex-col gap-1">
        <Switch
          label={t('advanced.toggle')}
          checked={enabled}
          onCheckedChange={toggle}
        />
        <p className="m-0 text-sm tracking-[0.01em] text-fg-muted">
          {t('advanced.toggleHint')}
        </p>
      </div>
      {update.error ? <SaveErrorCard error={update.error} /> : null}
      <ConfirmDialog
        open={confirmOpen}
        onClose={() => {
          setConfirmOpen(false)
        }}
        onConfirm={confirmEnable}
        title={t('advanced.confirmTitle')}
        description={t('advanced.confirmDescription')}
        confirmLabel={t('advanced.confirmEnable')}
      >
        <div className="flex flex-col gap-1">
          <p className="m-0 font-medium text-fg">{t('advanced.allowsTitle')}</p>
          <ul className="m-0 list-disc pl-5 text-sm">
            <li>{t('advanced.allowsRemoveSystemSandbox')}</li>
          </ul>
        </div>
      </ConfirmDialog>
    </section>
  )
}
