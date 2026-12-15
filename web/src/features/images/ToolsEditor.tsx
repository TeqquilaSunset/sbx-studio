// Редактор инструментов образа (FR-IMG-04, T-2.2.4): выбор из каталога,
// порядок слоёв (вверх/вниз), версия и параметры инструмента. Общий для
// вкладки «Инструменты» и мастера создания образа. Документ остаётся прежнего
// вида: `{имя: параметры}` или просто имя, когда параметров нет (5.2.5).

import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ArrowDown, ArrowUp, ChevronDown, Plus, X } from 'lucide-react'

import type { ToolEntry } from '@/shared/api/contracts'
import { ErrorState } from '@/features/shell/states'
import { Button } from '@/shared/ui/button'
import { Field } from '@/shared/ui/field'
import { Input } from '@/shared/ui/input'
import { Select } from '@/shared/ui/select'

import { toolEntryName, type ImageToolEntry } from './model'
import {
  asRecord,
  catalogToolEntry,
  toolEntryParams,
  toolParamFields,
  toolParamsEntry,
} from './tool-schema'
import { ToolParamsForm } from './ToolParams'
import { useCatalog } from './useCatalog'

export interface ToolsEditorProps {
  tools: ImageToolEntry[]
  onChange: (tools: ImageToolEntry[]) => void
  /** Заголовок блока: вкладка и мастер называют его по-своему */
  heading?: string
}

export function ToolsEditor({ tools, onChange, heading }: ToolsEditorProps) {
  const { t } = useTranslation('images')
  const catalog = useCatalog()
  const [menuOpen, setMenuOpen] = useState(false)

  const catalogTools = catalog.data?.tools ?? []
  const names = tools.map(toolEntryName)

  const addTool = (tool: ToolEntry) => {
    if (names.includes(tool.id)) return
    onChange([...tools, catalogToolEntry(tool)])
    setMenuOpen(false)
  }

  const replace = (index: number, next: ImageToolEntry) => {
    const copy = [...tools]
    copy[index] = next
    onChange(copy)
  }

  const move = (index: number, direction: -1 | 1) => {
    const target = index + direction
    if (target < 0 || target >= tools.length) return
    const copy = [...tools]
    const current = copy[index]
    const other = copy[target]
    if (current === undefined || other === undefined) return
    copy[index] = other
    copy[target] = current
    onChange(copy)
  }

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-3">
        {heading ? (
          <h2 className="m-0 flex-1 text-lg font-medium">{heading}</h2>
        ) : (
          <span className="flex-1" />
        )}
        <div className="relative">
          <Button
            variant="secondary"
            size="sm"
            disabled={catalog.isPending || catalog.isError}
            aria-expanded={menuOpen}
            aria-haspopup="true"
            onClick={() => setMenuOpen((open) => !open)}
          >
            <Plus aria-hidden />
            {t('editor.toolAdd')}
            <ChevronDown aria-hidden />
          </Button>
          {menuOpen ? (
            <div
              role="group"
              aria-label={t('editor.toolAddMenu')}
              className="absolute top-full right-0 z-20 mt-1 flex max-h-96 w-80 max-w-[calc(100vw-2rem)] flex-col overflow-y-auto rounded-sm border border-border bg-surface p-1 shadow-layer"
            >
              {catalogTools.map((tool) => {
                const added = names.includes(tool.id)
                return (
                  <button
                    key={tool.id}
                    type="button"
                    disabled={added}
                    onClick={() => addTool(tool)}
                    className="flex w-full cursor-pointer flex-col items-start gap-0.5 rounded-xs border border-transparent px-2 py-1.5 text-left text-md hover:bg-surface-2 disabled:cursor-default disabled:opacity-60 disabled:hover:bg-transparent"
                  >
                    <span className="font-medium text-fg">
                      {tool.title}
                      <span className="sbx-mono sbx-muted ml-2 text-base">
                        {tool.id}
                      </span>
                    </span>
                    <span className="text-sm text-fg-muted">
                      {tool.summary}
                    </span>
                    {added ? (
                      <span className="text-sm text-fg-subtle">
                        {t('editor.toolAlreadyAdded')}
                      </span>
                    ) : null}
                  </button>
                )
              })}
            </div>
          ) : null}
        </div>
      </div>

      {catalog.isPending ? (
        <p className="sbx-muted m-0 text-md">{t('editor.catalogLoading')}</p>
      ) : null}
      {catalog.isError ? (
        <ErrorState
          error={catalog.error}
          retry={() => void catalog.refetch()}
        />
      ) : null}

      {tools.length === 0 ? (
        <p className="sbx-muted m-0 text-md">{t('editor.toolsEmpty')}</p>
      ) : (
        <div className="flex flex-col gap-2">
          {tools.map((entry, index) => {
            const name = toolEntryName(entry)
            const tool = catalogTools.find((item) => item.id === name)
            const duplicate = name !== '' && names.indexOf(name) !== index
            return (
              <ToolRow
                key={`${name}-${index}`}
                entry={entry}
                name={name}
                tool={tool}
                catalogLoaded={catalog.isSuccess}
                index={index}
                total={tools.length}
                duplicate={duplicate}
                onChange={(next) => replace(index, next)}
                onMoveUp={() => move(index, -1)}
                onMoveDown={() => move(index, 1)}
                onRemove={() =>
                  onChange(tools.filter((_, current) => current !== index))
                }
              />
            )
          })}
        </div>
      )}
    </div>
  )
}

