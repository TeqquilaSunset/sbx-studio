// Карточки частых настроек sbx (FR-SET-03, T-3.6.9): по `SbxSettingsTable.cards`
// в порядке ответа. Главная настройка карточки — первый ключ: bool —
// переключатель, string — поле, json — разворот с редактором; остальные
// ключи карточки — под главной, как строки таблицы. Изменение — та же
// операция settings.apply, что и из таблицы (обработчик у секции).

import { useState } from 'react'
import { useTranslation } from 'react-i18next'

import type {
  SbxSetting,
  SbxSettingsTable,
} from '@/shared/api/domains/sbx-settings'
import { Button } from '@/shared/ui/button'
import { Input } from '@/shared/ui/input'
import { Switch } from '@/shared/ui/switch'
import { Table, TableBody } from '@/shared/ui/table'

import { SettingRow } from './SettingRow'
import { settingLabel } from './setting-description'
import {
  draftText,
  lockedHint,
  openStorageRisk,
  PLAINTEXT_CARDS,
  settingValueText,
} from './setting-view'

export interface SettingCardsProps {
  table: SbxSettingsTable
  /** Строка таблицы по ключу настройки */
  entryByKey: (key: string) => SbxSetting | undefined
  /** Заголовок карточки по идентификатору (с запасной подписью) */
  cardTitle: (id: string) => string
  /** Описание карточки по идентификатору (с запасной подписью) */
  cardDescription: (id: string) => string
  demo?: boolean
  /** Изменение главной настройки карточки (одна операция с таблицей) */
  onCardApply: (cardId: string, setting: SbxSetting, value: unknown) => void
  onEdit: (setting: SbxSetting) => void
  onReset: (setting: SbxSetting) => void
}

/** Поле главной настройки типа string: черновик и «Сохранить» */
function CardPrimaryString({
  setting,
  demo,
  onApply,
}: {
  setting: SbxSetting
  demo: boolean
  onApply: (value: unknown) => void
}) {
  const { t, i18n } = useTranslation(['settings', 'common'])
  const [draft, setDraft] = useState(() => draftText(setting))

  if (demo || setting.locked) {
    return (
      <div className="flex flex-col gap-1">
        <p className="sbx-mono m-0 break-all text-md">
          {settingValueText(setting, t, i18n.language)}
        </p>
        {setting.locked ? (
          <p className="m-0 text-sm text-fg-muted">{lockedHint(setting, t)}</p>
        ) : null}
      </div>
    )
  }

  const changed = draft !== draftText(setting)
  return (
    <div className="flex flex-wrap items-end gap-2">
      <Input
        mono
        aria-label={setting.key}
        value={draft}
        onChange={(event) => setDraft(event.target.value)}
        className="max-w-[360px]"
      />
      <Button
        variant="secondary"
        size="sm"
        disabled={!changed}
        onClick={() => onApply(draft)}
      >
        {t('common:actions.confirm')}
      </Button>
    </div>
  )
}

/** Главная настройка типа json: разворот с редактором и проверкой синтаксиса */
function CardPrimaryJson({
  setting,
  demo,
  onApply,
}: {
  setting: SbxSetting
  demo: boolean
  onApply: (value: unknown) => void
}) {
  const { t, i18n } = useTranslation(['settings', 'common'])
  const [expanded, setExpanded] = useState(false)
  const [draft, setDraft] = useState(() => draftText(setting))

  const invalid =
    expanded && draft.trim() !== ''
      ? (() => {
          try {
            JSON.parse(draft)
            return false
          } catch {
            return true
          }
        })()
      : false

  if (demo || setting.locked) {
    return (
      <div className="flex flex-col gap-1">
        <p className="sbx-mono m-0 break-all text-md">
          {settingValueText(setting, t, i18n.language)}
        </p>
        {setting.locked ? (
          <p className="m-0 text-sm text-fg-muted">{lockedHint(setting, t)}</p>
        ) : null}
      </div>
    )
  }

  return (
    <div className="flex flex-col gap-2">
      <button
        type="button"
        aria-expanded={expanded}
        className="w-fit cursor-pointer border-0 bg-transparent p-0 text-sm underline underline-offset-2 hover:text-fg-muted"
        onClick={() => setExpanded((value) => !value)}
      >
        {expanded ? t('sbxSettings.jsonHide') : t('sbxSettings.jsonShow')}
      </button>
      {expanded ? (
        <div className="flex flex-col gap-2">
          <textarea
            className="sbx-mono h-40 w-full rounded-xs border border-border-strong bg-surface p-2 text-sm outline-none focus-visible:outline focus-visible:outline-2"
            aria-label={t('sbxSettings.editDialog.valueLabel')}
            aria-invalid={invalid}
            spellCheck={false}
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
          />
          {invalid ? (
            <p role="alert" className="m-0 text-sm text-danger">
              {t('sbxSettings.editDialog.invalidJson')}
            </p>
          ) : null}
          <Button
            variant="secondary"
            size="sm"
            className="w-fit"
            disabled={invalid}
            onClick={() => {
              try {
                onApply(JSON.parse(draft) as unknown)
              } catch {
                // проверка выше не даёт нажать «Сохранить» с битым JSON
              }
            }}
          >
            {t('common:actions.confirm')}
          </Button>
        </div>
      ) : null}
    </div>
  )
}

