// Раздел «Режим интерфейса» (T-3.11.4, FR-APP-08): упрощённый режим скрывает
// сборку образов и настройку окружения, оставляя запуск песочниц из
// хранилища, диагностику и настройки. Меняется сразу, без подтверждения:
// ничего не разрешает и не удаляет, в отличие от «Опасных действий».

import { useId } from 'react'
import { useTranslation } from 'react-i18next'

import type { Settings } from '@/shared/api/contracts'
import { useUpdateSettings } from '@/shared/api/queries'
import { Switch } from '@/shared/ui/switch'

import { SaveErrorCard } from './SaveErrorCard'

export function InterfaceModeSection({ settings }: { settings: Settings }) {
  const { t } = useTranslation('settings')
  const update = useUpdateSettings()
  const titleId = useId()
  const enabled = settings.simpleInterface === true

  return (
    <section aria-labelledby={titleId} className="flex flex-col gap-4">
      <h2 id={titleId} className="m-0 text-lg font-medium">
        {t('interfaceMode.title')}
      </h2>
      <div className="flex flex-col gap-1">
        <Switch
          label={t('interfaceMode.toggle')}
          checked={enabled}
          onCheckedChange={(checked) =>
            update.mutate({ simpleInterface: checked })
          }
        />
        <p className="m-0 text-sm tracking-[0.01em] text-fg-muted">
          {enabled
            ? t('interfaceMode.hintSimple')
            : t('interfaceMode.hintFull')}
        </p>
      </div>
      <details open={enabled} className="flex flex-col gap-1">
        <summary className="cursor-pointer select-none text-sm font-medium">
          {t('interfaceMode.detailsTitle')}
        </summary>
        <ul className="m-0 flex list-none flex-col gap-1 p-0 text-sm">
          <li className="font-medium">{t('interfaceMode.keptTitle')}</li>
          {(
            [
              'readyImages',
              'sandboxes',
              'keysProviders',
              'network',
              'diagnostics',
              'settings',
            ] as const
          ).map((key) => (
            <li key={key} className="sbx-muted">
              {t(`interfaceMode.kept.${key}`)}
            </li>
          ))}
          <li className="mt-2 font-medium">{t('interfaceMode.hiddenTitle')}</li>
          {(
            [
              'images',
              'library',
              'overview',
              'integrations',
              'daemonLog',
            ] as const
          ).map((key) => (
            <li key={key} className="sbx-muted">
              {t(`interfaceMode.hidden.${key}`)}
            </li>
          ))}
        </ul>
      </details>
      {update.error ? <SaveErrorCard error={update.error} /> : null}
    </section>
  )
}
