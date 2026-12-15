// Баннер «Файл изменён вне приложения» (FR-LIB-06, 12.9 Баннер): показывается
// в редакторе, когда файл изменён снаружи, а в форме есть несохранённые
// правки. Действия: показать различия, перезагрузить (с подтверждением —
// правки будут отброшены), оставить свои правки.

import { FileWarning } from 'lucide-react'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'

import { Banner, BannerAction } from '@/shared/ui/banner'
import { ConfirmDialog } from '@/shared/ui/confirm-dialog'

export interface ExternalChangeBannerProps {
  /** Имя файла: groups/<имя>.yaml, images/<имя>.yaml */
  file: string
  /** Показать различия загруженной версии и текущего файла */
  onShowDiff: () => void
  /** Перезагрузить форму из файла (после подтверждения) */
  onReload: () => void
  /** Оставить свои правки: баннер закрывается */
  onKeepMine: () => void
}

export function ExternalChangeBanner({
  file,
  onShowDiff,
  onReload,
  onKeepMine,
}: ExternalChangeBannerProps) {
  const { t } = useTranslation('ui')
  const [confirmOpen, setConfirmOpen] = useState(false)

  return (
    <>
      <Banner
        icon={FileWarning}
        title={t('external.bannerTitle', { file })}
        description={t('external.bannerDescription')}
        action={
          <div className="flex flex-wrap gap-2">
            <BannerAction onClick={onShowDiff}>
              {t('external.showDiff')}
            </BannerAction>
            <BannerAction onClick={() => setConfirmOpen(true)}>
              {t('external.reload')}
            </BannerAction>
            <BannerAction onClick={onKeepMine}>
              {t('external.keepMine')}
            </BannerAction>
          </div>
        }
        onDismiss={onKeepMine}
      />
      <ConfirmDialog
        open={confirmOpen}
        onClose={() => setConfirmOpen(false)}
        onConfirm={() => {
          setConfirmOpen(false)
          onReload()
        }}
        title={t('external.reloadTitle', { file })}
        description={t('external.reloadText')}
        consequences={[t('external.reloadConsequence')]}
        keeps={[t('external.reloadKeep')]}
        confirmLabel={t('external.reload')}
      />
    </>
  )
}
