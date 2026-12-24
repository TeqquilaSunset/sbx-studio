// Редактор сетевой группы (T-1.8.2, FR-LIB-03/04): заголовок, комментарий,
// хосты построчно с проверкой при вводе, адрес проверки. Сохранение через
// API с показом ошибок по строкам; удаление с проверкой ссылок (FR-LIB-03).
// Внешняя часть читает документ запросом, внутренняя форма хранит черновик
// в хранилище черновиков (T-3.12.18) и полосу действий внизу (T-3.12.19).
// Внешнее изменение файла при несохранённых правках — баннер с различиями (FR-LIB-06).

import { ArrowLeft } from 'lucide-react'
import { useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useQuery, useQueryClient } from '@tanstack/react-query'

import { ApiError } from '@/shared/api'
import type {
  DocumentEnvelope,
  ErrorBody,
  SourceFile,
} from '@/shared/api/contracts'
import { readFileSource } from '@/features/images/api'
import { useDraftForm } from '@/features/shell/use-draft-form'
import { DiffDialog } from '@/shared/ui/diff-dialog'
import { ErrorState } from '@/features/shell/states'
import { Button } from '@/shared/ui/button'
import { ConfirmDialog } from '@/shared/ui/confirm-dialog'
import { Field } from '@/shared/ui/field'
import { FormActionBar } from '@/shared/ui/form-action-bar'
import { Input } from '@/shared/ui/input'
import { useTouchedFields } from '@/shared/lib/use-touched-fields'

import { ApiErrorCard } from './ApiErrorCard'
import { deleteNetworkGroup, readNetworkGroup, saveNetworkGroup } from './api'
import { collectHostIssues } from './host-entry'
import { HostLines } from './HostLines'
import { issueText } from './issue-text'
import { ExternalChangeBanner } from '@/features/library/ExternalChangeBanner'
import { useExternalChange } from '@/features/library/use-external-change'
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

// Предупреждения списка хостов не мешают сохранению и не считаются ошибками
const WARNING_CODES = new Set(['host.duplicate', 'host.covered'])

/** Загрузка редактора: документ той версии, с которой прочитан исходник */
interface GroupLoad {
  envelope: DocumentEnvelope
  /** Исходник файла; null — прочитать не удалось */
  source: SourceFile | null
}

