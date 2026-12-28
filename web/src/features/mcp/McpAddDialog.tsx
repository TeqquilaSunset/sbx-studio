// Диалог регистрации MCP-сервера (FR-MCP-02, SC-27): имя, переключатель
// «Адрес»/«Команда», поля адреса или команды с предупреждением о локальном
// stdio-сервере, дополнительные параметры OAuth. Проверка полей до подачи
// теми же кодами, что у ядра; операция `mcp.add` — с панелью шагов и
// карточкой ошибки. После успеха диалог закрывается и сообщает имя.

import { useState, type ComponentProps } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'

import type { ErrorBody, Operation } from '@/shared/api/contracts'
import { useSandboxOperation } from '@/features/sandboxes/use-sandboxes-actions'
import { ApiErrorCard } from '@/features/network/ApiErrorCard'
import { issueText } from '@/features/network/issue-text'
import { OperationSummary } from '@/features/operations/OperationSummary'
import { Button } from '@/shared/ui/button'
import { Dialog } from '@/shared/ui/dialog'
import { Field, useFieldAria } from '@/shared/ui/field'
import { Input } from '@/shared/ui/input'
import { Radio } from '@/shared/ui/radio'
import { Switch } from '@/shared/ui/switch'
import { cn } from '@/shared/lib/cn'

import {
  buildMcpAddBody,
  INITIAL_MCP_ADD_FORM,
  toErrorBody,
  validateMcpAddForm,
  type McpAddFormState,
} from './mcp-model'
import { useAddMcpServer } from './use-mcp'

function FormTextArea({
  className,
  mono = false,
  ...props
}: ComponentProps<'textarea'> & { mono?: boolean }) {
  const field = useFieldAria()
  return (
    <textarea
      id={field?.inputId}
      aria-describedby={props['aria-describedby'] ?? field?.describedBy}
      className={cn(
        'min-h-16 w-full rounded-xs border border-border-strong bg-surface px-2 py-1 text-md text-fg transition-colors duration-120 outline-none placeholder:text-fg-subtle',
        'disabled:cursor-default disabled:border-border disabled:bg-surface-2 disabled:text-fg-subtle',
        'aria-invalid:border-danger',
        mono && 'font-mono',
        className,
      )}
      {...props}
    />
  )
}

export interface McpAddDialogProps {
  open: boolean
  onClose: () => void
  /** Успешная регистрация: имя сервера для уведомления экрана */
  onAdded?: (name: string) => void
}