interface ToolRowProps {
  entry: ImageToolEntry
  name: string
  tool: ToolEntry | undefined
  catalogLoaded: boolean
  index: number
  total: number
  duplicate: boolean
  onChange: (entry: ImageToolEntry) => void
  onMoveUp: () => void
  onMoveDown: () => void
  onRemove: () => void
}

function ToolRow({
  entry,
  name,
  tool,
  catalogLoaded,
  index,
  total,
  duplicate,
  onChange,
  onMoveUp,
  onMoveDown,
  onRemove,
}: ToolRowProps) {
  const { t } = useTranslation('images')
  const labelName = name === '' ? t('editor.toolUnnamed') : name
  const params =
    typeof entry === 'string' && tool !== undefined
      ? { ...asRecord(tool.defaultParams) }
      : toolEntryParams(entry)
  const versionParam = tool?.versionParam ?? null
  const hasReleases =
    tool !== undefined && versionParam !== null && tool.releases.length > 0
  const versionField =
    versionParam !== null && tool !== undefined
      ? toolParamFields(tool).find((field) => field.name === versionParam)
      : undefined
  const defaultRelease =
    tool?.releases.find((item) => item.default) ?? tool?.releases[0]
  const defaultParam =
    versionParam !== null &&
    tool !== undefined &&
    typeof tool.defaultParams[versionParam] === 'string'
      ? (tool.defaultParams[versionParam] as string)
      : ''
  const defaultVersion = defaultRelease?.version ?? defaultParam
  const storedVersion =
    versionParam !== null && typeof params[versionParam] === 'string'
      ? (params[versionParam] as string)
      : ''
  const effectiveVersion = storedVersion !== '' ? storedVersion : defaultVersion
  const knownRelease = tool?.releases.some(
    (release) => release.version === effectiveVersion,
  )

  const setVersion = (version: string | undefined) => {
    if (versionParam === null) return
    const next = { ...params }
    if (version === undefined || version === '') delete next[versionParam]
    else next[versionParam] = version
    onChange(toolParamsEntry(name, next))
  }

  const changeParams = (next: Record<string, unknown>) => {
    // Для инструмента с версией при первой правке сохраняем и выбранную
    // версию: запись, бывшая просто именем, получает полный набор параметров.
    if (
      hasReleases &&
      versionParam !== null &&
      !(versionParam in next) &&
      effectiveVersion !== ''
    ) {
      next = { ...next, [versionParam]: effectiveVersion }
    }
    onChange(toolParamsEntry(name, next))
  }

  const versionHint = versionField?.description
    ? `${versionField.description} ${t('editor.toolVersionWhen')}`
    : t('editor.toolVersionHint')
  const otherFields =
    tool !== undefined && hasReleases && versionParam !== null
      ? toolParamFields(tool, [versionParam])
      : tool !== undefined
        ? toolParamFields(tool)
        : []
  const showParamsForm = !hasReleases || otherFields.length > 0

  return (
    <div className="flex flex-col gap-3 rounded-sm border border-border p-3">
      <div className="flex flex-wrap items-start gap-2">
        <div className="flex flex-none flex-col gap-1">
          <Button
            variant="ghost"
            size="sm"
            className="px-1.5"
            disabled={index === 0}
            aria-label={t('editor.toolMoveUp', {
              name: labelName,
              number: index + 1,
            })}
            onClick={onMoveUp}
          >
            <ArrowUp aria-hidden />
          </Button>
          <Button
            variant="ghost"
            size="sm"
            className="px-1.5"
            disabled={index >= total - 1}
            aria-label={t('editor.toolMoveDown', {
              name: labelName,
              number: index + 1,
            })}
            onClick={onMoveDown}
          >
            <ArrowDown aria-hidden />
          </Button>
        </div>
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          {tool ? (
            <div className="flex flex-wrap items-baseline gap-2">
              <span className="font-medium text-fg">{tool.title}</span>
              <span className="sbx-mono sbx-muted text-base">{tool.id}</span>
            </div>
          ) : (
            <span className="sbx-mono font-medium text-fg">{name}</span>
          )}
          {tool ? (
            <p className="sbx-muted m-0 truncate text-sm" title={tool.summary}>
              {tool.summary}
            </p>
          ) : null}
          {catalogLoaded && tool === undefined ? (
            <p className="m-0 text-sm text-warning">
              {t('editor.toolUnknown', { name })}
            </p>
          ) : null}
          {duplicate ? (
            <p className="m-0 text-sm text-danger" role="alert">
              {t('editor.toolDuplicate', { name })}
            </p>
          ) : null}
        </div>
        <Button
          variant="ghost"
          size="sm"
          onClick={onRemove}
          aria-label={t('editor.toolRemove', {
            name: labelName,
            number: index + 1,
          })}
        >
          <X aria-hidden />
        </Button>
      </div>

      {hasReleases && tool !== undefined && versionParam !== null ? (
        <div className="flex flex-wrap items-start gap-3">
          <Field
            label={t('editor.toolVersionLabel')}
            hint={versionHint}
            className="min-w-48 flex-1"
          >
            <Select
              mono
              value={knownRelease ? effectiveVersion : ''}
              onChange={(event) => {
                const value = event.target.value
                if (value !== '') setVersion(value)
              }}
            >
              {!knownRelease ? (
                <option value="">{t('editor.toolVersionCustomOption')}</option>
              ) : null}
              {tool.releases.map((release) => (
                <option key={release.version} value={release.version}>
                  {release.default
                    ? t('editor.toolVersionDefaultOption', {
                        version: release.version,
                      })
                    : release.version}
                </option>
              ))}
            </Select>
          </Field>
          <Field
            label={t('editor.toolVersionCustomLabel')}
            hint={t('editor.toolVersionCustomHint')}
            className="min-w-48 flex-1"
          >
            <Input
              mono
              value={knownRelease ? '' : effectiveVersion}
              placeholder={defaultVersion}
              onChange={(event) => {
                const next = event.target.value.trim()
                if (next === '') {
                  setVersion(defaultVersion)
                } else {
                  setVersion(next)
                }
              }}
            />
          </Field>
        </div>
      ) : null}

      {tool !== undefined && showParamsForm ? (
        <ToolParamsForm
          tool={tool}
          params={params}
          exclude={hasReleases && versionParam !== null ? [versionParam] : []}
          onChange={changeParams}
        />
      ) : null}
    </div>
  )
}
