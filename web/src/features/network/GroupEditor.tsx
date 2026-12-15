// Редактор сетевой группы (T-1.8.2, FR-LIB-03/04): заголовок, комментарий,
// хосты построчно с проверкой при вводе, адрес проверки. Сохранение через
// API с показом ошибок по строкам; удаление с проверкой ссылок (FR-LIB-03).
// Внешняя часть читает документ запросом, внутренняя форма держит черновик
// в состоянии — setState только в обработчиках событий.

import { ArrowLeft } from 'lucide-react'
import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useQuery, useQueryClient } from '@tanstack/react-query'

import { ApiError } from '@/shared/api'
import type { ErrorBody } from '@/shared/api/contracts'
import { ErrorState } from '@/features/shell/states'
import { Button } from '@/shared/ui/button'
import { ConfirmDialog } from '@/shared/ui/confirm-dialog'
import { Field } from '@/shared/ui/field'
import { Input } from '@/shared/ui/input'

import { ApiErrorCard } from './ApiErrorCard'
import { deleteNetworkGroup, readNetworkGroup, saveNetworkGroup } from './api'
import { collectHostIssues } from './host-entry'
import { HostLines } from './HostLines'
import { issueText } from './issue-text'
import {
  emptyGroupDocument,
  normalizeGroupDocument,
  type NetworkGroupDocument,
} from './model'

export interface GroupEditorProps {
  /** Имя файла группы (groups/<имя>.yaml) */
  id: string
  /** Новая группа: документ пуст, сохранение создаёт файл */
  isNew?: boolean
  onBack: () => void
}

/** Ошибки сохранения, привязанные к местам формы: строки хостов и поля */
interface ServerIssues {
  lines: Map<number, string>
  fields: Map<string, string>
  rest: ErrorBody | null
}

function mapServerDetails(body: ErrorBody): ServerIssues {
  const lines = new Map<number, string>()
  const fields = new Map<string, string>()
  const details: ErrorBody['details'] = []
  for (const detail of body.details ?? []) {
    const key = detail.key ?? ''
    const hostIndex = /^hosts\.(\d+)$/.exec(key)?.[1]
    if (hostIndex !== undefined) {
      lines.set(Number(hostIndex), detail.code)
      continue
    }
    if (key === 'title' || key === 'comment' || key === 'probe') {
      fields.set(key, detail.code)
      continue
    }
    details.push(detail)
  }
  return {
    lines,
    fields,
    rest: details.length > 0 ? { ...body, details } : null,
  }
}

export function GroupEditor({ id, isNew = false, onBack }: GroupEditorProps) {
  const { t } = useTranslation('network')
  const query = useQuery({
    queryKey: ['library', 'network', 'group', id],
    queryFn: () => readNetworkGroup(id),
    enabled: !isNew,
  })

  if (isNew) {
    return (
      <GroupForm
        id={id}
        isNew
        initial={emptyGroupDocument('')}
        initialHash={undefined}
        onBack={onBack}
      />
    )
  }
  if (query.isPending) {
    return (
      <div
        className="sbx-skeleton h-40"
        role="status"
        aria-label={t('editor.loading')}
      />
    )
  }
  if (query.isError) {
    return (
      <div className="flex flex-col gap-4">
        <div className="flex items-center gap-3">
          <Button variant="ghost" size="sm" onClick={onBack}>
            <ArrowLeft aria-hidden />
            {t('editor.back')}
          </Button>
        </div>
        {query.error instanceof ApiError ? (
          <ApiErrorCard
            title={t('editor.loadFailed')}
            error={query.error.body}
          />
        ) : (
          <ErrorState error={query.error} retry={() => void query.refetch()} />
        )}
      </div>
    )
  }
  return (
    <GroupForm
      id={id}
      initial={query.data.document as unknown as NetworkGroupDocument}
      initialHash={query.data.hash}
      onBack={onBack}
    />
  )
}

interface GroupFormProps {
  id: string
  isNew?: boolean
  initial: NetworkGroupDocument
  initialHash?: string
  onBack: () => void
}

