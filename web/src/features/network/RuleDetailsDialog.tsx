// Карточка подробностей правила (T-3.2.3, FR-NET-04): все поля
// `policy inspect` — решение, ресурсы, источник, область, тип ресурса,
// статус, изменяемость; расширенные правила (resource_type: http — метод,
// путь, параметры) показаны тем же списком. Для изменяемых — команда
// удаления (текст из ответа) и действие «Удалить» операцией
// `policy.rule.remove`; для неизменяемых — пояснение. Карточку открывают
// из таблицы правил песочницы и по ссылке из проверки «что если» (T-3.2.2).

import { Lock } from 'lucide-react'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'

import { ApiError } from '@/shared/api'
import { useSystemStatus } from '@/shared/api/queries'
import { CopyableRow } from '@/shared/ui/copyable-row'
import { ConfirmDialog } from '@/shared/ui/confirm-dialog'
import { Dialog } from '@/shared/ui/dialog'
import { KeyValueList, type KeyValueItem } from '@/shared/ui/key-value'
import { StatusBadge } from '@/shared/ui/status-badge'
import { Button } from '@/shared/ui/button'
import { ApiErrorCard } from '@/features/network/ApiErrorCard'
import { LoadingState } from '@/features/shell/states'

import {
  useRefreshOnRuleOperation,
  useRemoveSandboxRule,
  useRuleDetails,
} from './use-network'

const HTTP_RESOURCE_TYPE = 'http'

function present(value: string | null | undefined): value is string {
  return value !== null && value !== undefined && value !== ''
}

export interface RuleDetailsDialogProps {
  /** Идентификатор правила; null — карточка закрыта */
  ruleId: string | null
  onClose: () => void
  /** Песочница контекста: замена, когда у правила нет своей области */
  sandbox?: string
}

