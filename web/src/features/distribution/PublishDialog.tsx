// Диалог публикации таров в GitHub Release (T-3.5.2, FR-DST-05): статус
// GitHub CLI (наличие gh и вход), выбор нескольких таров, репозиторий, тег
// (по умолчанию v<имя>-<версия> первого выбранного тара), название и заметки.
// Существующий тег (release.tag_exists) требует ввода тега для подтверждения
// и повтора с replace: true, confirmedTag. Операция dist.publish идёт с
// прогрессом загрузки по байтам.

import { useState, type ComponentProps } from 'react'
import { useTranslation } from 'react-i18next'

import type {
  ErrorBody,
  Operation,
  TarPublishBody,
  TarView,
} from '@/shared/api/contracts'
import { MAX_PUBLISH_TARS } from '@/shared/api/domains/distribution'
import { ApiErrorCard } from '@/features/network/ApiErrorCard'
import { hintText } from '@/features/shell/message-text'
import { LoadingState } from '@/features/shell/states'
import { cn } from '@/shared/lib/cn'
import { formatNumber } from '@/shared/lib/format'
import { Button } from '@/shared/ui/button'
import { Checkbox } from '@/shared/ui/checkbox'
import { Dialog } from '@/shared/ui/dialog'
import { Field, useFieldAria } from '@/shared/ui/field'
import { Input } from '@/shared/ui/input'

import { distributionErrorBody } from './error-body'
import { usePublishTars, useReleaseStatus } from './use-distribution'

/** Черновик публикации — для повтора при перезаписи существующего тега */
export interface PublishDraft {
  names: string[]
  repository: string
  tag: string
  title: string
  notes: string
}

export interface PublishDialogProps {
  open: boolean
  tars: readonly TarView[]
  /** Тар, с которого открыт диалог: выбран и даёт тег по умолчанию */
  initialName: string | null
  /** Черновик прошлой попытки (повтор при перезаписи тега) */
  initialDraft?: PublishDraft | null
  /** Существующий тег, требующий подтверждения перезаписи */
  existingTag?: string | null
  onClose: () => void
  /** Операция подана: строка «Публикую … на GitHub» с прогрессом */
  onStarted: (operation: Operation, draft: PublishDraft) => void
}

/** Тег по умолчанию: v<имя>-<версия> тара (имя файла без .tar) */
function defaultPublishTag(tar: TarView): string {
  return `v${tar.name.replace(/\.tar$/i, '')}`
}

/** Многострочное поле в стиле Input дизайн-системы */
function NotesArea({
  mono = false,
  className,
  ...props
}: ComponentProps<'textarea'> & { mono?: boolean }) {
  const field = useFieldAria()
  return (
    <textarea
      data-slot="textarea"
      id={field?.inputId}
      aria-describedby={props['aria-describedby'] ?? field?.describedBy}
      className={cn(
        'min-h-16 w-full rounded-xs border border-border-strong bg-surface px-2 py-1 text-md text-fg transition-colors duration-120 outline-none placeholder:text-fg-subtle',
        'disabled:cursor-default disabled:border-border disabled:bg-surface-2 disabled:text-fg-subtle',
        mono && 'font-mono',
        className,
      )}
      {...props}
    />
  )
}

function StatusNotice({
  title,
  description,
  hint,
  recheckLabel,
  onRecheck,
}: {
  title: string
  description: string
  hint: string
  recheckLabel: string
  onRecheck: () => void
}) {
  return (
    <div className="flex flex-col items-start gap-2 rounded-xs border border-border bg-surface-2 p-3">
      <p className="m-0 font-medium">{title}</p>
      <p className="sbx-muted m-0 text-md">{description}</p>
      <p className="m-0 text-md">{hint}</p>
      <Button variant="secondary" size="sm" onClick={onRecheck}>
        {recheckLabel}
      </Button>
    </div>
  )
}

