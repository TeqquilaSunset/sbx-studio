// Запомненные разрешения сети профиля (FR-PRF-15, T-3.14.12): список хостов
// `network.extraAllow` с добавлением и удалением. Запись проверяется теми же
// правилами, что в ядре (`checkHostEntry`), дубли не добавляются; ошибку 400
// ядра при сохранении покажет карточка ошибки формы.

import { useState } from 'react'
import { useTranslation } from 'react-i18next'

import { checkHostEntry } from '@/features/network/host-entry'
import { issueText } from '@/features/network/issue-text'
import { Button } from '@/shared/ui/button'
import { Field } from '@/shared/ui/field'
import { Input } from '@/shared/ui/input'

export interface NetworkAllowEditorProps {
  hosts: readonly string[]
  disabled: boolean
  onChange: (hosts: string[]) => void
}

export function NetworkAllowEditor({
  hosts,
  disabled,
  onChange,
}: NetworkAllowEditorProps) {
  const { t, i18n } = useTranslation(['runs', 'network'])
  const [value, setValue] = useState('')
  const [error, setError] = useState<string | null>(null)

  const add = () => {
    const entry = value.trim()
    const issue = checkHostEntry(entry)
    if (issue !== null) {
      setError(issueText(i18n, issue))
      return
    }
    if (hosts.includes(entry)) {
      setError(t('form.network.duplicate', { host: entry }))
      return
    }
    onChange([...hosts, entry])
    setValue('')
    setError(null)
  }

  return (
    <section className="flex flex-col gap-3">
      <h2 className="m-0 text-lg font-medium">{t('form.section.network')}</h2>
      <p className="sbx-muted m-0 max-w-[70ch] text-sm">
        {t('form.network.hint')}
      </p>
      {hosts.length === 0 ? (
        <p className="sbx-muted m-0 text-sm">{t('form.network.empty')}</p>
      ) : (
        <ul
          className="m-0 flex list-none flex-col gap-1 p-0"
          aria-label={t('form.network.listLabel')}
        >
          {hosts.map((host) => (
            <li
              key={host}
              className="flex flex-wrap items-center gap-2 text-sm"
            >
              <span className="sbx-mono">{host}</span>
              <Button
                variant="ghost"
                size="sm"
                disabled={disabled}
                aria-label={t('form.network.remove', { host })}
                onClick={() => onChange(hosts.filter((item) => item !== host))}
              >
                {t('form.network.removeShort')}
              </Button>
            </li>
          ))}
        </ul>
      )}
      <div className="flex max-w-2xl flex-wrap items-end gap-2">
        <Field
          label={t('form.network.hostLabel')}
          error={error ?? undefined}
          className="min-w-[16rem] flex-1"
        >
          <Input
            mono
            autoComplete="off"
            spellCheck={false}
            placeholder={t('form.network.hostPlaceholder')}
            value={value}
            disabled={disabled}
            aria-invalid={error !== null ? true : undefined}
            onChange={(event) => {
              setValue(event.target.value)
              if (error !== null) setError(null)
            }}
            onKeyDown={(event) => {
              if (event.key !== 'Enter') return
              event.preventDefault()
              if (!disabled) add()
            }}
          />
        </Field>
        <Button variant="secondary" disabled={disabled} onClick={add}>
          {t('form.network.add')}
        </Button>
      </div>
    </section>
  )
}
