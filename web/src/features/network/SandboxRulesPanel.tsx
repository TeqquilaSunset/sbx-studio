// Правила одной песочницы (T-2.6.3, FR-NET-04): просмотр с источником
// (кит, локальное, из разрешения), добавление разрешений и запретов
// операцией `policy.rule`, удаление локального правила с подтверждением.
// Неизменяемые правила помечены замком и пояснены. В демо-режиме правила
// только читаются — интерфейс объясняет почему. С 21.12.2026 (T-3.11.9)
// панель живёт только во вкладке «Сеть» карточки песочницы: имя приходит
// обязательным пропом, выбора песочницы внутри нет.

import { Lock } from 'lucide-react'
import { useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { toErrorBody } from '@/shared/api'
import type { ErrorBody } from '@/shared/api/contracts'
import type {
  RuleCreateRequest,
  RuleView,
} from '@/shared/api/domains/network-rules'
import { useSystemStatus } from '@/shared/api/queries'
import { ApiErrorCard } from '@/features/network/ApiErrorCard'
import { checkHostEntry } from '@/features/network/host-entry'
import { issueText } from '@/features/network/issue-text'
import { EnvironmentNotice } from '@/features/shell/EnvironmentNotice'
import { useEnvironment } from '@/features/shell/use-environment'
import { EmptyState, ErrorState, LoadingState } from '@/features/shell/states'
import { Button } from '@/shared/ui/button'
import { Checkbox } from '@/shared/ui/checkbox'
import { ConfirmDialog } from '@/shared/ui/confirm-dialog'
import { Field } from '@/shared/ui/field'
import { Input } from '@/shared/ui/input'
import { Notification } from '@/shared/ui/notification'
import { Select } from '@/shared/ui/select'
import { StatusBadge } from '@/shared/ui/status-badge'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/shared/ui/table'

import { rememberedHosts, useRememberHost } from './remember-host'
import {
  useCreateSandboxRule,
  useRefreshOnRuleOperation,
  useRemoveSandboxRule,
  useSandboxRules,
} from './use-network'
import { RuleDetailsDialog } from './RuleDetailsDialog'

function sourceTone(source: RuleView['source']) {
  if (source === 'local') return 'neutral' as const
  if (source === 'kit') return 'warning' as const
  return 'success' as const
}

/**
 * Расширенное правило (FR-NET-12, в 0.2 — видны и удаляются): у правила
 * HTTP-ресурса запись начинается с метода — «GET api.example.com/v1/data».
 * Список правил поле resource_type не несёт, поэтому пометка ставится
 * по форме записи; точный состав показывает карточка правила.
 */
function isHttpRule(rule: RuleView): boolean {
  return rule.resources.some((resource) =>
    /^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\s+\S/i.test(resource),
  )
}

export interface SandboxRulesPanelProps {
  /** Песочница, чьи правила показываются (карточка) */
  sandbox: string
}

export function SandboxRulesPanel({ sandbox }: SandboxRulesPanelProps) {
  const { t, i18n } = useTranslation('network')
  const resourcesRef = useRef<HTMLInputElement>(null)
  const status = useSystemStatus()
  const environment = useEnvironment()
  const demo = status.data?.demo ?? false

  const rules = useSandboxRules(sandbox)
  const createRule = useCreateSandboxRule()
  const removeRule = useRemoveSandboxRule()
  const [pendingOpId, setPendingOpId] = useState<string | null>(null)
  useRefreshOnRuleOperation(pendingOpId)

  const [decision, setDecision] =
    useState<RuleCreateRequest['decision']>('allow')
  const [resourcesInput, setResourcesInput] = useState('')
  const [deleteTarget, setDeleteTarget] = useState<RuleView | null>(null)
  const [detailsRuleId, setDetailsRuleId] = useState<string | null>(null)
  const rememberHost = useRememberHost()
  const profile = rememberHost.profileFor(sandbox)
  const [remember, setRemember] = useState(false)
  const [rememberError, setRememberError] = useState<ErrorBody | null>(null)
  const [notice, setNotice] = useState<string | null>(null)

  const parsedResources = useMemo(
    () =>
      resourcesInput
        .split(',')
        .map((part) => part.trim())
        .filter((part) => part !== ''),
    [resourcesInput],
  )
  const hostError = useMemo(() => {
    for (const resource of parsedResources) {
      const issue = checkHostEntry(resource)
      if (issue !== null) return issue
    }
    return null
  }, [parsedResources])
  const resourcesError = hostError
    ? issueText(i18n, hostError)
    : resourcesInput.trim() !== '' && parsedResources.length === 0
      ? t('rules.resourcesRequired')
      : undefined
  const canSubmit =
    !demo &&
    parsedResources.length > 0 &&
    hostError === null &&
    !createRule.isPending

  const remembered = rememberedHosts(profile)
  const allRemembered =
    parsedResources.length > 0 &&
    parsedResources.every((host) => remembered.includes(host))
  const rememberAvailable = profile !== undefined && decision === 'allow'
  const rememberHint =
    profile === undefined
      ? rememberHost.profilesLoading
        ? t('rules.rememberLoading')
        : t('rules.rememberNoProfile')
      : decision === 'deny'
        ? t('rules.rememberOnlyAllow')
        : allRemembered
          ? t('rules.rememberAlready')
          : t('rules.rememberHint')

  // Подача правила; отмеченное «запомнить в профиле» дописывает хосты в
  // network.extraAllow профиля песочницы. Сбой запоминания правило не
  // откатывает — ошибка показывается отдельной карточкой.
  const submitRule = async () => {
    if (!canSubmit) return
    setRememberError(null)
    setNotice(null)
    let operation
    try {
      operation = await createRule.mutateAsync({
        sandbox,
        decision,
        resources: parsedResources,
      })
    } catch {
      return
    }
    setPendingOpId(operation.id)
    if (remember && decision === 'allow' && profile !== undefined) {
      const additions = parsedResources.filter(
        (host) => !rememberedHosts(profile).includes(host),
      )
      if (additions.length > 0) {
        try {
          await rememberHost.remember(sandbox, additions)
          setNotice(
            t('rules.rememberedNotice', { hosts: additions.join(', ') }),
          )
        } catch (error) {
          setRememberError(toErrorBody(error))
        }
      }
    }
    setRemember(false)
    setResourcesInput('')
  }

  const confirmRemove = () => {
    const target = deleteTarget
    if (!target) return
    setDeleteTarget(null)
    removeRule.mutate(
      { sandbox, ruleId: target.id },
      {
        onSuccess: (operation) => {
          setPendingOpId(operation.id)
        },
      },
    )
  }

  if (environment.kind === 'loading') {
    return <LoadingState label={t('rules.loading')} />
  }
  if (environment.kind !== 'ok') {
    return <EnvironmentNotice kind={environment.kind} />
  }

  const mutationError = createRule.error
    ? toErrorBody(createRule.error)
    : removeRule.error
      ? toErrorBody(removeRule.error)
      : null

  const rows = rules.data ?? []

  return (
    <div className="flex flex-col gap-4">
      {demo ? (
        <p role="status" className="sbx-muted m-0 max-w-[60ch] text-md">
          {t('rules.demoReadOnly')}
        </p>
      ) : null}

      {notice ? (
        <Notification
          tone="success"
          title={notice}
          onDismiss={() => setNotice(null)}
        />
      ) : null}
      {mutationError ? (
        <ApiErrorCard
          title={t('rules.changeFailed')}
          error={mutationError}
          namespaces={['network', 'operations']}
        />
      ) : null}
      {rememberError ? (
        <div className="flex flex-col gap-2">
          <p role="status" className="m-0 text-md">
            {t('rules.rememberProfileFailedText')}
          </p>
          <ApiErrorCard
            title={t('rules.rememberFailed')}
            error={rememberError}
            namespaces={['network', 'settings']}
          />
        </div>
      ) : null}

      {rules.isPending ? <LoadingState label={t('rules.loading')} /> : null}
      {rules.isError ? (
        <ErrorState error={rules.error} retry={() => void rules.refetch()} />
      ) : null}
      {rules.isSuccess && rows.length === 0 ? (
        <EmptyState
          title={t('rules.empty')}
          hint={t('rules.emptyHint')}
          action={
            <Button
              variant="secondary"
              disabled={demo}
              onClick={() => {
                resourcesRef.current?.focus()
              }}
            >
              {t('rules.addFirst')}
            </Button>
          }
        />
      ) : null}
      {rules.isSuccess && rows.length > 0 ? (
        <Table aria-label={t('rules.tableLabel', { sandbox })}>
          <TableHeader>
            <TableRow>
              <TableHead scope="col">{t('rules.columnDecision')}</TableHead>
              <TableHead scope="col">{t('rules.columnResource')}</TableHead>
              <TableHead scope="col">{t('rules.columnSource')}</TableHead>
              <TableHead scope="col">{t('rules.columnActions')}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((rule) => {
              const noteText = rule.note
                ? issueText(i18n, {
                    code: rule.note.code,
                    params: rule.note.params,
                  })
                : null
              return (
                <TableRow key={rule.id}>
                  <TableCell>
                    <StatusBadge
                      tone={rule.decision === 'allow' ? 'success' : 'danger'}
                      variant="pill"
                    >
                      {rule.decision === 'allow'
                        ? t('rules.decisionAllow')
                        : t('rules.decisionDeny')}
                    </StatusBadge>
                  </TableCell>
                  <TableCell className="font-mono">
                    <span className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        className="cursor-pointer font-mono underline underline-offset-2 transition-colors duration-120 hover:text-fg-muted"
                        aria-label={t('rules.openDetails', {
                          resource: rule.resources.join(', '),
                        })}
                        onClick={() => setDetailsRuleId(rule.id)}
                      >
                        {rule.resources.join(', ')}
                      </button>
                      {isHttpRule(rule) ? (
                        <StatusBadge tone="neutral" variant="pill">
                          {t('rules.httpRule')}
                        </StatusBadge>
                      ) : null}
                    </span>
                  </TableCell>
                  <TableCell>
                    <StatusBadge tone={sourceTone(rule.source)} variant="pill">
                      {t(`rules.source.${rule.source}`)}
                    </StatusBadge>
                  </TableCell>
                  <TableCell>
                    {rule.editable ? (
                      <Button
                        variant="destructive"
                        size="sm"
                        disabled={demo || removeRule.isPending}
                        onClick={() => setDeleteTarget(rule)}
                      >
                        {t('rules.remove')}
                      </Button>
                    ) : (
                      <span className="inline-flex items-center gap-1.5 text-sm text-fg-muted">
                        <Lock aria-hidden className="size-4" />
                        <span>{noteText ?? t('rules.immutable')}</span>
                      </span>
                    )}
                  </TableCell>
                </TableRow>
              )
            })}
          </TableBody>
        </Table>
      ) : null}

      <fieldset className="flex max-w-xl flex-col gap-3 rounded-sm border border-border p-3">
        <legend className="px-1 font-medium text-fg">
          {t('rules.formTitle')}
        </legend>
        <Field label={t('rules.decisionLabel')} hint={t('rules.decisionHint')}>
          <Select
            value={decision}
            disabled={demo}
            onChange={(event) => {
              const next = event.target.value as RuleCreateRequest['decision']
              setDecision(next)
              if (next !== 'allow') setRemember(false)
            }}
          >
            <option value="allow">{t('rules.decisionAllow')}</option>
            <option value="deny">{t('rules.decisionDeny')}</option>
          </Select>
        </Field>
        <Field
          label={t('rules.resourcesLabel')}
          hint={t('rules.resourcesHint')}
          error={resourcesError}
        >
          <Input
            ref={resourcesRef}
            mono
            value={resourcesInput}
            disabled={demo}
            placeholder="api.example.com:443, *.example.org"
            aria-invalid={resourcesError ? true : undefined}
            onChange={(event) => setResourcesInput(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault()
                void submitRule()
              }
            }}
          />
        </Field>
        <div className="flex flex-col gap-1">
          <Checkbox
            label={t('rules.rememberLabel')}
            inputProps={{
              checked: remember && rememberAvailable,
              disabled: demo || !rememberAvailable || rememberHost.isPending,
              onChange: (event) => setRemember(event.target.checked),
            }}
          />
          <p className="sbx-muted m-0 text-sm">{rememberHint}</p>
        </div>
        <p className="sbx-muted m-0 text-sm">{t('rules.appliesImmediately')}</p>
        <div className="flex items-center gap-3">
          <Button
            variant="primary"
            disabled={!canSubmit}
            loading={createRule.isPending}
            onClick={() => void submitRule()}
          >
            {t('rules.add')}
          </Button>
          {pendingOpId ? (
            <span className="sbx-muted text-sm">
              {t('rules.operationStarted')}
            </span>
          ) : null}
        </div>
      </fieldset>

      <ConfirmDialog
        open={deleteTarget !== null}
        onClose={() => setDeleteTarget(null)}
        onConfirm={confirmRemove}
        destructive
        title={t('rules.removeTitle', {
          resource: deleteTarget?.resources.join(', ') ?? '',
        })}
        description={t('rules.removeDescription')}
        consequences={[
          t('rules.removeConsequence', {
            resource: deleteTarget?.resources.join(', ') ?? '',
          }),
        ]}
        confirmLabel={t('rules.remove')}
      />

      {/* Смена key перемонтирует карточку: отметка «операция запущена»
          и подтверждение сбрасываются между открытиями */}
      <RuleDetailsDialog
        key={detailsRuleId ?? 'closed'}
        ruleId={detailsRuleId}
        sandbox={sandbox}
        onClose={() => setDetailsRuleId(null)}
      />
    </div>
  )
}