export function PublishDialog({
  open,
  tars,
  initialName,
  initialDraft,
  existingTag,
  onClose,
  onStarted,
}: PublishDialogProps) {
  const { t, i18n } = useTranslation(['distribution', 'common'])
  const statusQuery = useReleaseStatus(open)
  const publish = usePublishTars()

  const initialNames = initialDraft?.names ?? (initialName ? [initialName] : [])
  const availableNames = new Set(tars.map((tar) => tar.name))
  const [selected, setSelected] = useState<Set<string>>(
    () => new Set(initialNames.filter((name) => availableNames.has(name))),
  )
  const firstInitial = tars.find((tar) => selected.has(tar.name))
  const [repository, setRepository] = useState(initialDraft?.repository ?? '')
  const [tag, setTag] = useState(
    initialDraft?.tag ?? (firstInitial ? defaultPublishTag(firstInitial) : ''),
  )
  const [tagTouched, setTagTouched] = useState(
    initialDraft !== null && initialDraft !== undefined,
  )
  const [title, setTitle] = useState(initialDraft?.title ?? '')
  const [notes, setNotes] = useState(initialDraft?.notes ?? '')
  const [replaceTag, setReplaceTag] = useState<string | null>(
    existingTag ?? null,
  )
  const [confirmTag, setConfirmTag] = useState('')
  const [submitError, setSubmitError] = useState<ErrorBody | null>(null)

  const status = statusQuery.data
  const ready = status?.available === true && status.loggedIn === true
  const replacing = replaceTag !== null
  const canSubmit =
    ready &&
    selected.size > 0 &&
    repository.trim() !== '' &&
    tag.trim() !== '' &&
    !publish.isPending &&
    (!replacing || confirmTag.trim() === replaceTag)

  const toggleTar = (name: string, checked: boolean) => {
    if (checked && selected.size >= MAX_PUBLISH_TARS) return
    const next = new Set(selected)
    if (checked) next.add(name)
    else next.delete(name)
    setSelected(next)
    if (!tagTouched) {
      const first = tars.find((tar) => next.has(tar.name))
      setTag(first ? defaultPublishTag(first) : '')
    }
    setSubmitError(null)
  }

  const submit = () => {
    if (!canSubmit) return
    setSubmitError(null)
    const names = tars
      .filter((tar) => selected.has(tar.name))
      .map((tar) => tar.name)
    const draft: PublishDraft = {
      names,
      repository: repository.trim(),
      tag: tag.trim(),
      title: title.trim(),
      notes: notes.trim(),
    }
    const request: TarPublishBody = {
      names: draft.names,
      repository: draft.repository,
      tag: draft.tag,
      title: draft.title,
      notes: draft.notes,
      replace: replacing,
      ...(replacing ? { confirmedTag: confirmTag.trim() } : {}),
    }
    publish.mutate(request, {
      onSuccess: (operation) => {
        onStarted(operation, draft)
      },
      onError: (cause) => {
        const errorBody = distributionErrorBody(cause)
        if (errorBody.code === 'release.tag_exists') {
          const tagParam = errorBody.params?.tag
          setReplaceTag(
            typeof tagParam === 'string' && tagParam !== ''
              ? tagParam
              : draft.tag,
          )
          setConfirmTag('')
          setSubmitError(null)
          return
        }
        setSubmitError(errorBody)
      },
    })
  }

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={t('tars.publishDialogTitle')}
      size="md"
      onPrimary={submit}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            {t('common:actions.cancel')}
          </Button>
          <Button
            variant={replacing ? 'destructive' : 'primary'}
            disabled={!canSubmit}
            loading={publish.isPending}
            onClick={submit}
          >
            {replacing
              ? t('tars.publishReplaceConfirm')
              : t('tars.publishConfirm')}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        <p className="sbx-muted m-0 text-md">{t('tars.publishDialogHint')}</p>
        {submitError ? (
          <ApiErrorCard
            title={t('tars.publishFailed')}
            error={submitError}
            namespaces={['distribution']}
          />
        ) : null}
        {statusQuery.isPending ? (
          <LoadingState label={t('tars.publishStatusLoading')} />
        ) : statusQuery.isError ? (
          <div className="flex flex-col items-start gap-2">
            <ApiErrorCard
              title={t('tars.publishStatusFailed')}
              error={distributionErrorBody(statusQuery.error)}
              namespaces={['distribution']}
            />
            <Button
              variant="secondary"
              size="sm"
              onClick={() => void statusQuery.refetch()}
            >
              {t('tars.publishRecheck')}
            </Button>
          </div>
        ) : status && !status.available ? (
          <StatusNotice
            title={t('tars.publishGhMissingTitle')}
            description={t('tars.publishGhMissingDescription')}
            hint={hintText(i18n, 'release.hint.install_gh')}
            recheckLabel={t('tars.publishRecheck')}
            onRecheck={() => void statusQuery.refetch()}
          />
        ) : status && !status.loggedIn ? (
          <StatusNotice
            title={t('tars.publishNotLoggedInTitle')}
            description={t('tars.publishNotLoggedInDescription')}
            hint={hintText(i18n, 'release.hint.login')}
            recheckLabel={t('tars.publishRecheck')}
            onRecheck={() => void statusQuery.refetch()}
          />
        ) : (
          <>
            <p className="sbx-muted m-0 text-md">
              {status?.account
                ? t('tars.publishAccount', { account: status.account })
                : t('tars.publishLoggedIn')}
            </p>
            {replaceTag !== null ? (
              <section
                aria-label={t('tars.publishReplaceTitle')}
                className="flex flex-col gap-2 rounded-xs border border-warning bg-surface p-3"
              >
                <h3 className="m-0 text-md font-medium">
                  {t('tars.publishReplaceTitle')}
                </h3>
                <p className="sbx-muted m-0 text-md">
                  {t('tars.publishReplaceDescription', { tag: replaceTag })}
                </p>
                <p className="m-0 text-md font-medium">
                  {t('tars.publishReplaceDelete', { tag: replaceTag })}
                </p>
                <Field
                  label={t('tars.publishReplaceLabel')}
                  hint={t('tars.publishReplaceHint', { tag: replaceTag })}
                >
                  <Input
                    mono
                    autoComplete="off"
                    spellCheck={false}
                    value={confirmTag}
                    onChange={(event) => {
                      setConfirmTag(event.target.value)
                      setSubmitError(null)
                    }}
                  />
                </Field>
              </section>
            ) : null}
            <fieldset
              disabled={replacing}
              className="m-0 flex min-w-0 flex-col gap-3 border-0 p-0"
            >
              <div className="flex flex-col gap-1">
                <span className="font-medium">
                  {t('tars.publishTarsLabel')}
                </span>
                <p className="sbx-muted m-0 text-sm">
                  {t('tars.publishTarsHint')}
                </p>
                <ul className="m-0 flex max-h-40 list-none flex-col gap-1 overflow-y-auto p-0">
                  {tars.map((tar) => (
                    <li key={tar.name} data-tar-name={tar.name}>
                      <Checkbox
                        label={<span className="sbx-mono">{tar.name}</span>}
                        inputProps={{
                          checked: selected.has(tar.name),
                          disabled:
                            replacing ||
                            (!selected.has(tar.name) &&
                              selected.size >= MAX_PUBLISH_TARS),
                          onChange: (event) => {
                            toggleTar(tar.name, event.target.checked)
                          },
                        }}
                      />
                    </li>
                  ))}
                </ul>
                <p className="sbx-muted m-0 text-sm">
                  {t('tars.publishLimit', {
                    count: formatNumber(selected.size, {
                      lang: i18n.language,
                    }),
                    limit: formatNumber(MAX_PUBLISH_TARS, {
                      lang: i18n.language,
                    }),
                  })}
                </p>
              </div>
              <Field
                label={t('tars.publishRepository')}
                hint={t('tars.publishRepositoryHint')}
              >
                <Input
                  mono
                  autoComplete="off"
                  spellCheck={false}
                  value={repository}
                  placeholder={t('tars.publishRepositoryPlaceholder')}
                  onChange={(event) => {
                    setRepository(event.target.value)
                    setSubmitError(null)
                  }}
                />
              </Field>
              <Field
                label={t('tars.publishTag')}
                hint={t('tars.publishTagHint')}
              >
                <Input
                  mono
                  autoComplete="off"
                  spellCheck={false}
                  value={tag}
                  onChange={(event) => {
                    setTag(event.target.value)
                    setTagTouched(true)
                    setSubmitError(null)
                  }}
                />
              </Field>
              <Field
                label={t('tars.publishTitle')}
                hint={t('tars.publishTitleHint')}
              >
                <Input
                  autoComplete="off"
                  value={title}
                  onChange={(event) => {
                    setTitle(event.target.value)
                    setSubmitError(null)
                  }}
                />
              </Field>
              <Field
                label={t('tars.publishNotes')}
                hint={t('tars.publishNotesHint')}
              >
                <NotesArea
                  value={notes}
                  onChange={(event) => {
                    setNotes(event.target.value)
                    setSubmitError(null)
                  }}
                />
              </Field>
            </fieldset>
          </>
        )}
      </div>
    </Dialog>
  )
}