function GroupForm({
  id,
  isNew = false,
  initial,
  initialHash,
  onBack,
}: GroupFormProps) {
  const { t, i18n } = useTranslation('network')
  const queryClient = useQueryClient()

  const [draft, setDraft] = useState<NetworkGroupDocument>(initial)
  const [baseHash, setBaseHash] = useState<string | undefined>(initialHash)
  const [saving, setSaving] = useState(false)
  const [serverIssues, setServerIssues] = useState<ServerIssues | null>(null)
  const [saveError, setSaveError] = useState<ErrorBody | null>(null)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [deleteError, setDeleteError] = useState<ErrorBody | null>(null)

  // Проверка при вводе (FR-LIB-04): те же правила, что в check_host_entry ядра
  const clientIssues = useMemo(() => {
    const title = draft.title.trim()
    const probe = draft.probe?.trim() ?? ''
    return {
      title:
        title === ''
          ? t('editor.titleRequired')
          : title.length > 120
            ? t('editor.titleTooLong')
            : null,
      comment:
        (draft.comment ?? '').length > 500 ? t('editor.commentTooLong') : null,
      probe:
        probe !== '' && /^https?:\/\//.test(probe) === false
          ? issueText(i18n, { code: 'probe.invalid', params: { value: probe } })
          : null,
      hostsHaveErrors: collectHostIssues(draft.hosts).hasErrors,
    }
  }, [draft, t, i18n])

  const invalid =
    clientIssues.title !== null ||
    clientIssues.comment !== null ||
    clientIssues.probe !== null ||
    clientIssues.hostsHaveErrors

  const save = async () => {
    setSaving(true)
    setServerIssues(null)
    setSaveError(null)
    try {
      const saved = await saveNetworkGroup(
        id,
        normalizeGroupDocument(draft),
        isNew ? undefined : baseHash,
      )
      setDraft(saved.document as unknown as NetworkGroupDocument)
      setBaseHash(saved.hash)
      await queryClient.invalidateQueries({ queryKey: ['library'] })
    } catch (error) {
      if (error instanceof ApiError) {
        if (error.body.code === 'library.validation_failed') {
          setServerIssues(mapServerDetails(error.body))
        } else {
          setSaveError(error.body)
        }
      } else {
        setSaveError({
          code: 'api.unknown',
          technical: String(error),
          details: [],
          hints: [],
        })
      }
    } finally {
      setSaving(false)
    }
  }

  const confirmDeletion = async () => {
    try {
      await deleteNetworkGroup(id)
      setConfirmDelete(false)
      await queryClient.invalidateQueries({ queryKey: ['library'] })
      onBack()
    } catch (error) {
      // Группу в использовании не удаляем: список ссылающихся — над формой
      setConfirmDelete(false)
      setDeleteError(
        error instanceof ApiError
          ? error.body
          : {
              code: 'api.unknown',
              technical: String(error),
              details: [],
              hints: [],
            },
      )
    }
  }

  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(event) => {
        event.preventDefault()
        if (!invalid && !saving) void save()
      }}
    >
      <div className="flex flex-wrap items-center gap-3">
        <Button variant="ghost" size="sm" type="button" onClick={onBack}>
          <ArrowLeft aria-hidden />
          {t('editor.back')}
        </Button>
        <h1 className="m-0 flex-1 text-lg font-semibold">
          {isNew ? t('editor.newTitle') : draft.title || id}
        </h1>
        <Button
          variant="secondary"
          type="button"
          onClick={() => setConfirmDelete(true)}
          disabled={isNew}
        >
          {t('editor.delete')}
        </Button>
        <Button
          type="submit"
          variant="primary"
          loading={saving}
          disabled={invalid}
        >
          {t('editor.save')}
        </Button>
      </div>
      <p className="sbx-mono sbx-muted m-0 text-base">{`groups/${id}.yaml`}</p>

      {saveError ? (
        <ApiErrorCard title={t('editor.saveFailed')} error={saveError} />
      ) : null}
      {serverIssues?.rest ? (
        <ApiErrorCard
          title={t('editor.saveFailed')}
          error={serverIssues.rest}
        />
      ) : null}
      {deleteError ? (
        <ApiErrorCard title={t('editor.deleteFailed')} error={deleteError} />
      ) : null}
      {invalid ? (
        <p role="status" className="m-0 text-md text-warning">
          {t('editor.fixBeforeSave')}
        </p>
      ) : null}

      <div className="flex max-w-xl flex-col gap-4">
        <Field
          label={t('editor.titleLabel')}
          hint={t('editor.titleHint')}
          error={
            clientIssues.title ??
            (serverIssues?.fields.has('title')
              ? issueText(i18n, {
                  code: serverIssues.fields.get('title') as string,
                })
              : null)
          }
        >
          <Input
            value={draft.title}
            maxLength={120}
            aria-invalid={clientIssues.title ? true : undefined}
            onChange={(event) =>
              setDraft({ ...draft, title: event.target.value })
            }
          />
        </Field>
        <Field
          label={t('editor.commentLabel')}
          hint={t('editor.commentHint')}
          error={
            clientIssues.comment ??
            (serverIssues?.fields.has('comment')
              ? issueText(i18n, {
                  code: serverIssues.fields.get('comment') as string,
                })
              : null)
          }
        >
          <Input
            value={draft.comment ?? ''}
            maxLength={500}
            onChange={(event) =>
              setDraft({ ...draft, comment: event.target.value })
            }
          />
        </Field>
        <HostLines
          entries={draft.hosts.length > 0 ? draft.hosts : ['']}
          label={t('editor.hostsLabel')}
          hint={t('editor.hostsHint')}
          placeholder="example.com"
          onChange={(hosts) => {
            setDraft({ ...draft, hosts })
            setServerIssues(null)
          }}
          serverErrors={serverIssues?.lines}
        />
        <Field
          label={t('editor.probeLabel')}
          hint={t('editor.probeHint')}
          error={
            clientIssues.probe ??
            (serverIssues?.fields.has('probe')
              ? issueText(i18n, {
                  code: serverIssues.fields.get('probe') as string,
                })
              : null)
          }
        >
          <Input
            mono
            value={draft.probe ?? ''}
            placeholder="https://example.com/healthz"
            aria-invalid={clientIssues.probe ? true : undefined}
            onChange={(event) =>
              setDraft({ ...draft, probe: event.target.value })
            }
          />
        </Field>
      </div>

      <ConfirmDialog
        open={confirmDelete}
        onClose={() => setConfirmDelete(false)}
        onConfirm={() => void confirmDeletion()}
        destructive
        requireName={id}
        title={t('delete.title', { id })}
        description={t('delete.description')}
        consequences={[
          t('delete.consequenceFile', { file: `groups/${id}.yaml` }),
        ]}
        nameLabel={t('delete.nameLabel', { id })}
        confirmLabel={t('editor.delete')}
      />
    </form>
  )
}
