// Правила одной песочницы (T-2.6.3, FR-NET-04): просмотр с источником
// (кит, локальное, из разрешения), добавление разрешений и запретов
// операцией `policy.rule`, удаление локального правила с подтверждением.
// Неизменяемые правила помечены замком и пояснены. В демо-режиме правила
// только читаются — интерфейс объясняет почему.

import { Lock } from 'lucide-react'
import { useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { ApiError } from '@/shared/api'
import type {
  RuleCreateRequest,
  RuleView,
} from '@/shared/api/domains/network-rules'
import { useSystemStatus } from '@/shared/api/queries'
import { useSandboxes } from '@/features/sandboxes/use-sandboxes'
import { ApiErrorCard } from '@/features/network/ApiErrorCard'
import { checkHostEntry } from '@/features/network/host-entry'
import { issueText } from '@/features/network/issue-text'
import { EnvironmentNotice } from '@/features/shell/EnvironmentNotice'
import { useEnvironment } from '@/features/shell/use-environment'
import { EmptyState, ErrorState, LoadingState } from '@/features/shell/states'
import { Button } from '@/shared/ui/button'
import { ConfirmDialog } from '@/shared/ui/confirm-dialog'
import { Field } from '@/shared/ui/field'
import { Input } from '@/shared/ui/input'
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
  /** Песочница зафиксирована (карточка): выбор песочницы скрыт */
  sandbox?: string
}

export function SandboxRulesPanel({
  sandbox: fixedSandbox,
}: SandboxRulesPanelProps = {}) {
  const { t, i18n } = useTranslation('network')
  const resourcesRef = useRef<HTMLInputElement>(null)
  const sandboxes = useSandboxes()
  const status = useSystemStatus()
  const environment = useEnvironment()
  const demo = status.data?.demo ?? false

  const [chosenSandbox, setChosenSandbox] = useState('')
  const sandboxList = useMemo(() => sandboxes.data ?? [], [sandboxes.data])
  const sandbox =
    fixedSandbox !== undefined
      ? fixedSandbox
      : sandboxList.some((item) => item.name === chosenSandbox)
        ? chosenSandbox
        : (sandboxList[0]?.name ?? '')

  const rules = useSandboxRules(sandbox || undefined)
  const createRule = useCreateSandboxRule()
  const removeRule = useRemoveSandboxRule()
  const [pendingOpId, setPendingOpId] = useState<string | null>(null)
  useRefreshOnRuleOperation(pendingOpId)

  const [decision, setDecision] =
    useState<RuleCreateRequest['decision']>('allow')
  const [resourcesInput, setResourcesInput] = useState('')
  const [deleteTarget, setDeleteTarget] = useState<RuleView | null>(null)
  const [detailsRuleId, setDetailsRuleId] = useState<string | null>(null)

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
    sandbox !== '' &&
    parsedResources.length > 0 &&
    hostError === null &&
    !createRule.isPending

  const submitRule = () => {
    if (!canSubmit) return
    createRule.mutate(
      { sandbox, decision, resources: parsedResources },
      {
        onSuccess: (operation) => {
          setPendingOpId(operation.id)
          setResourcesInput('')
        },
      },
    )
  }

  const confirmRemove = () => {
    const target = deleteTarget
    if (!target || sandbox === '') return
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
  if (fixedSandbox === undefined) {
    if (sandboxes.isPending) {
      return <LoadingState label={t('rules.loadingSandboxes')} />
    }
    if (sandboxes.isError) {
      return (
        <ErrorState
          error={sandboxes.error}
          retry={() => void sandboxes.refetch()}
        />
      )
    }
    if (sandboxList.length === 0) {
      return (
        <EmptyState
          title={t('rules.noSandboxes')}
          hint={t('rules.noSandboxesHint')}
        />
      )
    }
  }

  const mutationError =
    createRule.error instanceof ApiError
      ? createRule.error.body
      : removeRule.error instanceof ApiError
        ? removeRule.error.body
        : null

  const rows = rules.data ?? []

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-end gap-4">
        {fixedSandbox === undefined ? (
          <Field label={t('rules.sandboxLabel')} className="max-w-xs">
            <Select
              value={sandbox}
              onChange={(event) => {
                setChosenSandbox(event.target.value)
                setDeleteTarget(null)
              }}
            >
              {sandboxList.map((item) => (
                <option key={item.name} value={item.name}>
                  {item.name}
                </option>
              ))}
            </Select>
          </Field>
        ) : null}
        {demo ? (
          <p role="status" className="sbx-muted m-0 max-w-[60ch] text-md">
            {t('rules.demoReadOnly')}
          </p>
        ) : null}
      </div>

      {mutationError ? (
        <ApiErrorCard
          title={t('rules.changeFailed')}
          error={mutationError}
          namespaces={['network', 'operations']}
        />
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
              setDecision(event.target.value as RuleCreateRequest['decision'])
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
                submitRule()
              }
            }}
          />
        </Field>
        <p className="sbx-muted m-0 text-sm">{t('rules.appliesImmediately')}</p>
        <div className="flex items-center gap-3">
          <Button
            variant="primary"
            disabled={!canSubmit}
            loading={createRule.isPending}
            onClick={submitRule}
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
        sandbox={sandbox || undefined}
        onClose={() => setDetailsRuleId(null)}
      />
    </div>
  )
}
