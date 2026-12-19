// Таблица настроек sbx (FR-SET-01, T-3.6.9): фильтр по тексту (ключ,
// описание) и по карточке частых настроек; для заблокированных настроек
// действие «Изменить» выключено с пояснением, кто задаёт значение.

import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'

import type {
  SbxSetting,
  SbxSettingsTable,
} from '@/shared/api/domains/sbx-settings'
import { Input } from '@/shared/ui/input'
import { Select } from '@/shared/ui/select'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/shared/ui/table'

import { SettingRow } from './SettingRow'

export interface SbxSettingsTableProps {
  table: SbxSettingsTable
  /** Подписи карточек по идентификатору — для селекта фильтра */
  cardTitle: (id: string) => string
  demo?: boolean
  onEdit: (setting: SbxSetting) => void
  onReset: (setting: SbxSetting) => void
}

export function SbxSettingsTableView({
  table,
  cardTitle,
  demo = false,
  onEdit,
  onReset,
}: SbxSettingsTableProps) {
  const { t } = useTranslation('settings')
  const [text, setText] = useState('')
  const [cardId, setCardId] = useState('')

  const filtered = useMemo(() => {
    const entries = table.entries ?? []
    const needle = text.trim().toLowerCase()
    return entries.filter((setting) => {
      if (cardId !== '' && !(setting.cards ?? []).includes(cardId)) {
        return false
      }
      if (needle === '') return true
      return (
        setting.key.toLowerCase().includes(needle) ||
        setting.description.toLowerCase().includes(needle)
      )
    })
  }, [table, text, cardId])

  return (
    <section
      aria-label={t('sbxSettings.tableTitle')}
      className="flex flex-col gap-3"
    >
      <h2 className="m-0 text-lg font-medium">{t('sbxSettings.tableTitle')}</h2>
      <div className="flex flex-wrap items-center gap-2">
        <Input
          type="search"
          value={text}
          placeholder={t('sbxSettings.filter.placeholder')}
          aria-label={t('sbxSettings.filter.placeholder')}
          className="max-w-[280px]"
          onChange={(event) => setText(event.target.value)}
        />
        <Select
          value={cardId}
          aria-label={t('sbxSettings.filter.card')}
          className="max-w-[240px]"
          onChange={(event) => setCardId(event.target.value)}
        >
          <option value="">{t('sbxSettings.filter.cardAll')}</option>
          {(table.cards ?? []).map((card) => (
            <option key={card.id} value={card.id}>
              {cardTitle(card.id)}
            </option>
          ))}
        </Select>
      </div>
      <div className="overflow-x-auto">
        <Table aria-label={t('sbxSettings.tableLabel')}>
          <TableHeader>
            <TableRow>
              <TableHead scope="col">{t('sbxSettings.columnKey')}</TableHead>
              <TableHead scope="col">{t('sbxSettings.columnValue')}</TableHead>
              <TableHead scope="col">{t('sbxSettings.columnType')}</TableHead>
              <TableHead scope="col">{t('sbxSettings.columnSource')}</TableHead>
              <TableHead scope="col">
                {t('sbxSettings.columnRestart')}
              </TableHead>
              <TableHead scope="col">
                {t('sbxSettings.columnDescription')}
              </TableHead>
              <TableHead scope="col">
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
                <TableCell colSpan={7} className="text-fg-muted">
                  {t('sbxSettings.filter.empty')}
                </TableCell>
              </TableRow>
            ) : null}
          </TableBody>
        </Table>
      </div>
    </section>
  )
}
