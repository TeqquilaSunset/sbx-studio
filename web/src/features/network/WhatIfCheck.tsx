// Проверка «что если» (T-3.2.2, FR-NET-09): адрес (имя хоста, host:порт,
// адрес или URL) и необязательная песочница; URL переключает проверку на
// HTTP с выбором метода, для сети выбирается протокол. Оценку делает тот
// же авторизатор демона, что применяет правила, — сам запрос не выполняется.
// Результат: вердикт, причина и сработавшее правило — ссылкой на карточку
// (RuleDetailsDialog); ошибки ядра — карточкой.

import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { ApiError } from '@/shared/api'
import type {
  PolicyCheckBody,
  PolicyCheckView,
} from '@/shared/api/domains/network-inspect'
import { useSandboxes } from '@/features/sandboxes/use-sandboxes'
import { ApiErrorCard } from '@/features/network/ApiErrorCard'
import { RuleDetailsDialog } from '@/features/network/RuleDetailsDialog'
import { Button } from '@/shared/ui/button'
import { Field } from '@/shared/ui/field'
import { Input } from '@/shared/ui/input'
import { Select } from '@/shared/ui/select'
import { StatusBadge } from '@/shared/ui/status-badge'

import { usePolicyCheck } from './use-network'

const HTTP_TARGET = /^https?:\/\//i
const HTTP_METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD'] as const

export function WhatIfCheck() {
  const { t } = useTranslation('network')
  const sandboxes = useSandboxes()
  const check = usePolicyCheck()

  const [target, setTarget] = useState('')
  const [method, setMethod] = useState<string>('GET')
  const [protocol, setProtocol] = useState<'tcp' | 'udp'>('tcp')
  const [sandbox, setSandbox] = useState('')
  const [detailsRuleId, setDetailsRuleId] = useState<string | null>(null)

  // URL в поле переключает вид проверки на HTTP (10.57): метод и адрес целиком
  const kind: PolicyCheckBody['kind'] = HTTP_TARGET.test(target.trim())
    ? 'http'
    : 'network'

  const sandboxList = useMemo(() => sandboxes.data ?? [], [sandboxes.data])
  const result: PolicyCheckView | null = check.data ?? null

  const canSubmit = target.trim() !== '' && !check.isPending

  const submit = () => {
    if (!canSubmit) return
    const trimmed = target.trim()
    check.mutate({
      kind,
      target: trimmed,
      ...(sandbox !== '' ? { sandbox } : {}),
      ...(kind === 'http' ? { method } : { protocol }),
    })
  }

  const verdict = (() => {
    if (result === null) return null
    if (result.allowed) {
      return { tone: 'success' as const, text: t('check.allowed') }
    }
    if (result.denyKind === 'implicit') {
      return { tone: 'neutral' as const, text: t('check.deniedImplicit') }
    }
    return { tone: 'danger' as const, text: t('check.denied') }
  })()

  const context = (() => {
    if (result === null) return null
    const value = result.context
    if (value === null || value === undefined) return null
    if (value === 'global') return t('check.contextGlobal')
    if (value.startsWith('sandbox:')) {
      return t('check.contextSandbox', {
        sandbox: value.slice('sandbox:'.length),
      })
    }
    return value
  })()

  return (
    <div className="flex flex-col gap-4">
      <fieldset className="flex max-w-2xl flex-col gap-3 rounded-sm border border-border p-3">
        <legend className="px-1 font-medium text-fg">{t('check.title')}</legend>
        <Field label={t('check.targetLabel')} hint={t('check.targetHint')}>
          <Input
            mono
            value={target}
            placeholder="api.example.com:443 или https://api.example.com/v1/models"
            onChange={(event) => setTarget(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault()
                submit()
              }
            }}
          />
        </Field>
        <div className="flex flex-wrap items-end gap-3">
          <Field
            label={`${t('check.sandboxLabel')} (${t('check.sandboxOptional')})`}
            className="max-w-[240px] flex-1"
          >
            <Select
              value={sandbox}
              onChange={(event) => setSandbox(event.target.value)}
            >
              <option value="">{t('check.sandboxAll')}</option>
              {sandboxList.map((item) => (
                <option key={item.name} value={item.name}>
                  {item.name}
                </option>
              ))}
            </Select>
          </Field>
          {kind === 'http' ? (
            <Field label={t('check.methodLabel')} className="max-w-[160px]">
              <Select
                value={method}
                onChange={(event) => setMethod(event.target.value)}
              >
                {HTTP_METHODS.map((item) => (
                  <option key={item} value={item}>
                    {item}
                  </option>
                ))}
              </Select>
            </Field>
          ) : (
            <Field label={t('check.protocolLabel')} className="max-w-[160px]">
              <Select
                value={protocol}
                onChange={(event) =>
                  setProtocol(event.target.value as 'tcp' | 'udp')
                }
              >
                <option value="tcp">{t('check.protocolTcp')}</option>
                <option value="udp">{t('check.protocolUdp')}</option>
              </Select>
            </Field>
          )}
          <Button
            variant="primary"
            disabled={!canSubmit}
            loading={check.isPending}
            onClick={submit}
          >
            {t('check.submit')}
          </Button>
        </div>
      </fieldset>

      {check.error instanceof ApiError ? (
        <ApiErrorCard
          title={t('check.failed')}
          error={check.error.body}
          namespaces={['network']}
        />
      ) : null}

      {result !== null && verdict !== null ? (
        <div
          role="status"
          className="flex max-w-2xl flex-col gap-2 rounded-sm border border-border p-3"
          data-testid="what-if-result"
        >
          <p className="m-0 text-md font-medium">{t('check.resultTitle')}</p>
          <p className="m-0 flex items-center gap-2 text-md">
            <StatusBadge tone={verdict.tone} variant="pill">
              {verdict.text}
            </StatusBadge>
            {result.method !== null && result.method !== undefined ? (
              <span className="font-mono text-fg-muted">{result.method}</span>
            ) : null}
          </p>
          {result.ruleId !== null &&
          result.ruleId !== undefined &&
          result.ruleId !== '' ? (
            <p className="m-0 flex flex-wrap items-center gap-2 text-md">
              <span>{t('check.ruleLabel')}:</span>
              <span className="font-mono text-fg-muted">{result.ruleId}</span>
              <button
                type="button"
                className="cursor-pointer underline underline-offset-2 transition-colors duration-120 hover:text-fg-muted"
                onClick={() => setDetailsRuleId(result.ruleId ?? null)}
              >
                {t('check.ruleLink')}
              </button>
            </p>
          ) : null}
          <p className="m-0 text-md">
            {t('check.reasonLabel')}:{' '}
            {result.reason !== null &&
            result.reason !== undefined &&
            result.reason !== ''
              ? result.reason
              : t('check.reasonNone')}
          </p>
          {context !== null ? (
            <p className="m-0 text-md">
              {t('check.contextLabel')}: {context}
            </p>
          ) : null}
          {result.resourceValue !== null &&
          result.resourceValue !== undefined ? (
            <p className="m-0 text-md">
              {t('check.resourceLabel')}:{' '}
              <span className="font-mono">{result.resourceValue}</span>
            </p>
          ) : null}
        </div>
      ) : null}

      {/* Смена key перемонтирует карточку: отметка «операция запущена»
          и подтверждение сбрасываются между открытиями */}
      <RuleDetailsDialog
        key={detailsRuleId ?? 'closed'}
        ruleId={detailsRuleId}
        sandbox={sandbox !== '' ? sandbox : undefined}
        onClose={() => setDetailsRuleId(null)}
      />
    </div>
  )
}
