// Строка таблицы настроек sbx (FR-SET-01, T-3.12.31): настройка — ключ и
// описание под ним на языке интерфейса; далее значение, источник, отметка
// о перезапуске и действия. Одна и та же строка работает и в таблице
// остальных настроек, и в карточках частых настроек (вторые ключи).
// Колонка действий закреплена справа.
//
// Ширины: колонка настройки — гибкая (описание переносится и не шире
// 70 знаков); значение — заданной ширины, короткое слово («нет») не рвётся,
// длинное переносится, а не отжимает описание. Перенос в любом месте —
// `overflow-wrap: anywhere`: он, в отличие от `break-all`, не раздувает
// минимальную ширину ячейки, а таблица — не шире контейнера.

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

/** Компактный JSON длиннее — в строке показывается начало, целиком — в подсказке */
const COMPACT_PREVIEW_LENGTH = 24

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
  const structured = setting.type === 'json' && !isSimpleArray(setting.value)
  const compact = structured ? valueText(setting.value) : ''
  const editHint = setting.locked ? lockedHint(setting, t) : undefined

  return (
    <TableRow className="group" data-testid={`sbx-setting-row-${setting.key}`}>
      <TableCell className="align-top">
        <span className="sbx-mono whitespace-nowrap" title={setting.key}>
          {setting.key}
        </span>
        {description === '' ? null : (
          <p className="m-0 mt-1 max-w-[70ch] text-md wrap-anywhere">
            {description}
          </p>
        )}
      </TableCell>
      <TableCell className="sbx-mono w-[11rem] align-top wrap-anywhere">
        {structured ? (
          <details>
            <summary className="cursor-pointer" title={compact}>
              {compact.length > COMPACT_PREVIEW_LENGTH
                ? `${compact.slice(0, COMPACT_PREVIEW_LENGTH)}…`
                : compact}
            </summary>
            <pre className="sbx-mono mt-1 whitespace-pre-wrap text-sm">
              {JSON.stringify(setting.value, null, 2)}
            </pre>
          </details>
        ) : (
          <p className="m-0">{settingValueText(setting, t, i18n.language)}</p>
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
      <TableCell className="sticky right-0 z-10 bg-surface align-top group-hover:bg-surface-2">
        <span className="flex flex-wrap items-center gap-2">
          <Button
            variant="secondary"
            size="sm"
            disabled={demo || setting.locked}
            title={editHint}
            aria-description={editHint}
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
