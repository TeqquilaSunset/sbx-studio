// Таблица остальных настроек sbx (FR-SET-01, T-3.6.9, T-3.12.31): строки,
// не показанные в карточках частых настроек, с поиском по ключу или
// описанию; колонка действий закреплена справа. Для заблокированных
// настроек «Изменить» выключено с пояснением, кто задаёт значение.

import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'

import type {
  SbxSetting,
  SbxSettingsTable,
} from '@/shared/api/domains/sbx-settings'
import { Input } from '@/shared/ui/input'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/shared/ui/table'

import { SettingRow } from './SettingRow'
import { settingDescription } from './setting-description'

export interface SbxSettingsTableProps {
  table: SbxSettingsTable
  demo?: boolean
  onEdit: (setting: SbxSetting) => void
  onReset: (setting: SbxSetting) => void
}

export function SbxSettingsTableView({
  table,
  demo = false,
  onEdit,
  onReset,
}: SbxSettingsTableProps) {
  const { t } = useTranslation('settings')
  const [text, setText] = useState('')

  const cardKeys = useMemo(
    () => new Set((table.cards ?? []).flatMap((card) => card.keys ?? [])),
    [table],
  )

  const filtered = useMemo(() => {
    const entries = (table.entries ?? []).filter(
      (setting) => !cardKeys.has(setting.key),
    )
    const needle = text.trim().toLowerCase()
    if (needle === '') return entries
    return entries.filter((setting) => {
      const description = settingDescription(
        t,
        setting.key,
        setting.description,
      )
      return (
        setting.key.toLowerCase().includes(needle) ||
        setting.description.toLowerCase().includes(needle) ||
        description.toLowerCase().includes(needle)
      )
    })
  }, [table, cardKeys, text, t])

  return (
    <section
      aria-label={t('sbxSettings.table.title')}
      className="flex flex-col gap-3"
    >
      <div className="flex flex-col gap-1">
        <h2 className="m-0 text-lg font-medium">
          {t('sbxSettings.table.title')}
        </h2>
        <p className="m-0 text-sm text-fg-muted">
          {t('sbxSettings.table.subtitle')}
        </p>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Input
          type="search"
          value={text}
          placeholder={t('sbxSettings.table.searchLabel')}
          aria-label={t('sbxSettings.table.searchLabel')}
          className="max-w-[280px]"
          onChange={(event) => setText(event.target.value)}
        />
      </div>
      <div className="overflow-x-auto">
        <Table aria-label={t('sbxSettings.tableLabel')}>
          <TableHeader>
            <TableRow>
              <TableHead scope="col">{t('sbxSettings.columnKey')}</TableHead>
              <TableHead scope="col">{t('sbxSettings.columnValue')}</TableHead>
              <TableHead scope="col">{t('sbxSettings.columnSource')}</TableHead>
              <TableHead scope="col">
                {t('sbxSettings.columnRestart')}
              </TableHead>
              <TableHead scope="col">
                {t('sbxSettings.columnDescription')}
              </TableHead>
              <TableHead scope="col" className="sticky right-0 z-10 bg-surface">
                {t('sbxSettings.columnActions')}
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {filtered.map((setting) => (
              <SettingRow
                key={setting.key}
                setting={setting}
                demo={demo}
                onEdit={onEdit}
                onReset={onReset}
              />
            ))}
            {filtered.length === 0 ? (
              <TableRow>
                <TableCell colSpan={6} className="text-fg-muted">
                  {t('sbxSettings.table.empty')}
                </TableCell>
              </TableRow>
            ) : null}
          </TableBody>
        </Table>
      </div>
    </section>
  )
}
