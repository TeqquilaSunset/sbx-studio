// Журнал отсечённых (T-2.6.4…6, FR-NET-05…07, SC-13): таблица хостов,
// фильтры по песочнице и тексту, шум скрыт по умолчанию с переключателем
// «Показать скрытые (N)», действия: разрешить этой песочнице, добавить в
// образ, добавить в группу, скопировать хост, скрыть хост всегда.
// Обновление — по кнопке и автоопросом не чаще раза в 5 секунд, пока экран
// открыт.

import { RefreshCw } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Link, useNavigate } from '@tanstack/react-router'
import { useQueryClient } from '@tanstack/react-query'

import { toErrorBody } from '@/shared/api'
import type { ErrorBody } from '@/shared/api/contracts'
import type { LogEntry } from '@/shared/api/domains/network-rules'
import {
  useSystemStatus,
  useSettings,
  useUpdateSettings,
} from '@/shared/api/queries'
import { useSandboxes } from '@/features/sandboxes/use-sandboxes'
import { EnvironmentNotice } from '@/features/shell/EnvironmentNotice'
import { useSimpleInterface } from '@/features/shell/interface-mode'
import { useEnvironment } from '@/features/shell/use-environment'
import { EmptyState, ErrorState, LoadingState } from '@/features/shell/states'
import { formatDate, formatNumber, formatTime } from '@/shared/lib/format'
import { useLocale } from '@/shared/lib/language'
import { ApiErrorCard } from '@/features/network/ApiErrorCard'
import { Button } from '@/shared/ui/button'
import { CopyableRow } from '@/shared/ui/copyable-row'
import { Dialog } from '@/shared/ui/dialog'
import { Field } from '@/shared/ui/field'
import { Input } from '@/shared/ui/input'
import { Notification } from '@/shared/ui/notification'
import { Select } from '@/shared/ui/select'
import { Switch } from '@/shared/ui/switch'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/shared/ui/table'

import { HostActionDialog, type HostActionScope } from './HostActionDialog'
import { useRememberHost } from './remember-host'
import {
  networkKeys,
  useCreateSandboxRule,
  useNetworkLog,
  useRefreshOnRuleOperation,
} from './use-network'

type ImageNotice =
  | { kind: 'changed'; imageId: string }
  | { kind: 'exists'; imageId: string; outdated: boolean }

/** Уведомление о действии закрывается само через 8 секунд */
const NOTICE_MS = 8_000

function stamp(iso: string, lang: string): string {
  if (!iso) return '—'
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return '—'
  return `${formatDate(date, { lang })}\u00A0${formatTime(date, { lang, seconds: true })}`
}

/** Совпадает ли хост со скрытым ключом (как в ядре: без порта скрывает все порты) */
function hiddenMatches(key: string, host: string): boolean {
  const normalized = key.trim().toLowerCase()
  const value = host.trim().toLowerCase()
  return (
    normalized !== '' &&
    (value === normalized || value.startsWith(`${normalized}:`))
  )
}

