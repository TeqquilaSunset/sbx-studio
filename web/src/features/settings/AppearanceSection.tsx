// Раздел «Оформление» (FR-APP-01, D-23): язык, тема, акцент. Значения —
// из дизайн-системы (useTheme/useAccent) и i18next; смена применяется сразу
// и сохраняется в настройках ядра через useAppearanceActions. Ошибка
// сохранения — карточка ошибки; применённое значение не откатывается.

import { useId } from 'react'
import { useTranslation } from 'react-i18next'

import { toErrorBody } from '@/shared/api'
import { ApiErrorCard } from '@/features/network/ApiErrorCard'
import {
  useAccent,
  useTheme,
  ACCENTS,
  THEMES,
} from '@/shared/lib/theme-context'
import { useLanguage } from '@/shared/lib/language'
import { Radio } from '@/shared/ui/radio'
import { Select } from '@/shared/ui/select'

import { SettingsRow } from './rows'
import { useAppearanceActions } from './use-appearance'

export function AppearanceSection() {
  const { t } = useTranslation('settings')
  // Подписи тем, акцентов и языка — общие (common.json), один словарь на всё
  const { t: tCommon } = useTranslation('common')
  const { theme } = useTheme()
  const { accent } = useAccent()
  const { language } = useLanguage()
  const appearance = useAppearanceActions()

  const titleId = useId()
  const languageId = useId()
  const themeId = useId()
  const accentId = useId()

  return (
    <section aria-labelledby={titleId} className="flex flex-col gap-4">
      <h2 id={titleId} className="m-0 text-lg font-medium">
        {t('appearance.title')}
      </h2>
      <SettingsRow
        id={languageId}
        label={t('appearance.language')}
        hint={t('appearance.languageHint')}
      >
        <Select
          id={languageId}
          value={language}
          onChange={(event) => {
            appearance.setLanguage(event.target.value === 'en' ? 'en' : 'ru')
          }}
          className="max-w-[240px]"
        >
          <option value="ru">{tCommon('language.ru')}</option>
          <option value="en">{tCommon('language.en')}</option>
        </Select>
      </SettingsRow>
      <SettingsRow
        id={themeId}
        label={t('appearance.theme')}
        hint={t('appearance.themeHint')}
        group
      >
        {THEMES.map((value) => (
          <Radio
            key={value}
            name="settings-theme"
            label={tCommon(`theme.${value}`)}
            inputProps={{
              checked: theme === value,
              onChange: () => {
                appearance.setTheme(value)
              },
            }}
          />
        ))}
      </SettingsRow>
      <SettingsRow
        id={accentId}
        label={t('appearance.accent')}
        hint={t('appearance.accentHint')}
        group
      >
        {ACCENTS.map((value) => (
          <Radio
            key={value}
            name="settings-accent"
            label={tCommon(`accent.${value}`)}
            inputProps={{
              checked: accent === value,
              onChange: () => {
                appearance.setAccent(value)
              },
            }}
          />
        ))}
      </SettingsRow>
      {appearance.error ? (
        <ApiErrorCard
          title={t('appearance.saveFailed')}
          error={toErrorBody(appearance.error)}
          namespaces={['settings', 'common']}
        />
      ) : null}
    </section>
  )
}