export function McpAddDialog({ open, onClose, onAdded }: McpAddDialogProps) {
  const { t, i18n } = useTranslation(['mcp', 'common'])
  const queryClient = useQueryClient()
  const [form, setForm] = useState<McpAddFormState>(INITIAL_MCP_ADD_FORM)
  const [attempted, setAttempted] = useState(false)
  const [operation, setOperation] = useState<Operation | null>(null)
  const [submitError, setSubmitError] = useState<ErrorBody | null>(null)
  const [submittedName, setSubmittedName] = useState('')

  const addMutation = useAddMcpServer()
  const tracked = useSandboxOperation(operation, (done) => {
    void queryClient.invalidateQueries({ queryKey: ['mcp'] })
    if (done.type === 'mcp.add' && done.status === 'succeeded') {
      onAdded?.(submittedName)
      onClose()
    }
  })
  const currentOperation = tracked.current ?? operation
  const busy = addMutation.isPending || tracked.active

  const update = <K extends keyof McpAddFormState>(
    key: K,
    value: McpAddFormState[K],
  ) => {
    setForm((previous) => ({ ...previous, [key]: value }))
  }

  const validation = attempted ? validateMcpAddForm(form) : null
  const nameError =
    validation?.code === 'mcp.name_invalid'
      ? issueText(i18n, validation, ['mcp', 'common'])
      : undefined
  const otherError =
    validation !== null && validation.code !== 'mcp.name_invalid'
      ? issueText(i18n, validation, ['mcp', 'common'])
      : null

  const submit = () => {
    if (busy) return
    setAttempted(true)
    if (validateMcpAddForm(form) !== null) return
    setSubmitError(null)
    const body = buildMcpAddBody(form)
    setSubmittedName(body.name)
    addMutation.mutate(body, {
      onSuccess: (next) => {
        setOperation(next)
        setAttempted(false)
      },
      onError: (error) => {
        setOperation(null)
        setSubmitError(toErrorBody(error))
      },
    })
  }

  const close = () => {
    if (busy) return
    onClose()
  }

  return (
    <Dialog
      open={open}
      onClose={close}
      title={t('addDialog.title')}
      size="md"
      onPrimary={submit}
      footer={
        <>
          <Button variant="secondary" disabled={busy} onClick={close}>
            {t('addDialog.cancel')}
          </Button>
          <Button
            variant="primary"
            loading={addMutation.isPending || tracked.active}
            onClick={submit}
          >
            {t('addDialog.submit')}
          </Button>
        </>
      }
    >
      <form
        aria-label={t('addDialog.title')}
        className="flex flex-col gap-3"
        onSubmit={(event) => {
          event.preventDefault()
          submit()
        }}
      >
        <Field
          label={t('addDialog.nameLabel')}
          hint={t('addDialog.nameHint')}
          error={nameError}
        >
          <Input
            mono
            autoComplete="off"
            spellCheck={false}
            value={form.name}
            disabled={busy}
            aria-invalid={nameError !== undefined ? true : undefined}
            onChange={(event) => update('name', event.target.value)}
          />
        </Field>

        <fieldset className="flex flex-col gap-2">
          <legend className="mb-1 font-medium">
            {t('addDialog.kindLabel')}
          </legend>
          <div className="flex flex-wrap gap-4">
            <Radio
              label={t('addDialog.kindUrl')}
              name="mcp-add-kind"
              inputProps={{
                value: 'url',
                checked: form.kind === 'url',
                disabled: busy,
                onChange: () =>
                  setForm((previous) => ({
                    ...previous,
                    kind: 'url',
                    command: '',
                    argsText: '',
                    workingDir: '',
                  })),
              }}
            />
            <Radio
              label={t('addDialog.kindCommand')}
              name="mcp-add-kind"
              inputProps={{
                value: 'command',
                checked: form.kind === 'command',
                disabled: busy,
                onChange: () =>
                  setForm((previous) => ({
                    ...previous,
                    kind: 'command',
                    url: '',
                    local: false,
                    sandboxIdentityHeaders: false,
                    skipSsrfCheck: false,
                  })),
              }}
            />
          </div>
        </fieldset>

        {form.kind === 'url' ? (
          <div className="flex flex-col gap-3">
            <Field
              label={t('addDialog.urlLabel')}
              hint={t('addDialog.urlHint')}
            >
              <Input
                mono
                autoComplete="off"
                spellCheck={false}
                value={form.url}
                disabled={busy}
                onChange={(event) => update('url', event.target.value)}
              />
            </Field>
            <div className="flex flex-col gap-2">
              <Switch
                label={t('addDialog.local')}
                checked={form.local}
                disabled={busy}
                onCheckedChange={(checked) => update('local', checked)}
              />
              <Switch
                label={t('addDialog.sandboxIdentityHeaders')}
                checked={form.sandboxIdentityHeaders}
                disabled={busy}
                onCheckedChange={(checked) =>
                  update('sandboxIdentityHeaders', checked)
                }
              />
              <div className="flex flex-col gap-1.5">
                <Switch
                  label={t('addDialog.skipSsrfCheck')}
                  checked={form.skipSsrfCheck}
                  disabled={busy}
                  onCheckedChange={(checked) =>
                    update('skipSsrfCheck', checked)
                  }
                />
                <p className="sbx-muted m-0 max-w-[70ch] text-sm">
                  {t('addDialog.skipSsrfCheckHint')}
                </p>
                {form.skipSsrfCheck ? (
                  <p
                    role="note"
                    className="m-0 max-w-[70ch] rounded-sm border border-warning bg-surface-2 px-3 py-2 text-sm text-warning"
                  >
                    {t('addDialog.skipSsrfCheckWarning')}
                  </p>
                ) : null}
              </div>
            </div>
          </div>
        ) : (
          <div className="flex flex-col gap-3">
            <p role="note" className="m-0 max-w-[70ch] text-sm text-warning">
              {t('addDialog.commandWarning')}
            </p>
            <Field
              label={t('addDialog.commandLabel')}
              hint={t('addDialog.commandHint')}
            >
              <Input
                mono
                autoComplete="off"
                spellCheck={false}
                value={form.command}
                disabled={busy}
                onChange={(event) => update('command', event.target.value)}
              />
            </Field>
            <Field
              label={t('addDialog.argsLabel')}
              hint={t('addDialog.argsHint')}
            >
              <FormTextArea
                mono
                rows={3}
                spellCheck={false}
                value={form.argsText}
                disabled={busy}
                onChange={(event) => update('argsText', event.target.value)}
              />
            </Field>
            <Field
              label={t('addDialog.workingDirLabel')}
              hint={t('addDialog.workingDirHint')}
            >
              <Input
                mono
                autoComplete="off"
                spellCheck={false}
                value={form.workingDir}
                disabled={busy}
                onChange={(event) => update('workingDir', event.target.value)}
              />
            </Field>
          </div>
        )}

        <details className="rounded-sm border border-border p-3">
          <summary className="cursor-pointer text-sm font-medium">
            {t('addDialog.additional')}
          </summary>
          <div className="mt-3 flex flex-col gap-3">
            <Field label={t('addDialog.clientIdLabel')}>
              <Input
                mono
                autoComplete="off"
                spellCheck={false}
                value={form.clientId}
                disabled={busy}
                onChange={(event) => update('clientId', event.target.value)}
              />
            </Field>
            <Field label={t('addDialog.oauthAuthorizationServerLabel')}>
              <Input
                mono
                autoComplete="off"
                spellCheck={false}
                value={form.oauthAuthorizationServer}
                disabled={busy}
                onChange={(event) =>
                  update('oauthAuthorizationServer', event.target.value)
                }
              />
            </Field>
            <Field
              label={t('addDialog.scopesLabel')}
              hint={t('addDialog.scopesHint')}
            >
              <Input
                mono
                autoComplete="off"
                spellCheck={false}
                value={form.scopesText}
                disabled={busy}
                onChange={(event) => update('scopesText', event.target.value)}
              />
            </Field>
            <Field label={t('addDialog.resourceLabel')}>
              <Input
                mono
                autoComplete="off"
                spellCheck={false}
                value={form.resource}
                disabled={busy}
                onChange={(event) => update('resource', event.target.value)}
              />
            </Field>
          </div>
        </details>

        {otherError !== null ? (
          <p role="alert" className="m-0 text-sm text-danger">
            {otherError}
          </p>
        ) : null}

        {submitError ? (
          <ApiErrorCard
            title={t('addDialog.failed')}
            error={submitError}
            namespaces={['mcp', 'common']}
          />
        ) : null}

        {currentOperation ? (
          <div className="flex flex-col gap-2">
            {tracked.active ? (
              <p role="status" className="sbx-muted m-0 text-sm">
                {t('addDialog.running')}
              </p>
            ) : null}
            <OperationSummary operation={currentOperation} />
          </div>
        ) : null}
      </form>
    </Dialog>
  )
}
