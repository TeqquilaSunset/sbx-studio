// Причина входящего разрешения (FR-NET-08, FR-DIA-06): известные шаблоны
// ответа CLI переводятся словарём, незнакомый шаблон — общим переводом
// сверху и сырым текстом под раскрытием.

import { useTranslation } from 'react-i18next'

interface KnownReason {
  key: string
  params?: Record<string, string>
}

function matchKnownReason(text: string): KnownReason | null {
  const value = text.trim()
  const lower = value.toLowerCase()
  if (
    lower === 'no matching allow rule (default deny)' ||
    lower === 'no allow rule matches this connection'
  ) {
    return { key: 'approvals.reason.noAllowRule' }
  }
  if (lower === 'http request requires approval') {
    return { key: 'approvals.reason.http' }
  }
  if (lower === 'approval required') {
    return { key: 'approvals.reason.required' }
  }
  const policy =
    /^approval required by policy\s*(?:"([^"]*)"|\(([^)]*)\)|(.+))?$/i.exec(
      value,
    )
  if (policy) {
    const name = (policy[1] ?? policy[2] ?? policy[3] ?? '').trim()
    return name === ''
      ? { key: 'approvals.reason.required' }
      : { key: 'approvals.reason.policy', params: { policy: name } }
  }
  return null
}

export function ApprovalReason({ text }: { text: string }) {
  const { t } = useTranslation('network')
  if (text.trim() === '') return null
  const known = matchKnownReason(text)
  if (known !== null) {
    return <>{known.params ? t(known.key, known.params) : t(known.key)}</>
  }
  return (
    <details>
      <summary className="cursor-pointer select-none">
        {t('approvals.reason.noAllowRule')}
      </summary>
      <span className="sbx-mono text-sm break-words">{text}</span>
    </details>
  )
}