export function RuleDetailsDialog({
  ruleId,
  onClose,
  sandbox,
}: RuleDetailsDialogProps) {
  const { t } = useTranslation('network')
  const status = useSystemStatus()
  const demo = status.data?.demo ?? false
  const open = ruleId !== null
  const details = useRuleDetails(open ? ruleId : null)

  const removeRule = useRemoveSandboxRule()
  const [pendingOpId, setPendingOpId] = useState<string | null>(null)
  useRefreshOnRuleOperation(pendingOpId)
  const [confirming, setConfirming] = useState(false)

  const close = () => {
    setConfirming(false)
    onClose()
  }

  const detail = details.data
  const resources = detail?.resources ?? []
  const removeSandbox = detail?.sandboxId ?? sandbox ?? ''
  const canRemove =
    detail !== undefined && detail.editable && removeSandbox !== '' && !demo

  const confirmRemove = () => {
    setConfirming(false)
    removeRule.mutate(
      { sandbox: removeSandbox, ruleId: ruleId ?? '' },
      {
        onSuccess: (operation) => {
          setPendingOpId(operation.id)
        },
      },
    )
  }

  // Строки карточки собираются по факту: пустые поля ядра не показываются
  const items: KeyValueItem[] = []
  if (detail !== undefined) {
    if (present(detail.decision)) {
      items.push({
        term: t('ruleDetails.fieldDecision'),
        value: (
          <StatusBadge
            tone={detail.decision === 'allow' ? 'success' : 'danger'}
            variant="pill"
          >
            {detail.decision === 'allow'
              ? t('rules.decisionAllow')
              : t('rules.decisionDeny')}
          </StatusBadge>
        ),
      })
    }
    items.push({
      term: t('ruleDetails.fieldResources'),
      value: resources.join(', '),
      mono: true,
    })
    const source = detail.source
    if (source === 'kit' || source === 'local' || source === 'approval') {
      items.push({
        term: t('ruleDetails.fieldSource'),
        value: t(`rules.source.${source}`),
      })
    }
    if (present(detail.scope)) {
      items.push({
        term: t('ruleDetails.fieldScope'),
        value: detail.scope,
        mono: true,
      })
    }
    if (present(detail.resourceType)) {
      items.push({
        term: t('ruleDetails.fieldResourceType'),
        value: detail.resourceType,
        mono: true,
      })
    }
    if (present(detail.status)) {
      items.push({ term: t('ruleDetails.fieldStatus'), value: detail.status })
    }
    items.push({
      term: t('ruleDetails.fieldEditable'),
      value: detail.editable
        ? t('ruleDetails.editableYes')
        : t('ruleDetails.editableNo'),
    })
    const policy = detail.policyName ?? detail.policyId
    if (present(policy)) {
      items.push({
        term: t('ruleDetails.fieldPolicy'),
        value: policy,
        mono: true,
      })
    }
    if (present(detail.sandboxId)) {
      items.push({
        term: t('ruleDetails.fieldSandbox'),
        value: detail.sandboxId,
        mono: true,
      })
    }
    // Расширенное правило (FR-NET-12, в 0.2 — видны и удаляются):
    // метод, путь и параметры запроса
    if (
      detail.resourceType === HTTP_RESOURCE_TYPE ||
      present(detail.httpMethod) ||
      present(detail.httpPath)
    ) {
      if (present(detail.httpMethod)) {
        items.push({
          term: t('ruleDetails.fieldMethod'),
          value: detail.httpMethod,
        })
      }
      if (present(detail.httpPath)) {
        items.push({
          term: t('ruleDetails.fieldPath'),
          value: detail.httpPath,
          mono: true,
        })
      }
      const query = detail.httpQuery ?? []
      if (query.length > 0) {
        items.push({
          term: t('ruleDetails.fieldQuery'),
          value: query.join(', '),
          mono: true,
        })
      }
    }
  }

  return (
    <Dialog
      open={open}
      onClose={close}
      size="md"
      title={t('ruleDetails.title', { id: ruleId ?? '' })}
      onPrimary={() => {
        if (!confirming && canRemove && !removeRule.isPending) {
          setConfirming(true)
        }
      }}
      footer={
        <>
          <Button variant="secondary" onClick={close}>
            {t('ruleDetails.close')}
          </Button>
          {canRemove ? (
            <Button
              variant="destructive"
              disabled={removeRule.isPending}
              onClick={() => setConfirming(true)}
            >
              {t('ruleDetails.remove')}
            </Button>
          ) : null}
        </>
      }
    >
      {details.isPending ? (
        <LoadingState label={t('ruleDetails.loading')} />
      ) : null}
      {details.isError ? (
        details.error instanceof ApiError ? (
          <ApiErrorCard
            title={t('ruleDetails.loadFailed')}
            error={details.error.body}
            namespaces={['network']}
          />
        ) : (
          <p role="alert" className="m-0 text-md text-danger">
            {t('ruleDetails.loadFailed')}
          </p>
        )
      ) : null}
      {detail !== undefined ? (
        <div className="flex flex-col gap-4" data-testid="rule-details">
          <KeyValueList items={items} className="flex-col" />
          {detail.editable ? (
            present(detail.removeCommand) ? (
              <div className="flex flex-col gap-1">
                <p className="m-0 text-md font-medium text-fg-muted">
                  {t('ruleDetails.removeCommandLabel')}
                </p>
                <CopyableRow
                  value={detail.removeCommand}
                  label={t('ruleDetails.removeCommandLabel')}
                />
              </div>
            ) : null
          ) : (
            <p className="m-0 flex items-baseline gap-2 text-md">
              <Lock aria-hidden className="size-4 flex-none translate-y-0.5" />
              <span>{t('ruleDetails.immutableHint')}</span>
            </p>
          )}
          {pendingOpId ? (
            <p role="status" className="sbx-muted m-0 text-md">
              {t('ruleDetails.operationStarted')}
            </p>
          ) : null}
          {removeRule.error instanceof ApiError ? (
            <ApiErrorCard
              title={t('rules.changeFailed')}
              error={removeRule.error.body}
              namespaces={['network']}
            />
          ) : null}
        </div>
      ) : null}

      <ConfirmDialog
        open={confirming}
        onClose={() => setConfirming(false)}
        onConfirm={confirmRemove}
        destructive
        title={t('ruleDetails.removeTitle', {
          resource: resources.join(', '),
        })}
        description={t('ruleDetails.removeDescription')}
        consequences={[
          t('ruleDetails.removeConsequence', {
            resource: resources.join(', '),
          }),
        ]}
        confirmLabel={t('ruleDetails.remove')}
      />
    </Dialog>
  )
}
