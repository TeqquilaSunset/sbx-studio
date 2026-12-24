// Строка таблицы настроек sbx (FR-SET-01, T-3.12.31): ключ, значение,
// источник, отметка о перезапуске, описание на языке интерфейса и действия.
// Одна и та же строка работает и в таблице остальных настроек, и в карточках
// частых настроек (вторые ключи). Колонка действий закреплена справа.

import { useTranslation } from 'react-i18next'

import type { SbxSetting } from '@/shared/api/domains/sbx-settings'
import { StatusBadge } from '@/shared/ui/status-badge'
import { Button } from '@/shared/ui/button'
import { TableCell, TableRow } from '@/shared/ui/table'

import { settingDescription } from './setting-description'
import {
  isSimpleArray,
  lockedHint,
  settingValueText,
  sourceLabel,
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
  const description = settingDescription(t, setting.key, setting.description)

  return (
    <TableRow className="group" data-testid={`sbx-setting-row-${setting.key}`}>
      <TableCell
        className="sbx-mono max-w-[16rem] truncate whitespace-nowrap align-top"
        title={setting.key}
      >
        {setting.key}
      </TableCell>
      <TableCell className="sbx-mono align-top break-all">
        {setting.type === 'json' && !isSimpleArray(setting.value) ? (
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
      <TableCell className="whitespace-nowrap align-top">
        {sourceLabel(setting.source, t)}
      </TableCell>
      <TableCell className="whitespace-nowrap align-top">
        {setting.requiresRestart ? (
          <StatusBadge tone="warning">
            {t('sbxSettings.restartBadge')}
          </StatusBadge>
        ) : (
          '—'
        )}
      </TableCell>
      <TableCell className="max-w-[28rem] break-words whitespace-normal align-top text-fg-muted">
        {description === '' ? '—' : description}
      </TableCell>
      <TableCell className="sticky right-0 z-10 bg-surface align-top group-hover:bg-surface-2">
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