export function BlockedLogPanel() {
  const { t } = useTranslation('network')
  const locale = useLocale()
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const sandboxes = useSandboxes()
  const settings = useSettings()
  const updateSettings = useUpdateSettings()
  const status = useSystemStatus()
  const environment = useEnvironment()
  const simple = useSimpleInterface()
  const demo = status.data?.demo ?? false

  const [sandbox, setSandbox] = useState('')
  const [search, setSearch] = useState('')
  const [showHidden, setShowHidden] = useState(false)
  const [actionEntry, setActionEntry] = useState<LogEntry | null>(null)
  const [actionScope, setActionScope] = useState<HostActionScope>('sandbox')
  const [imageNotice, setImageNotice] = useState<ImageNotice | null>(null)
  // Новая строка — новый объект: таймер автозакрытия перезапускается на каждом уведомлении
  const [notice, setNotice] = useState<{ text: string } | null>(null)
  const [pendingOpId, setPendingOpId] = useState<string | null>(null)
  const [hideError, setHideError] = useState<ErrorBody | null>(null)
  const [rememberPending, setRememberPending] = useState<string | null>(null)
  const [rememberError, setRememberError] = useState<{
    kind: 'rule' | 'profile'
    host: string
    error: ErrorBody
  } | null>(null)
  const createRule = useCreateSandboxRule()
  const rememberHost = useRememberHost()
  useRefreshOnRuleOperation(pendingOpId)

  useEffect(() => {
    if (notice === null) return
    const timer = window.setTimeout(() => setNotice(null), NOTICE_MS)
    return () => window.clearTimeout(timer)
  }, [notice])

  const log = useNetworkLog({
    ...(sandbox ? { sandbox } : {}),
    showHidden,
  })

  const hiddenCount = log.data?.hiddenCount ?? 0
  const hiddenLabel = t('log.showHidden', {
    count: formatNumber(hiddenCount, { lang: locale, grouping: false }),
  })

  const rows = useMemo(() => {
    const needle = search.trim().toLowerCase()
    const entries = log.data?.blocked ?? []
    if (needle === '') return entries
    return entries.filter(
      (entry) =>
        entry.host.toLowerCase().includes(needle) ||
        entry.sandboxId.toLowerCase().includes(needle) ||
        entry.reason.toLowerCase().includes(needle),
    )
  }, [log.data?.blocked, search])

  const hiddenHosts = settings.data?.hiddenHosts ?? []
  const updateHidden = (entry: LogEntry, hide: boolean) => {
    setHideError(null)
    setNotice(null)
    const alreadyHidden = hiddenHosts.some((key) =>
      hiddenMatches(key, entry.host),
    )
    const next = hide
      ? alreadyHidden
        ? hiddenHosts
        : [...hiddenHosts, entry.host]
      : hiddenHosts.filter((key) => !hiddenMatches(key, entry.host))
    updateSettings.mutate(
      { hiddenHosts: next },
      {
        onSuccess: () => {
          setNotice({
            text: t(hide ? 'log.hiddenNotice' : 'log.unhiddenNotice', {
              host: entry.host,
            }),
          })
          void queryClient.invalidateQueries({ queryKey: networkKeys.logAll })
        },
        onError: (error) => {
          setHideError(toErrorBody(error))
        },
      },
    )
  }

  const openAction = (entry: LogEntry, scope: HostActionScope = 'sandbox') => {
    setActionScope(scope)
    setActionEntry(entry)
  }

  // «Разрешить и запомнить» (FR-PRF-15): сначала обычное разрешение этой
  // песочнице, затем хост дописывается в network.extraAllow профиля. Сбой
  // запоминания не откатывает разрешение — ошибка показывается отдельно.
  const allowAndRemember = async (entry: LogEntry) => {
    const key = `${entry.sandboxId}-${entry.host}`
    setRememberError(null)
    setNotice(null)
    setRememberPending(key)
    try {
      let operation
      try {
        operation = await createRule.mutateAsync({
          sandbox: entry.sandboxId,
          decision: 'allow',
          resources: [entry.host],
        })
      } catch (error) {
        setRememberError({
          kind: 'rule',
          host: entry.host,
          error: toErrorBody(error),
        })
        return
      }
      setPendingOpId(operation.id)
      try {
        await rememberHost.remember(entry.sandboxId, [entry.host])
        setNotice({
          text: t('log.rememberedNotice', { host: entry.host }),
        })
      } catch (error) {
        setRememberError({
          kind: 'profile',
          host: entry.host,
          error: toErrorBody(error),
        })
      }
    } finally {
      setRememberPending(null)
    }
  }

  if (environment.kind === 'loading') {
    return <LoadingState label={t('log.loading')} />
  }
  if (environment.kind !== 'ok') {
    return <EnvironmentNotice kind={environment.kind} />
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-end gap-3">
        <Field label={t('log.sandboxLabel')} className="w-56">
          <Select
            value={sandbox}
            onChange={(event) => setSandbox(event.target.value)}
          >
            <option value="">{t('log.allSandboxes')}</option>
            {(sandboxes.data ?? []).map((item) => (
              <option key={item.name} value={item.name}>
                {item.name}
              </option>
            ))}
          </Select>
        </Field>
        <Field label={t('log.filterLabel')} className="w-64">
          <Input
            value={search}
            placeholder={t('log.filterPlaceholder')}
            onChange={(event) => setSearch(event.target.value)}
          />
        </Field>
        <div className="flex items-center gap-3 pb-1.5">
          <Switch
            label={hiddenLabel}
            checked={showHidden}
            onCheckedChange={setShowHidden}
          />
          <Button
            variant="secondary"
            size="sm"
            loading={log.isFetching && !log.isPending}
            onClick={() => void log.refetch()}
          >
            <RefreshCw aria-hidden className="size-4" />
            {t('log.refresh')}
          </Button>
        </div>
      </div>

      {demo ? (
        <p role="status" className="sbx-muted m-0 max-w-[70ch] text-md">
          {t('log.demoReadOnly')}
        </p>
      ) : null}
      {notice ? (
        <Notification
          tone="success"
          title={notice.text}
          onDismiss={() => setNotice(null)}
        />
      ) : null}
      {hideError ? (
        <ApiErrorCard
          title={t('log.hideFailed')}
          error={hideError}
          namespaces={['network', 'settings']}
        />
      ) : null}
      {rememberError?.kind === 'rule' ? (
        <ApiErrorCard
          title={t('log.rememberRuleFailed')}
          error={rememberError.error}
          namespaces={['network', 'operations']}
        />
      ) : null}
      {rememberError?.kind === 'profile' ? (
        <div className="flex flex-col gap-2">
          <p role="status" className="m-0 text-md">
            {t('log.rememberProfileFailedText', {
              host: rememberError.host,
            })}
          </p>
          <ApiErrorCard
            title={t('log.rememberProfileFailed')}
            error={rememberError.error}
            namespaces={['network', 'settings']}
          />
        </div>
      ) : null}

      {log.isPending ? <LoadingState label={t('log.loading')} /> : null}
      {log.isError ? (
        <ErrorState error={log.error} retry={() => void log.refetch()} />
      ) : null}
      {log.isSuccess && rows.length === 0 ? (
        <EmptyState
          title={t('log.empty')}
          hint={
            search.trim() !== '' ? t('log.emptyFilter') : t('log.emptyHint')
          }
          action={
            <Button variant="secondary" onClick={() => void log.refetch()}>
              {t('log.refresh')}
            </Button>
          }
        />
      ) : null}
      {log.isSuccess && rows.length > 0 ? (
        <Table aria-label={t('log.tableLabel')}>
          <TableHeader>
            <TableRow>
              <TableHead scope="col">{t('log.columnHost')}</TableHead>
              <TableHead scope="col">{t('log.columnSandbox')}</TableHead>
              <TableHead scope="col">{t('log.columnCount')}</TableHead>
              <TableHead scope="col">{t('log.columnFirst')}</TableHead>
              <TableHead scope="col">{t('log.columnLast')}</TableHead>
              <TableHead scope="col">{t('log.columnActions')}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((entry) => {
              const userHidden = hiddenHosts.some((key) =>
                hiddenMatches(key, entry.host),
              )
              const profile = rememberHost.profileFor(entry.sandboxId)
              const alreadyRemembered =
                profile !== undefined &&
                rememberHost.isRemembered(entry.sandboxId, entry.host)
              const rememberKey = `${entry.sandboxId}-${entry.host}`
              const rememberTitle = alreadyRemembered
                ? t('log.rememberAlready')
                : !rememberHost.profilesLoading && profile === undefined
                  ? t('log.rememberNoProfile')
                  : undefined
              return (
                <TableRow
                  key={`${entry.sandboxId}-${entry.host}`}
                  className="cursor-pointer"
                  tabIndex={0}
                  // Клик или Enter/Space по строке открывает карточку причины
                  // (SC-13); кнопки в строке — сами действия, карточку они не
                  // открывают.
                  onClick={(event) => {
                    const target = event.target as HTMLElement
                    if (target.closest('button, a, input, select, label'))
                      return
                    openAction(entry)
                  }}
                  onKeyDown={(event) => {
                    if (event.target !== event.currentTarget) return
                    if (event.key === 'Enter' || event.key === ' ') {
                      event.preventDefault()
                      openAction(entry)
                    }
                  }}
                >
                  <TableCell>
                    <CopyableRow value={entry.host} />
                  </TableCell>
                  <TableCell className="font-mono">{entry.sandboxId}</TableCell>
                  <TableCell>
                    {formatNumber(entry.count, {
                      lang: locale,
                      grouping: false,
                    })}
                  </TableCell>
                  <TableCell className="whitespace-nowrap">
                    {stamp(entry.firstSeen, locale)}
                  </TableCell>
                  <TableCell className="whitespace-nowrap">
                    {stamp(entry.lastSeen, locale)}
                  </TableCell>
                  <TableCell>
                    <div className="flex flex-wrap items-center gap-1">
                      <Button
                        variant="primary"
                        size="sm"
                        disabled={demo}
                        onClick={() => openAction(entry)}
                      >
                        {t('log.allowAction')}
                      </Button>
                      <Button
                        variant="secondary"
                        size="sm"
                        disabled={
                          demo ||
                          profile === undefined ||
                          alreadyRemembered ||
                          rememberPending === rememberKey ||
                          rememberHost.isPending
                        }
                        title={rememberTitle}
                        onClick={() => void allowAndRemember(entry)}
                      >
                        {alreadyRemembered
                          ? t('log.rememberedAction')
                          : t('log.rememberAction')}
                      </Button>
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => openAction(entry, 'image')}
                      >
                        {t('log.addToImage')}
                      </Button>
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => openAction(entry, 'group')}
                      >
                        {t('log.addToGroup')}
                      </Button>
                      {/* В режиме сотрудника «Добавить в образ» и «Добавить
                          в группу» скрыты (FR-NAV-05) */}
                      {!simple ? (
                        <>
                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={() => openAction(entry, 'image')}
                          >
                            {t('log.addToImage')}
                          </Button>
                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={() => openAction(entry, 'group')}
                          >
                            {t('log.addToGroup')}
                          </Button>
                        </>
                      ) : null}
                      {userHidden ? (
                        <Button
                          variant="ghost"
                          size="sm"
                          disabled={updateSettings.isPending}
                          onClick={() => updateHidden(entry, false)}
                        >
                          {t('log.unhideHost')}
                        </Button>
                      ) : (
                        <Button
                          variant="ghost"
                          size="sm"
                          disabled={updateSettings.isPending}
                          onClick={() => updateHidden(entry, true)}
                        >
                          {t('log.hideHost')}
                        </Button>
                      )}
                    </div>
                  </TableCell>
                </TableRow>
              )
            })}
          </TableBody>
        </Table>
      ) : null}

      {actionEntry ? (
        <HostActionDialog
          key={`${actionEntry.sandboxId}-${actionEntry.host}-${actionScope}`}
          entry={actionEntry}
          readOnly={demo}
          initialScope={actionScope}
          onClose={() => setActionEntry(null)}
          onOperation={(opId) => setPendingOpId(opId)}
          onImageChanged={(imageId) =>
            setImageNotice({ kind: 'changed', imageId })
          }
          onImageExists={(imageId, outdated) =>
            setImageNotice({ kind: 'exists', imageId, outdated })
          }
          onGroupChanged={(title) => {
            setNotice({ text: t('log.groupAdded', { group: title }) })
          }}
        />
      ) : null}

      <Dialog
        open={imageNotice !== null}
        onClose={() => setImageNotice(null)}
        title={
          imageNotice?.kind === 'exists'
            ? t('action.imageExistsTitle')
            : t('action.imageDoneTitle')
        }
        onPrimary={
          imageNotice !== null &&
          (imageNotice.kind === 'changed' || imageNotice.outdated)
            ? () => {
                const imageId = imageNotice.imageId
                setImageNotice(null)
                void navigate({ to: '/images', search: { image: imageId } })
              }
            : undefined
        }
        footer={
          <>
            <Button variant="secondary" onClick={() => setImageNotice(null)}>
              {t('action.close')}
            </Button>
            {imageNotice !== null &&
            (imageNotice.kind === 'changed' || imageNotice.outdated) ? (
              <Button variant="primary" asChild>
                <Link
                  to="/images"
                  search={{ image: imageNotice.imageId }}
                  onClick={() => setImageNotice(null)}
                >
                  {t('action.openImageEditor')}
                </Link>
              </Button>
            ) : null}
          </>
        }
      >
        {imageNotice?.kind === 'exists' ? (
          <div className="flex flex-col gap-2">
            <p className="m-0 text-md">
              {t('action.imageExistsText', {
                image: imageNotice.imageId,
              })}
            </p>
            {imageNotice.outdated ? (
              <p className="sbx-muted m-0 text-md">
                {t('action.imageRebuildText')}
              </p>
            ) : null}
          </div>
        ) : (
          <p className="m-0 text-md">
            {t('action.imageDoneText', { image: imageNotice?.imageId ?? '' })}
          </p>
        )}
      </Dialog>
    </div>
  )
}