export function SettingCards({
  table,
  entryByKey,
  cardTitle,
  cardDescription,
  demo = false,
  onCardApply,
  onEdit,
  onReset,
}: SettingCardsProps) {
  const { t, i18n } = useTranslation(['settings', 'common'])

  const applyPrimary = (
    cardId: string,
    setting: SbxSetting,
    value: unknown,
  ) => {
    onCardApply(cardId, setting, value)
  }

  return (
    <section
      aria-label={t('sbxSettings.cardsTitle')}
      className="flex flex-col gap-4"
    >
      <h2 className="m-0 text-lg font-medium">{t('sbxSettings.cardsTitle')}</h2>
      {(table.cards ?? []).map((card) => {
        const primaryKey = card.keys?.[0]
        const primary =
          primaryKey === undefined ? undefined : entryByKey(primaryKey)
        // Ключ — главная настройка другой карточки: строкой не повторяется
        const otherPrimary = new Set(
          (table.cards ?? [])
            .filter((other) => other.id !== card.id)
            .map((other) => other.keys?.[0]),
        )
        const secondary = (card.keys ?? [])
          .slice(1)
          .filter((key) => !otherPrimary.has(key))
          .map((key) => entryByKey(key))
          .filter((item): item is SbxSetting => item !== undefined)
        const plaintext =
          primary !== undefined && openStorageRisk([card.id], primary.value)
        const plaintextText = PLAINTEXT_CARDS.has(card.id)
          ? t('sbxSettings.cardPlaintextWarning')
          : t('sbxSettings.editDialog.plaintextWarning')
        return (
          <section
            key={card.id}
            aria-label={cardTitle(card.id)}
            className="sbx-surface flex flex-col gap-3 rounded-lg p-4"
            data-testid={`sbx-card-${card.id}`}
          >
            <div className="flex flex-col gap-1">
              <h3 className="m-0 text-md font-medium">{cardTitle(card.id)}</h3>
              <p className="m-0 max-w-[70ch] text-md">
                {cardDescription(card.id)}
              </p>
            </div>

            {primary === undefined ? null : (
              <div
                className="flex flex-col gap-2"
                // Значение в ключе: после успешной операции черновики полей
                // пересоздаются с новым значением, введённое не «залипает»
                key={JSON.stringify(primary.value) ?? ''}
              >
                {primary.type === 'bool' ? (
                  <div className="flex flex-col gap-1">
                    <Switch
                      label={settingLabel(t, primary.key, primary.description)}
                      checked={primary.value === true}
                      disabled={demo || primary.locked}
                      onCheckedChange={(checked) =>
                        applyPrimary(card.id, primary, checked)
                      }
                    />
                    {primary.locked ? (
                      <p className="m-0 text-sm text-fg-muted">
                        {lockedHint(primary, t)}
                      </p>
                    ) : null}
                  </div>
                ) : primary.type === 'string' ? (
                  <CardPrimaryString
                    setting={primary}
                    demo={demo}
                    onApply={(value) => applyPrimary(card.id, primary, value)}
                  />
                ) : primary.type === 'json' ? (
                  <CardPrimaryJson
                    setting={primary}
                    demo={demo}
                    onApply={(value) => applyPrimary(card.id, primary, value)}
                  />
                ) : (
                  <p className="sbx-mono m-0 break-all text-md">
                    {settingValueText(primary, t, i18n.language)}
                  </p>
                )}
                {plaintext ? (
                  <p role="note" className="m-0 text-sm text-warning">
                    {plaintextText}
                  </p>
                ) : null}
              </div>
            )}

            {secondary.length > 0 ? (
              <Table aria-label={cardTitle(card.id)}>
                <TableBody>
                  {secondary.map((setting) => (
                    <SettingRow
                      key={setting.key}
                      setting={setting}
                      demo={demo}
                      onEdit={onEdit}
                      onReset={onReset}
                    />
                  ))}
                </TableBody>
              </Table>
            ) : null}
          </section>
        )
      })}
    </section>
  )
}