export function GroupEditor({ id, isNew = false, onBack }: GroupEditorProps) {
  const { t } = useTranslation('network')
  const query = useQuery({
    queryKey: ['library', 'network', 'group', id],
    queryFn: async (): Promise<GroupLoad> => {
      const envelope = await readNetworkGroup(id)
      // Исходник той же версии — база различий при внешнем изменении (FR-LIB-06)
      const source = await readFileSource(`groups/${id}.yaml`).catch(() => null)
      return { envelope, source }
    },
    enabled: !isNew,
  })

  if (isNew) {
    return (
      <GroupForm
        id={id}
        isNew
        initialDocument={emptyGroupDocument('')}
        initialHash={undefined}
        initialSource={null}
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
      initialDocument={
        query.data.envelope.document as unknown as NetworkGroupDocument
      }
      initialHash={query.data.envelope.hash}
      initialSource={query.data.source}
      onBack={onBack}
    />
  )
}

interface GroupFormProps {
  id: string
  isNew?: boolean
  /** Документ загруженной группы; для новой — пустой документ */
  initialDocument: NetworkGroupDocument
  initialHash?: string
  /** Исходник версии, из которой загружена форма (для различий) */
  initialSource: SourceFile | null
  onBack: () => void
}

function GroupForm({
  id,
  isNew = false,
  initialDocument,
  initialHash,
  initialSource,
  onBack,
}: GroupFormProps) {
  const { t, i18n } = useTranslation('network')
  const queryClient = useQueryClient()

  const form = useDraftForm<NetworkGroupDocument>({
    formKey: 'network-group',
    draftKey: isNew ? 'new' : id,
    saved: isNew ? null : initialDocument,
    initial: emptyGroupDocument(''),
  })
  const draft = form.value
  const fields = useTouchedFields()

  const [baseHash, setBaseHash] = useState<string | undefined>(initialHash)
  // Исходник версии, из которой загружена форма: база диалога различий
  const [baseText, setBaseText] = useState<string | null>(
    initialSource?.content ?? null,
  )
  const [serverIssues, setServerIssues] = useState<ServerIssues | null>(null)
  const [saveError, setSaveError] = useState<ErrorBody | null>(null)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [deleteError, setDeleteError] = useState<ErrorBody | null>(null)
  const [diffOpen, setDiffOpen] = useState(false)
  const titleInputRef = useRef<HTMLInputElement>(null)
  const commentInputRef = useRef<HTMLInputElement>(null)
  const probeInputRef = useRef<HTMLInputElement>(null)
  const hostInputsRef = useRef<(HTMLInputElement | null)[]>([])

  const sourcePath = `groups/${id}.yaml`

  // FR-LIB-06: файл изменён вне приложения — баннер при несохранённых правках
  const { external, keepMine, reload, markLoaded } = useExternalChange({
    isNew,
    currentHash: initialHash,
    currentDocument: initialDocument,
    currentSource: initialSource,
    dirty: form.dirty,
    onLoadVersion: (version) => {
      form.markSaved(version.document)
      setBaseHash(version.hash)
      setBaseText(version.source?.content ?? null)
      setServerIssues(null)
      fields.reset()
    },
  })

  // Текущий файл для диалога различий; читается при открытом диалоге
  const currentSource = useQuery({
    queryKey: ['library', 'source', sourcePath],
    queryFn: () => readFileSource(sourcePath),
    enabled: diffOpen,
  })

  // Проверка при вводе (FR-LIB-04): те же правила, что в check_host_entry ядра
  const hostIssues = useMemo(
    () => collectHostIssues(draft.hosts),
    [draft.hosts],
  )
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
      hostsHaveErrors: hostIssues.hasErrors,
    }
  }, [draft, hostIssues, t, i18n])

  const invalid =
    clientIssues.title !== null ||
    clientIssues.comment !== null ||
    clientIssues.probe !== null ||
    clientIssues.hostsHaveErrors

  const hostErrorCount = useMemo(() => {
    let count = 0
    for (const rules of hostIssues.byIndex.values()) {
      for (const rule of rules) {
        if (!WARNING_CODES.has(rule.code)) count += 1
      }
    }
    return count
  }, [hostIssues])

  const fieldErrorCount =
    (clientIssues.title !== null ? 1 : 0) +
    (clientIssues.comment !== null ? 1 : 0) +
    (clientIssues.probe !== null ? 1 : 0)
  const errorCount = invalid ? fieldErrorCount + hostErrorCount : 0

  const firstHostErrorIndex = useMemo(() => {
    for (let index = 0; index < draft.hosts.length; index += 1) {
      const rules = hostIssues.byIndex.get(index) ?? []
      if (rules.some((rule) => !WARNING_CODES.has(rule.code))) return index
    }
    return -1
  }, [draft.hosts, hostIssues])

  /** Переход к первой ошибочной записи: поля формы, затем строки хостов */
  const focusFirstError = () => {
    fields.markSubmitted()
    if (clientIssues.title) {
      titleInputRef.current?.focus()
      return
    }
    if (clientIssues.comment) {
      commentInputRef.current?.focus()
      return
    }
    if (firstHostErrorIndex >= 0) {
      hostInputsRef.current[firstHostErrorIndex]?.focus()
      return
    }
    if (clientIssues.probe) probeInputRef.current?.focus()
  }

  const save = async () => {
    form.setSaving(true)
    setServerIssues(null)
    setSaveError(null)
    try {
      const saved = await saveNetworkGroup(
        id,
        normalizeGroupDocument(draft),
        isNew ? undefined : baseHash,
      )
      form.markSaved(saved.document as unknown as NetworkGroupDocument)
      setBaseHash(saved.hash)
      markLoaded(saved.hash)
      // Исходник сохранённой версии — база будущих различий; хеш проверяется:
      // файл мог измениться снаружи между записью и чтением
      try {
        const source = await readFileSource(sourcePath)
        setBaseText(source.hash === saved.hash ? source.content : null)
      } catch {
        setBaseText(null)
      }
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
          output: '',
        })
      }
    } finally {
      form.setSaving(false)
    }
  }

  /** Отправка формы: сохранение только при допустимых значениях */
  const submit = () => {
    fields.markSubmitted()
    if (!invalid && !form.saving) void save()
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
              output: '',
            },
      )
    }
  }

  return (
    <form
      className="flex min-h-full flex-col gap-4"
      onSubmit={(event) => {
        event.preventDefault()
        submit()
      }}
    >
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="m-0 flex-1 text-xl font-medium tracking-[-0.01em]">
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
      </div>
      <p className="sbx-mono sbx-muted m-0 text-base">{`groups/${id}.yaml`}</p>

      {external ? (
        <ExternalChangeBanner
          file={sourcePath}
          onShowDiff={() => setDiffOpen(true)}
          onReload={reload}
          onKeepMine={keepMine}
        />
      ) : null}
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

      <div className="flex max-w-xl flex-col gap-4">
        <Field
          label={t('editor.titleLabel')}
          required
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
            ref={titleInputRef}
            value={draft.title}
            maxLength={120}
            aria-invalid={clientIssues.title ? true : undefined}
            onChange={(event) => {
              form.set({ title: event.target.value })
            }}
          />
        </Field>
        <Field
          label={t('editor.commentLabel')}
          optional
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
            ref={commentInputRef}
            value={draft.comment ?? ''}
            maxLength={500}
            onChange={(event) => {
              form.set({ comment: event.target.value })
            }}
          />
        </Field>
        <HostLines
          entries={draft.hosts.length > 0 ? draft.hosts : ['']}
          label={t('editor.hostsLabel')}
          hint={t('editor.hostsHint')}
          placeholder="example.com"
          showError={(index) => fields.showError(`host.${index}`)}
          onLineTouched={(index) => fields.touch(`host.${index}`)}
          onChange={(hosts) => {
            form.set({ hosts })
            setServerIssues(null)
          }}
          serverErrors={serverIssues?.lines}
          lineInputsRef={hostInputsRef}
        />
        <Field
          label={t('editor.probeLabel')}
          optional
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
            ref={probeInputRef}
            mono
            value={draft.probe ?? ''}
            placeholder="https://example.com/healthz"
            aria-invalid={clientIssues.probe ? true : undefined}
            onChange={(event) => {
              form.set({ probe: event.target.value })
            }}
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
      <DiffDialog
        open={diffOpen}
        onClose={() => setDiffOpen(false)}
        path={sourcePath}
        baseText={baseText}
        currentText={currentSource.data?.content ?? null}
        loading={currentSource.isPending}
        error={currentSource.isError}
        onRetry={() => void currentSource.refetch()}
      />
      <FormActionBar
        onBack={onBack}
        backAria={t('editor.backAria')}
        submitLabel={t('editor.save')}
        onSubmit={submit}
        disabled={!form.dirty}
        loading={form.saving}
        errorCount={errorCount}
        onErrorClick={focusFirstError}
      />
    </form>
  )
}
