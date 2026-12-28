// Раздел «Навыки агентов» (SC-28, FR-SKL-01…05): список установленных
// навыков из общего хранилища на хосте, обновление (по одному и всех),
// удаление с подтверждением, добавление из git-репозитория с выбором
// доступных навыков при ошибке и импорт с компьютера с предпросмотром.
// Строка-примечание «Экспериментально · Хранилище: …» — команда sbx skills
// помечена экспериментальной; полная фраза — в подсказке. Операции
// показываются общей панелью шагов с журналом; по завершении список
// перечитывается.

import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'

import { ApiError, api, applyOperation } from '@/shared/api'
import type {
  ErrorBody,
  Operation,
  SkillsAddBody,
  SkillsImportBody,
  SkillsView,
  SkillsUpdateBody,
} from '@/shared/api/contracts'
import { formatNumber } from '@/shared/lib/format'
import { useEnvironment } from '@/features/shell/use-environment'
import { EnvironmentNotice } from '@/features/shell/EnvironmentNotice'
import { EmptyState, LoadingState } from '@/features/shell/states'
import { OperationSummary } from '@/features/operations/OperationSummary'
import { useSandboxOperation } from '@/features/sandboxes/use-sandboxes-actions'
import { ApiErrorCard } from '@/features/network/ApiErrorCard'
import { Button } from '@/shared/ui/button'
import { ConfirmDialog } from '@/shared/ui/confirm-dialog'
import { Dialog } from '@/shared/ui/dialog'
import { Field } from '@/shared/ui/field'
import { Input } from '@/shared/ui/input'
import { Switch } from '@/shared/ui/switch'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/shared/ui/table'

function toErrorBody(error: unknown): ErrorBody {
  if (error instanceof ApiError) return error.body
  return {
    code: 'api.unknown',
    params: {},
    technical: error instanceof Error ? error.message : String(error),
    details: [],
    hints: [],
    output: '',
  }
}

function splitNames(text: string): string[] {
  return text
    .split(',')
    .map((part) => part.trim())
    .filter((part) => part !== '')
}

function availableSkills(error: ErrorBody | null): string[] {
  if (error === null || error.code !== 'skills.not_in_repository') return []
  const available = error.params?.available
  if (typeof available !== 'string') return []
  return splitNames(available)
}

const KNOWN_SOURCES = new Set([
  'agents',
  'claude',
  'opencode',
  'copilot',
  'cursor',
  'factory',
])

