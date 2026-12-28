// Блок «Пароль сервера» (FR-PRF-06): генерация, показ по нажатию,
// копирование в буфер и замена; предупреждение места хранения показывается.

import { useState } from 'react'
import { Link } from '@tanstack/react-router'
import { useTranslation } from 'react-i18next'

import { api } from '@/shared/api'
import type {
  ErrorBody,
  PasswordInfo,
  SandboxState,
} from '@/shared/api/contracts'
import { copyText } from '@/shared/lib/clipboard'
import { messageText } from '@/features/shell/message-text'
import { ErrorCard } from '@/features/shell/states'
import { Button } from '@/shared/ui/button'
import { Field } from '@/shared/ui/field'
import { Input } from '@/shared/ui/input'
import { Notification } from '@/shared/ui/notification'

import { profileErrorBody } from './error-body'

export interface PasswordBlockProps {
  profileId: string
  /** Живые факты песочницы профиля: работающей нужен перезапуск сервера */
  sandbox?: SandboxState | null
}

export function PasswordBlock({ profileId, sandbox }: PasswordBlockProps) {
  const { t, i18n } = useTranslation(['runs', 'common'])
  const [info, setInfo] = useState<PasswordInfo | null>(null)
  const [value, setValue] = useState<string | null>(null)
  const [source, setSource] = useState<string | null>(null)
  const [visible, setVisible] = useState(false)
  const [replaceValue, setReplaceValue] = useState('')
  const [busy, setBusy] = useState<
    'ensure' | 'show' | 'copy' | 'replace' | null
  >(null)
  const [error, setError] = useState<ErrorBody | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [restartRequired, setRestartRequired] = useState(false)

  const generate = async () => {
    setBusy('ensure')
    setError(null)
    setNotice(null)
    try {
      const result = await api.ensurePassword(profileId)
      setInfo(result)
      setSource(result.source)
      setNotice(
        result.generated
          ? t('password.generated')
          : t('password.alreadyExists'),
      )
    } catch (cause) {
      setError(profileErrorBody(cause))
    } finally {
      setBusy(null)
    }
  }

  const toggleShow = async () => {
    if (visible) {
      setVisible(false)
      setValue(null)
      return
    }
    setBusy('show')
    setError(null)
    try {
      const result = await api.showPassword(profileId)
      setValue(result.value)
      setSource(result.source)
      setVisible(true)
    } catch (cause) {
      setError(profileErrorBody(cause))
    } finally {
      setBusy(null)
    }
  }

  const copy = async () => {
    setBusy('copy')
    setError(null)
    setNotice(null)
    try {
      let currentValue = value
      if (currentValue === null) {
        const result = await api.showPassword(profileId)
        currentValue = result.value
        setSource(result.source)
      }
      const ok = await copyText(currentValue)
      if (ok) {
        setNotice(t('password.copied'))
      } else {
        setError({
          code: 'api.unknown',
          params: {},
          technical: 'clipboard is unavailable',
          details: [],
          hints: [],
          output: '',
        })
      }
    } catch (cause) {
      setError(profileErrorBody(cause))
    } finally {
      setBusy(null)
    }
  }

  const replace = async () => {
    setBusy('replace')
    setError(null)
    setNotice(null)
    try {
      const trimmed = replaceValue.trim()
      const result = await api.replacePassword(
        profileId,
        trimmed === '' ? undefined : trimmed,
      )
      setInfo(result)
      setSource(result.source)
      setVisible(false)
      setValue(null)
      setReplaceValue('')
      setNotice(
        result.generated ? t('password.generated') : t('password.replaced'),
      )
      setRestartRequired(sandbox?.state === 'running' && sandbox.name !== '')
    } catch (cause) {
      setError(profileErrorBody(cause))
    } finally {
      setBusy(null)
    }
  }

  const warningText = info?.warning ? messageText(i18n, info.warning) : null
  const sourceKey = info?.source ?? source

  return (
    <section
      aria-label={t('password.title')}
      className="flex max-w-4xl flex-col gap-3 rounded-sm border border-border bg-surface p-4"
    >
      <div className="flex flex-col gap-1">
        <h2 className="m-0 text-lg font-medium">{t('password.title')}</h2>
        <p className="sbx-muted m-0 max-w-[70ch] text-sm">
          {t('password.hint')}
        </p>
      </div>

      {sourceKey ? (
        <p className="sbx-muted m-0 text-sm">
          {t('password.sourceLabel', {
            source: t(`password.sources.${sourceKey}`, {
              defaultValue: sourceKey,
            }),
          })}
        </p>
      ) : null}

      {warningText ? (
        <p
          role="alert"
          className="m-0 rounded-sm border border-warning bg-surface-2 p-3 text-sm text-warning"
        >
          {warningText}
        </p>
      ) : null}

      <div className="flex flex-wrap items-center gap-2">
        <Button
          variant="secondary"
          size="sm"
          loading={busy === 'ensure'}
          onClick={() => void generate()}
        >
          {busy === 'ensure'
            ? t('password.generating')
            : t('password.generate')}
        </Button>
        <Button
          variant="secondary"
          size="sm"
          loading={busy === 'show'}
          onClick={() => void toggleShow()}
        >
          {visible ? t('password.hide') : t('password.show')}
        </Button>
        <Button
          variant="secondary"
          size="sm"
          loading={busy === 'copy'}
          onClick={() => void copy()}
        >
          {t('password.copy')}
        </Button>
      </div>

      {visible && value !== null ? (
        <p
          data-testid="password-value"
          className="sbx-mono m-0 break-all rounded-xs border border-border bg-surface-2 px-3 py-2 text-md"
        >
          {value}
        </p>
      ) : null}

      <div className="flex flex-wrap items-end gap-2">
        <Field
          label={t('password.replaceLabel')}
          hint={t('password.replaceHint')}
          className="max-w-xl"
        >
          <Input
            mono
            autoComplete="off"
            spellCheck={false}
            value={replaceValue}
            onChange={(event) => setReplaceValue(event.target.value)}
          />
        </Field>
        <Button
          variant="secondary"
          size="sm"
          loading={busy === 'replace'}
          onClick={() => void replace()}
        >
          {busy === 'replace'
            ? t('password.replacing')
            : t('password.replaceSubmit')}
        </Button>
      </div>

      {notice ? (
        <Notification
          tone="success"
          title={notice}
          onDismiss={() => setNotice(null)}
        />
      ) : null}

      {restartRequired && sandbox ? (
        <p
          role="status"
          data-testid="password-restart-required"
          className="m-0 max-w-[70ch] rounded-sm border border-warning bg-surface-2 p-3 text-sm text-warning"
        >
          {t('password.restartRequired')}{' '}
          <Link
            to="/sandboxes/$name"
            params={{ name: sandbox.name }}
            className="underline underline-offset-2"
          >
            {t('password.openSandbox')}
          </Link>
        </p>
      ) : null}

      {error ? <ErrorCard error={error} /> : null}
    </section>
  )
}
