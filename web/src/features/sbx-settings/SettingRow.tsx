// Строка таблицы настроек sbx (FR-SET-01): ключ, значение, тип, источник,
// отметка о перезапуске, описание и действия. Одна и та же строка работает
// и в общей таблице, и в карточках частых настроек (вторые ключи).

import { useTranslation } from 'react-i18next'

import type { SbxSetting } from '@/shared/api/domains/sbx-settings'
import { StatusBadge } from '@/shared/ui/status-badge'
import { Button } from '@/shared/ui/button'
import { TableCell, TableRow } from '@/shared/ui/table'

import {
  lockedHint,
  settingValueText,
  sourceLabel,
  typeLabel,
  valueText,
} from './setting-view'

export interface SettingRowProps {
  setting: SbxSetting
  /** Демо-режим: изменение и сброс выключены */
  demo?: boolean
  onEdit: (setting: SbxSetting) => void
  onReset: (setting: SbxSetting) => void
}

export function SettingRow({
  setting,
  demo = false,
  onEdit,
  onReset,
}: SettingRowProps) {
  const { t, i18n } = useTranslation('settings')

  return (
    <TableRow data-testid={`sbx-setting-row-${setting.key}`}>
      <TableCell className="sbx-mono align-top">{setting.key}</TableCell>
      <TableCell className="sbx-mono align-top break-all">
        {setting.type === 'json' ? (
          <details>
            <summary className="cursor-pointer">
              {valueText(setting.value)}
            </summary>
            <pre className="sbx-mono mt-1 overflow-x-auto text-sm">
              {JSON.stringify(setting.value, null, 2)}
            </pre>
          </details>
        ) : (
          settingValueText(setting, t, i18n.language)
        )}
      </TableCell>
      <TableCell className="align-top">{typeLabel(setting.type, t)}</TableCell>
      <TableCell className="align-top">
        {sourceLabel(setting.source, t)}
      </TableCell>
      <TableCell className="align-top">
        {setting.requiresRestart ? (
          <StatusBadge tone="warning">
            {t('sbxSettings.restartBadge')}
          </StatusBadge>
        ) : (
          '—'
        )}
      </TableCell>
      <TableCell className="align-top text-fg-muted">
        {setting.description === '' ? '—' : setting.description}
      </TableCell>
      <TableCell className="align-top">
        <span className="flex flex-wrap items-center gap-2">
          <Button
            variant="secondary"
            size="sm"
            disabled={demo || setting.locked}
            title={setting.locked ? lockedHint(setting, t) : undefined}
            onClick={() => onEdit(setting)}
          >
            {t('sbxSettings.edit')}
          </Button>
          {setting.overridden ? (
            <Button
              variant="secondary"
              size="sm"
              disabled={demo}
              onClick={() => onReset(setting)}
            >
              {t('sbxSettings.reset')}
            </Button>
          ) : null}
        </span>
      </TableCell>
    </TableRow>
  )
}