export function SkillsSection() {
  const { t, i18n } = useTranslation(['skills', 'common'])
  const queryClient = useQueryClient()
  const environment = useEnvironment()

  const listing = useQuery({
    queryKey: ['skills'],
    queryFn: () => api.listSkills(),
    enabled: environment.kind === 'ok',
  })

  const [operation, setOperation] = useState<Operation | null>(null)
  const [actionError, setActionError] = useState<ErrorBody | null>(null)

  // Диалог добавления из репозитория
  const [addOpen, setAddOpen] = useState(false)
  const [repository, setRepository] = useState('')
  const [skillsInput, setSkillsInput] = useState('')
  const [addForce, setAddForce] = useState(false)
  const [addAttempted, setAddAttempted] = useState(false)
  const [addError, setAddError] = useState<ErrorBody | null>(null)

  // Диалог импорта с компьютера
  const [importOpen, setImportOpen] = useState(false)
  const [importForce, setImportForce] = useState(false)
  const [importError, setImportError] = useState<ErrorBody | null>(null)

  // Подтверждение удаления
  const [removeTarget, setRemoveTarget] = useState<string | null>(null)

  const resetAddForm = () => {
    setRepository('')
    setSkillsInput('')
    setAddForce(false)
    setAddAttempted(false)
    setAddError(null)
  }

  const tracked = useSandboxOperation(operation, (done) => {
    void queryClient.invalidateQueries({ queryKey: ['skills'] })
    if (done.type === 'skills.add' && done.status === 'succeeded') {
      setAddOpen(false)
      resetAddForm()
    }
  })

  const updateMutation = useMutation({
    mutationFn: (body: SkillsUpdateBody) => api.updateSkills(body),
    onSuccess: (next) => {
      applyOperation(queryClient, next)
      setOperation(next)
      setActionError(null)
    },
    onError: (error) => {
      setOperation(null)
      setActionError(toErrorBody(error))
    },
  })

  const removeMutation = useMutation({
    mutationFn: (name: string) => api.removeSkill(name),
    onSuccess: (next) => {
      applyOperation(queryClient, next)
      setOperation(next)
      setActionError(null)
    },
    onError: (error) => {
      setOperation(null)
      setActionError(toErrorBody(error))
    },
  })

  const addMutation = useMutation({
    mutationFn: (body: SkillsAddBody) => api.addSkills(body),
    onSuccess: (next) => {
      applyOperation(queryClient, next)
      setOperation(next)
      setAddError(null)
    },
    onError: (error) => {
      setOperation(null)
      setAddError(toErrorBody(error))
    },
  })

  const importMutation = useMutation({
    mutationFn: (body: SkillsImportBody) => api.importSkills(body),
    onSuccess: (next) => {
      applyOperation(queryClient, next)
      setOperation(next)
      setImportError(null)
      setImportOpen(false)
      setImportForce(false)
    },
    onError: (error) => {
      setImportError(toErrorBody(error))
    },
  })

  const importPreview = useQuery({
    queryKey: ['skills', 'import-preview'],
    queryFn: () => api.previewSkillsImport(),
    enabled: importOpen && environment.kind === 'ok',
    staleTime: 0,
  })

  const currentOperation = tracked.current ?? operation
  const busy =
    tracked.active ||
    updateMutation.isPending ||
    removeMutation.isPending ||
    addMutation.isPending ||
    importMutation.isPending

  const addOperationError =
    operation !== null &&
    operation.type === 'skills.add' &&
    tracked.current?.type === 'skills.add' &&
    tracked.current.status === 'failed'
      ? (tracked.current.error ?? addError)
      : addError
  const available = availableSkills(addOperationError)
  const selectedNames = splitNames(skillsInput)

  const openAdd = () => {
    resetAddForm()
    setOperation(null)
    setActionError(null)
    setAddOpen(true)
  }

  const openImport = () => {
    setImportForce(false)
    setImportError(null)
    setOperation(null)
    setActionError(null)
    setImportOpen(true)
  }

  const submitAdd = () => {
    if (addMutation.isPending || tracked.active) return
    if (repository.trim() === '') {
      setAddAttempted(true)
      return
    }
    setAddAttempted(false)
    setAddError(null)
    addMutation.mutate({
      repository: repository.trim(),
      skills: selectedNames,
      force: addForce,
    })
  }

  const chooseAvailable = (name: string) => {
    if (selectedNames.includes(name)) return
    setSkillsInput([...selectedNames, name].join(', '))
  }

  const submitImport = () => {
    if (importMutation.isPending) return
    importMutation.mutate({ force: importForce })
  }

  const sourceLabel = (source: string): string => {
    if (KNOWN_SOURCES.has(source)) {
      return t(`importDialog.sources.${source}`)
    }
    return source === '' ? t('importDialog.sources.unknown') : source
  }

  const successText = (): string | undefined => {
    if (currentOperation?.status !== 'succeeded') return undefined
    const params = currentOperation.title.params ?? {}
    switch (currentOperation.type) {
      case 'skills.add':
        return t('success.add', {
          repository: String(params.repository ?? ''),
        })
      case 'skills.import':
        return t('success.import')
      case 'skills.update':
        return t('success.update')
      case 'skills.remove':
        return t('success.remove', { name: String(params.name ?? '') })
      default:
        return undefined
    }
  }

  if (environment.kind === 'loading') {
    return <LoadingState label={t('loading')} />
  }
  if (environment.kind !== 'ok') {
    return <EnvironmentNotice kind={environment.kind} />
  }

  const renderListing = () => {
    if (listing.isPending) {
      return <LoadingState label={t('loading')} />
    }
    if (listing.isError) {
      if (
        listing.error instanceof ApiError &&
        listing.error.status === 503 &&
        listing.error.body.code === 'system.no_sbx'
      ) {
        return <EnvironmentNotice kind="no_sbx" />
      }
      return (
        <div className="flex flex-col items-start gap-2">
          <p role="alert" className="m-0 text-sm text-danger">
            {t('loadFailed')}
          </p>
          {listing.error instanceof ApiError ? (
            <ApiErrorCard
              title={t('loadFailed')}
              error={listing.error.body}
              namespaces={['skills', 'common']}
            />
          ) : null}
          <Button
            variant="secondary"
            size="sm"
            onClick={() => void listing.refetch()}
          >
            {t('common:actions.retry')}
          </Button>
        </div>
      )
    }
    const view: SkillsView | undefined = listing.data
    if (!view) return null

    const note = (
      <p
        className="sbx-muted m-0 text-sm"
        title={t('experimental.description')}
      >
        {t('experimental.title')} · {t('store')}:{' '}
        <span className="sbx-mono">{view.store ?? t('storeUnknown')}</span>
        <span className="sr-only"> {t('experimental.description')}</span>
      </p>
    )

    if (view.skills.length === 0) {
      return (
        <div className="flex flex-col gap-3">
          {note}
          <EmptyState
            title={t('empty')}
            action={
              <Button variant="primary" disabled={busy} onClick={openAdd}>
                {t('add')}
              </Button>
            }
          />
        </div>
      )
    }

    return (
      <div className="flex flex-col gap-3">
        {note}
        <div className="overflow-x-auto">
          <Table aria-label={t('title')}>
            <TableHeader>
              <TableRow>
                <TableHead scope="col">{t('columnName')}</TableHead>
                <TableHead scope="col">{t('columnActions')}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {view.skills.map((skill) => (
                <TableRow key={skill.name}>
                  <TableCell className="sbx-mono">{skill.name}</TableCell>
                  <TableCell>
                    <div className="flex flex-wrap gap-2">
                      <Button
                        variant="secondary"
                        size="sm"
                        disabled={busy}
                        onClick={() =>
                          updateMutation.mutate({ skills: [skill.name] })
                        }
                      >
                        {t('refresh')}
                      </Button>
                      <Button
                        variant="destructive"
                        size="sm"
                        disabled={busy}
                        onClick={() => setRemoveTarget(skill.name)}
                      >
                        {t('remove')}
                      </Button>
                    </div>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      </div>
    )
  }

  const previewData = importPreview.data
  const installedNames =
    listing.data === undefined
      ? null
      : new Set(listing.data.skills.map((skill) => skill.name))
  const canImport =
    previewData !== undefined && previewData.items.length > 0 && !busy

  return (
    <div className="flex flex-col gap-4">
      <header className="flex flex-wrap items-center gap-3">
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <h1 className="m-0 text-xl font-medium tracking-[-0.01em]">
            {t('title')}
          </h1>
          <p className="sbx-muted m-0 max-w-[70ch] text-md">{t('subtitle')}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant="secondary"
            disabled={busy || (listing.data?.skills.length ?? 0) === 0}
            onClick={() => updateMutation.mutate({ skills: [] })}
          >
            {t('refreshAll')}
          </Button>
          <Button variant="secondary" disabled={busy} onClick={openAdd}>
            {t('add')}
          </Button>
          <Button variant="primary" disabled={busy} onClick={openImport}>
            {t('import')}
          </Button>
        </div>
      </header>

      {actionError ? (
        <ApiErrorCard
          title={t('actionFailed')}
          error={actionError}
          namespaces={['skills', 'common']}
        />
      ) : null}

      {currentOperation ? (
        <OperationSummary
          operation={currentOperation}
          successText={successText()}
        />
      ) : null}

      {renderListing()}

      <Dialog
        open={addOpen}
        onClose={() => {
          if (busy) return
          setAddOpen(false)
          resetAddForm()
          setOperation(null)
        }}
        title={t('addDialog.title')}
        size="md"
        onPrimary={submitAdd}
        footer={
          <>
            <Button
              variant="secondary"
              disabled={busy}
              onClick={() => {
                setAddOpen(false)
                resetAddForm()
                setOperation(null)
              }}
            >
              {t('addDialog.cancel')}
            </Button>
            <Button
              variant="primary"
              loading={addMutation.isPending || busy}
              onClick={submitAdd}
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
            submitAdd()
          }}
        >
          <p className="sbx-muted m-0 text-sm">{t('addDialog.intro')}</p>
          <Field
            label={t('addDialog.repositoryLabel')}
            hint={t('addDialog.repositoryHint')}
            error={
              addAttempted && repository.trim() === ''
                ? t('addDialog.repositoryRequired')
                : undefined
            }
          >
            <Input
              mono
              autoComplete="off"
              spellCheck={false}
              placeholder={t('addDialog.repositoryPlaceholder')}
              value={repository}
              disabled={busy}
              aria-invalid={
                addAttempted && repository.trim() === '' ? true : undefined
              }
              onChange={(event) => setRepository(event.target.value)}
            />
          </Field>
          <Field
            label={t('addDialog.skillsLabel')}
            hint={t('addDialog.skillsHint')}
          >
            <Input
              mono
              autoComplete="off"
              spellCheck={false}
              placeholder={t('addDialog.skillsPlaceholder')}
              value={skillsInput}
              disabled={busy}
              onChange={(event) => setSkillsInput(event.target.value)}
            />
          </Field>
          <Switch
            label={t('addDialog.force')}
            checked={addForce}
            disabled={busy}
            onCheckedChange={setAddForce}
          />
          {busy && operation?.type === 'skills.add' ? (
            <p role="status" className="sbx-muted m-0 text-sm">
              {t('addDialog.running')}
            </p>
          ) : null}
          {addOperationError ? (
            <>
              <ApiErrorCard
                title={t('addDialog.failed')}
                error={addOperationError}
                namespaces={['skills', 'common']}
              />
              {addOperationError.code === 'skills.not_in_repository' ? (
                <div className="flex flex-col gap-2 rounded-sm border border-border p-3">
                  <p className="m-0 text-sm font-medium">
                    {t('addDialog.availableTitle', {
                      skill: String(addOperationError.params?.skill ?? ''),
                    })}
                  </p>
                  {available.length === 0 ? (
                    <p className="sbx-muted m-0 text-sm">
                      {t('addDialog.availableEmpty')}
                    </p>
                  ) : (
                    <div className="flex flex-wrap gap-2">
                      {available.map((name) => (
                        <Button
                          key={name}
                          variant="secondary"
                          size="sm"
                          disabled={busy || selectedNames.includes(name)}
                          aria-label={t('addDialog.chooseAvailable', {
                            name,
                          })}
                          onClick={() => chooseAvailable(name)}
                        >
                          {name}
                        </Button>
                      ))}
                    </div>
                  )}
                  <p className="sbx-muted m-0 text-sm">
                    {t('addDialog.availableHint')}
                  </p>
                </div>
              ) : null}
            </>
          ) : null}
        </form>
      </Dialog>

      <Dialog
        open={importOpen}
        onClose={() => {
          if (busy) return
          setImportOpen(false)
          setImportError(null)
        }}
        title={t('importDialog.title')}
        size="md"
        onPrimary={() => {
          if (canImport) submitImport()
        }}
        footer={
          <>
            <Button
              variant="secondary"
              disabled={importMutation.isPending}
              onClick={() => {
                setImportOpen(false)
                setImportError(null)
              }}
            >
              {t('importDialog.cancel')}
            </Button>
            <Button
              variant="primary"
              loading={importMutation.isPending}
              disabled={!canImport}
              onClick={submitImport}
            >
              {t('importDialog.submit')}
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-3">
          <p className="sbx-muted m-0 text-sm">{t('importDialog.intro')}</p>
          {importPreview.isPending ? (
            <LoadingState label={t('importDialog.loading')} />
          ) : importPreview.isError ? (
            <div className="flex flex-col items-start gap-2">
              <ApiErrorCard
                title={t('importDialog.loadFailed')}
                error={toErrorBody(importPreview.error)}
                namespaces={['skills', 'common']}
              />
              <Button
                variant="secondary"
                size="sm"
                onClick={() => void importPreview.refetch()}
              >
                {t('common:actions.retry')}
              </Button>
            </div>
          ) : previewData ? (
            <>
              <section className="flex flex-col gap-1">
                <h3 className="m-0 text-md font-medium">
                  {t('importDialog.directories')}
                </h3>
                <ul className="m-0 flex list-none flex-col gap-1 p-0 text-sm">
                  {previewData.directories.map((item) => (
                    <li
                      key={item.path}
                      className="flex flex-wrap items-baseline gap-2"
                    >
                      <span className="sbx-mono break-all">{item.path}</span>
                      <span className="sbx-muted">
                        {item.found
                          ? t('importDialog.directoryFound')
                          : t('importDialog.directoryMissing')}
                      </span>
                    </li>
                  ))}
                </ul>
              </section>
              <p role="status" className="m-0 text-sm">
                {t('importDialog.found', {
                  count: formatNumber(previewData.total, {
                    lang: i18n.language,
                  }),
                })}
              </p>
              {previewData.items.length === 0 ? (
                <div className="flex flex-col gap-1">
                  <p className="m-0 text-sm font-medium">
                    {t('importDialog.empty')}
                  </p>
                  <p className="sbx-muted m-0 text-sm">
                    {t('importDialog.emptyHint')}
                  </p>
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <Table aria-label={t('importDialog.title')}>
                    <TableHeader>
                      <TableRow>
                        <TableHead scope="col">
                          {t('importDialog.columnName')}
                        </TableHead>
                        <TableHead scope="col">
                          {t('importDialog.columnSource')}
                        </TableHead>
                        <TableHead scope="col">
                          {t('importDialog.columnStatus')}
                        </TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {previewData.items.map((item) => (
                        <TableRow key={`${item.source}:${item.name}`}>
                          <TableCell className="sbx-mono">
                            {item.name}
                          </TableCell>
                          <TableCell className="sbx-mono">
                            {sourceLabel(item.source)}
                          </TableCell>
                          <TableCell>
                            {installedNames === null
                              ? null
                              : installedNames.has(item.name)
                                ? importForce
                                  ? t('importDialog.statusUpdate')
                                  : t('importDialog.statusInstalled')
                                : t('importDialog.statusAdd')}
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </div>
              )}
            </>
          ) : null}
          <Switch
            label={t('importDialog.force')}
            checked={importForce}
            disabled={importMutation.isPending || busy}
            onCheckedChange={setImportForce}
          />
          {importError ? (
            <ApiErrorCard
              title={t('importDialog.failed')}
              error={importError}
              namespaces={['skills', 'common']}
            />
          ) : null}
        </div>
      </Dialog>

      <ConfirmDialog
        open={removeTarget !== null}
        onClose={() => setRemoveTarget(null)}
        onConfirm={() => {
          const name = removeTarget
          setRemoveTarget(null)
          if (name !== null) removeMutation.mutate(name)
        }}
        destructive
        title={t('removeDialog.title', { name: removeTarget ?? '' })}
        description={t('removeDialog.description')}
        consequences={[
          t('removeDialog.consequence', { name: removeTarget ?? '' }),
        ]}
        confirmLabel={t('removeDialog.confirm')}
      />
    </div>
  )
}
