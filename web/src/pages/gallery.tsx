import {
  CircleAlert,
  ClipboardList,
  FolderSearch,
  Play,
  Square,
  Terminal,
} from 'lucide-react'
import { useEffect, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'

import { useLanguage } from '@/shared/lib/language'
import {
  formatClock,
  formatDuration,
  formatLogTimestamp,
  formatSize,
} from '@/shared/lib/format'
import { cn } from '@/shared/lib/cn'
import {
  ACCENTS,
  THEMES,
  type Accent,
  type ThemeSetting,
} from '@/shared/lib/theme'
import { useAccent, useTheme } from '@/shared/lib/theme-context'
import { Banner, BannerAction } from '@/shared/ui/banner'
import { Button } from '@/shared/ui/button'
import { Checkbox } from '@/shared/ui/checkbox'
import { ConfirmDialog } from '@/shared/ui/confirm-dialog'
import { CopyableRow } from '@/shared/ui/copyable-row'
import { EmptyState, EmptyStateAction } from '@/shared/ui/empty-state'
import { ErrorCard } from '@/shared/ui/error-card'
import { Field } from '@/shared/ui/field'
import { Input } from '@/shared/ui/input'
import { KeyValueList } from '@/shared/ui/key-value'
import { Notification } from '@/shared/ui/notification'
import { OperationSteps, type OperationStep } from '@/shared/ui/operation-steps'
import { Progress } from '@/shared/ui/progress'
import { Radio } from '@/shared/ui/radio'
import { Select } from '@/shared/ui/select'
import { StatusBadge } from '@/shared/ui/status-badge'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  TableStateRow,
} from '@/shared/ui/table'
import { Tabs } from '@/shared/ui/tabs'
import { Switch } from '@/shared/ui/switch'

/*
   Витрина дизайн-системы (T-1.7.2): все компоненты во всех состояниях,
   переключатели темы, акцента и языка без перезагрузки (FR-APP-01).
   Все тексты — из словарей; числа и размеры — через Intl.
*/

function Segmented({
  label,
  options,
  value,
  onChange,
}: {
  label: string
  options: ReadonlyArray<{ value: string; label: ReactNode }>
  value: string
  onChange: (value: string) => void
}) {
  return (
    <div
      role="group"
      aria-label={label}
      className="inline-flex overflow-hidden rounded-xs border border-border bg-surface"
    >
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          aria-pressed={option.value === value}
          onClick={() => {
            onChange(option.value)
          }}
          className={cn(
            'h-7 cursor-pointer border-l border-border px-3 text-base transition-colors duration-120 first:border-l-0',
            option.value === value
              ? 'bg-fg text-surface'
              : 'text-fg-muted hover:bg-surface-2',
          )}
        >
          {option.label}
        </button>
      ))}
    </div>
  )
}

function Section({
  title,
  children,
  wide = false,
}: {
  title: ReactNode
  children: ReactNode
  wide?: boolean
}) {
  return (
    <section className="flex flex-col gap-3">
      <h2 className="text-lg font-medium">{title}</h2>
      <div
        className={cn(
          'flex flex-wrap items-start gap-x-8 gap-y-6 rounded-sm border border-border bg-surface p-4',
          wide && 'flex-col',
        )}
      >
        {children}
      </div>
    </section>
  )
}

export function GalleryPage() {
  const { t } = useTranslation(['ui', 'common'])
  const { theme, resolvedTheme, setTheme } = useTheme()
  const { accent, setAccent } = useAccent()
  const { language, setLanguage } = useLanguage()

  // Идущие шаги и неопределённый прогресс: числа меняются, движения нет (12.11)
  const [elapsed, setElapsed] = useState(92)
  useEffect(() => {
    const timer = window.setInterval(() => {
      setElapsed((value) => value + 1)
    }, 1000)
    return () => {
      window.clearInterval(timer)
    }
  }, [])

  const [confirmOpen, setConfirmOpen] = useState(false)
  const [destructiveOpen, setDestructiveOpen] = useState(false)
  const [tab, setTab] = useState('settings')
  const [bannerVisible, setBannerVisible] = useState(true)
  const [successVisible, setSuccessVisible] = useState(true)
  const [telemetry, setTelemetry] = useState(true)

  const steps: OperationStep[] = [
    {
      id: 'find',
      label: t('ui:steps.findTemplate'),
      status: 'done',
      durationSeconds: 0.1,
    },
    {
      id: 'create',
      label: t('ui:steps.createSandbox'),
      status: 'done',
      durationSeconds: 7.9,
    },
    {
      id: 'agent',
      label: t('ui:steps.agentServer', { addr: '0.0.0.0:4096' }),
      status: 'running',
      durationSeconds: elapsed,
    },
    {
      id: 'net',
      label: t('ui:steps.networkRules', { done: 21, total: 35 }),
      status: 'failed',
      detail: (
        <ErrorCard
          title={t('ui:errorCard.title')}
          what={t('ui:errorCard.whatText', {
            command: t('ui:errorCard.command'),
          })}
          why={t('ui:errorCard.whyText')}
          whatToDo={t('ui:errorCard.whatToDoText')}
          command={t('ui:errorCard.command')}
          exitCode={1}
          logLink={{ label: t('common:actions.openLog') }}
          className="mt-2 mb-1 w-full max-w-[720px]"
        />
      ),
    },
    { id: 'bind', label: t('ui:steps.bindFolder'), status: 'pending' },
    { id: 'password', label: t('ui:steps.password'), status: 'pending' },
  ]

  return (
    <main className="mx-auto flex max-w-[1200px] flex-col gap-8 px-6 py-10">
      <header className="flex flex-col gap-2">
        <h1 className="text-xl font-medium tracking-[-0.01em]">
          {t('ui:gallery.title')}
        </h1>
        <p className="max-w-[65ch] text-md text-fg-muted">
          {t('ui:gallery.subtitle')}
        </p>
      </header>

      <Section title={t('ui:gallery.appearance')}>
        <div className="flex flex-wrap items-center gap-x-6 gap-y-3">
          <div className="flex items-center gap-2">
            <span className="text-md text-fg-muted">
              {t('ui:gallery.theme')}
            </span>
            <Segmented
              label={t('ui:gallery.theme')}
              value={theme}
              onChange={(value) => {
                setTheme(value as ThemeSetting)
              }}
              options={THEMES.map((item) => ({
                value: item,
                label: t(`common:theme.${item}`),
              }))}
            />
            <span className="text-sm text-fg-subtle">
              {t(`common:theme.${resolvedTheme}`)}
            </span>
          </div>
          <div className="flex items-center gap-2">
            <span className="text-md text-fg-muted">
              {t('ui:gallery.accent')}
            </span>
            <Segmented
              label={t('ui:gallery.accent')}
              value={accent}
              onChange={(value) => {
                setAccent(value as Accent)
              }}
              options={ACCENTS.map((item) => ({
                value: item,
                label: t(`common:accent.${item}`),
              }))}
            />
          </div>
          <div className="flex items-center gap-2">
            <span className="text-md text-fg-muted">
              {t('ui:gallery.language')}
            </span>
            <Segmented
              label={t('ui:gallery.language')}
              value={language}
              onChange={(value) => {
                setLanguage(value as typeof language)
              }}
              options={[
                { value: 'ru', label: t('common:language.ru') },
                { value: 'en', label: t('common:language.en') },
              ]}
            />
          </div>
        </div>
      </Section>

      <Section title={t('ui:gallery.sectionButtons')}>
        <div className="flex flex-wrap items-center gap-3">
          <Button variant="primary">
            <Play aria-hidden /> {t('common:actions.run')}
          </Button>
          <Button variant="secondary">
            <Square aria-hidden /> {t('common:actions.stop')}
          </Button>
          <Button variant="ghost">{t('common:actions.close')}</Button>
          <Button variant="destructive">{t('common:actions.delete')}</Button>
          <Button loading>{t('common:actions.run')}</Button>
          <Button disabled>{t('common:actions.confirm')}</Button>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <Button size="sm" variant="secondary">
            {t('common:actions.cancel')}
          </Button>
          <Button size="md" variant="secondary">
            {t('common:actions.cancel')}
          </Button>
          <Button size="lg" variant="secondary">
            {t('common:actions.cancel')}
          </Button>
        </div>
      </Section>

      <Section title={t('ui:gallery.sectionFields')}>
        <Field
          label={t('ui:field.label')}
          hint={t('ui:field.hint')}
          className="w-80"
        >
          <Input placeholder={t('ui:field.placeholder')} />
        </Field>
        <Field
          label={t('ui:field.label')}
          hint={t('ui:field.hint')}
          error={t('ui:field.error')}
          className="w-80"
        >
          <Input aria-invalid defaultValue="127.0.0.1:443" />
        </Field>
        <Field
          label={t('ui:field.label')}
          hint={t('ui:field.hint')}
          warning={t('ui:field.warning')}
          className="w-80"
        >
          <Input defaultValue="0.0.0.0:80" />
        </Field>
        <Field
          label={t('ui:field.monoLabel')}
          hint={t('ui:field.monoHint')}
          className="w-80"
        >
          <Input mono readOnly defaultValue="dotnet10:1.0.0" />
        </Field>
        <Field label={t('ui:field.label')} className="w-80">
          <Input disabled />
        </Field>
        <div className="flex flex-col gap-3">
          <Field label={t('ui:select.label')} className="w-64">
            <Select defaultValue="">
              <option value="">{t('ui:select.placeholder')}</option>
              <option value="bash">{t('ui:select.bash')}</option>
              <option value="pwsh">{t('ui:select.pwsh')}</option>
            </Select>
          </Field>
          <Checkbox
            label={t('ui:checkbox.label')}
            inputProps={{ defaultChecked: true }}
          />
          <Checkbox
            label={t('ui:checkbox.label')}
            inputProps={{ disabled: true }}
          />
          <div
            role="group"
            aria-label={t('ui:radio.group')}
            className="flex flex-col gap-1"
          >
            <Radio
              name="client"
              label={t('ui:radio.browser')}
              inputProps={{ defaultChecked: true }}
            />
            <Radio name="client" label={t('ui:radio.terminal')} />
            <Radio
              name="client"
              label={t('ui:radio.terminal')}
              inputProps={{ disabled: true }}
            />
          </div>
          <Switch
            label={t('ui:switch.label')}
            checked={telemetry}
            onCheckedChange={setTelemetry}
          />
        </div>
      </Section>

      <Section title={t('ui:gallery.sectionStatus')}>
        <div className="flex flex-col gap-2">
          <StatusBadge tone="success">{t('common:states.running')}</StatusBadge>
          <StatusBadge tone="running">
            {t('common:states.creating')}
          </StatusBadge>
          <StatusBadge tone="warning">{t('common:states.warning')}</StatusBadge>
          <StatusBadge tone="danger">{t('common:states.error')}</StatusBadge>
          <StatusBadge tone="neutral">{t('common:states.stopped')}</StatusBadge>
        </div>
        <div className="flex flex-col gap-2">
          <StatusBadge tone="success" variant="pill">
            {t('common:states.passed')}
          </StatusBadge>
          <StatusBadge tone="warning" variant="pill">
            {t('common:states.idle')}
          </StatusBadge>
          <StatusBadge tone="danger" variant="pill">
            {t('common:states.failed')}
          </StatusBadge>
          <StatusBadge
            tone="success"
            variant="pill"
            count={t('ui:gallery.countOf', { done: 19, total: 19 })}
          >
            {t('common:states.passed')}
          </StatusBadge>
          <StatusBadge
            tone="warning"
            variant="pill"
            count={t('ui:gallery.countOf', { done: 21, total: 35 })}
          >
            {t('common:states.idle')}
          </StatusBadge>
        </div>
      </Section>

      <Section title={t('ui:gallery.sectionData')}>
        <div className="flex flex-col gap-2">
          <CopyableRow
            value={t('ui:copyable.command')}
            label={t('ui:keyValue.policy')}
          />
          <CopyableRow
            value={t('ui:copyable.address')}
            label={t('ui:keyValue.address')}
          />
          <CopyableRow value={t('ui:copyable.hash')} />
          <CopyableRow value={t('ui:copyable.secret')} masked />
        </div>
        <KeyValueList
          items={[
            { term: t('ui:keyValue.version'), value: '0.56.0', mono: true },
            { term: t('ui:keyValue.size'), value: formatSize(12791939072) },
            { term: t('ui:keyValue.uptime'), value: formatDuration(14700) },
            { term: t('ui:keyValue.policy'), value: 'deny-all', mono: true },
          ]}
        />
        <div className="w-full rounded-sm border border-border bg-surface-2 px-2 py-2 font-mono text-base leading-5">
          <div className="grid grid-cols-[64px_1fr] gap-2 px-2 whitespace-nowrap">
            <span className="text-fg-subtle">{formatLogTimestamp(12.9)}</span>
            <span>{t('ui:copyable.command')}</span>
          </div>
          <div className="grid grid-cols-[64px_1fr] gap-2 px-2 whitespace-nowrap">
            <span className="text-fg-subtle">{formatLogTimestamp(12.9)}</span>
            <span>{t('ui:gallery.logRule')}</span>
          </div>
          <div className="grid grid-cols-[64px_1fr] gap-2 px-2 whitespace-nowrap">
            <span className="text-fg-subtle">{formatLogTimestamp(13.4)}</span>
            <span className="text-danger">{t('ui:gallery.logDaemon')}</span>
          </div>
          <div className="grid grid-cols-[64px_1fr] gap-2 px-2 whitespace-nowrap">
            <span className="text-fg-subtle">{formatLogTimestamp(13.5)}</span>
            <span className="text-fg-muted">
              {t('ui:gallery.logLeftRunning')}
            </span>
          </div>
        </div>
      </Section>

      <Section title={t('ui:gallery.sectionTable')} wide>
        <Table aria-label={t('ui:gallery.sectionTable')}>
          <TableHeader>
            <TableRow>
              <TableHead>{t('ui:table.name')}</TableHead>
              <TableHead>{t('ui:table.ports')}</TableHead>
              <TableHead>{t('ui:table.state')}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            <TableRow selected>
              <TableCell className="font-mono">
                {t('ui:gallery.rowName1')}
              </TableCell>
              <TableCell className="font-mono">
                {t('ui:gallery.rowPort')}
              </TableCell>
              <TableCell>
                <StatusBadge tone="success">
                  {t('common:states.running')}
                </StatusBadge>
              </TableCell>
            </TableRow>
            <TableRow>
              <TableCell className="font-mono">
                {t('ui:gallery.rowName2')}
              </TableCell>
              <TableCell>—</TableCell>
              <TableCell>
                <StatusBadge tone="neutral">
                  {t('common:states.stopped')}
                </StatusBadge>
              </TableCell>
            </TableRow>
          </TableBody>
        </Table>
        <Table dense aria-label={t('ui:gallery.sectionTable')}>
          <TableBody>
            <TableRow>
              <TableCell className="font-mono">
                {t('ui:gallery.rowName1')}
              </TableCell>
              <TableCell className="font-mono">
                {formatSize(4096 * 1024)}
              </TableCell>
              <TableCell className="font-mono">{formatDuration(92)}</TableCell>
            </TableRow>
          </TableBody>
        </Table>
        <div className="grid w-full grid-cols-3 gap-4">
          <Table aria-label={t('ui:gallery.sectionTable')}>
            <TableStateRow state="loading" colSpan={1} />
          </Table>
          <Table aria-label={t('ui:gallery.sectionTable')}>
            <TableStateRow state="empty" colSpan={1} />
          </Table>
          <Table aria-label={t('ui:gallery.sectionTable')}>
            <TableStateRow state="error" colSpan={1} />
          </Table>
        </div>
      </Section>

      <Section title={t('ui:gallery.sectionEmpty')}>
        <EmptyState
          icon={FolderSearch}
          title={t('ui:empty.title')}
          description={t('ui:empty.description')}
          action={<EmptyStateAction>{t('ui:empty.action')}</EmptyStateAction>}
        />
        <EmptyState icon={ClipboardList} title={t('ui:empty.titleOnly')} />
      </Section>

      <Section title={t('ui:gallery.sectionBanner')}>
        {bannerVisible ? (
          <Banner
            icon={CircleAlert}
            title={t('ui:banner.title')}
            description={t('ui:banner.description')}
            action={<BannerAction>{t('ui:banner.action')}</BannerAction>}
            onDismiss={() => {
              setBannerVisible(false)
            }}
            className="w-full max-w-[720px]"
          />
        ) : (
          <Button
            size="sm"
            variant="secondary"
            onClick={() => {
              setBannerVisible(true)
            }}
          >
            {t('ui:gallery.sectionBanner')}
          </Button>
        )}
        <Banner
          icon={Terminal}
          title={t('ui:banner.demo')}
          className="w-full max-w-[720px]"
        />
      </Section>

      <Section title={t('ui:gallery.sectionErrors')}>
        <ErrorCard
          title={t('ui:errorCard.title')}
          what={t('ui:errorCard.whatText', {
            command: t('ui:errorCard.command'),
          })}
          why={t('ui:errorCard.whyText')}
          whatToDo={t('ui:errorCard.whatToDoText')}
          command={t('ui:errorCard.command')}
          exitCode={1}
          logLink={{ label: t('common:actions.openLog') }}
          className="w-full max-w-[720px]"
        />
      </Section>

      <Section title={t('ui:gallery.sectionDialogs')}>
        <Button
          variant="secondary"
          onClick={() => {
            setConfirmOpen(true)
          }}
        >
          {t('ui:gallery.openConfirm')}
        </Button>
        <Button
          variant="destructive"
          onClick={() => {
            setDestructiveOpen(true)
          }}
        >
          {t('ui:gallery.openDestructive')}
        </Button>
        <ConfirmDialog
          open={confirmOpen}
          onClose={() => {
            setConfirmOpen(false)
          }}
          onConfirm={() => {
            setConfirmOpen(false)
          }}
          title={t('ui:dialog.confirmTitle')}
          description={t('ui:dialog.confirmText')}
        />
        <ConfirmDialog
          open={destructiveOpen}
          onClose={() => {
            setDestructiveOpen(false)
          }}
          onConfirm={() => {
            setDestructiveOpen(false)
          }}
          title={t('ui:dialog.destructiveTitle')}
          description={t('ui:dialog.destructiveText')}
          destructive
          requireName="corp-oc 1.0.0"
          consequences={[
            t('ui:dialog.consequence1'),
            t('ui:dialog.consequence2'),
          ]}
          keeps={[t('ui:dialog.keep1')]}
        />
      </Section>

      <Section title={t('ui:gallery.sectionSteps')} wide>
        <div className="flex w-full max-w-[880px] flex-col gap-3">
          <div className="flex items-center gap-3">
            <h3 className="text-md font-medium">{t('ui:steps.title')}</h3>
            <span className="font-mono text-fg-muted">
              {formatClock(elapsed)}
            </span>
          </div>
          <OperationSteps steps={steps} ariaLabel={t('ui:steps.aria')} />
        </div>
      </Section>

      <Section title={t('ui:gallery.sectionProgress')}>
        <div className="w-full max-w-[480px]">
          <Progress
            value={54}
            ariaLabel={t('ui:progress.aria', { percent: 54 })}
            label={t('ui:progress.detail', {
              received: formatSize(68 * 1024 * 1024),
              total: formatSize(126 * 1024 * 1024),
              speed: `${formatSize(10 * 1024 * 1024)}/с`,
              state: t('common:states.downloading'),
            })}
          />
        </div>
        <div className="w-full max-w-[480px]">
          <Progress
            ariaLabel={t('ui:progress.elapsedAria', {
              time: formatClock(elapsed),
            })}
            label={t('ui:progress.elapsed', { time: formatClock(elapsed) })}
          />
        </div>
      </Section>

      <Section title={t('ui:gallery.sectionNotifications')}>
        {successVisible && (
          <Notification
            tone="success"
            title={t('ui:notification.successTitle')}
            description={t('ui:notification.successText')}
            action={
              <Button size="sm" variant="secondary">
                {t('ui:notification.action')}
              </Button>
            }
            onDismiss={() => {
              setSuccessVisible(false)
            }}
            className="w-full max-w-[480px]"
          />
        )}
        <Notification
          tone="error"
          title={t('ui:notification.errorTitle')}
          description={t('ui:notification.errorText')}
          className="w-full max-w-[480px]"
        />
        <Notification
          tone="neutral"
          title={t('ui:banner.demo')}
          className="w-full max-w-[480px]"
        />
      </Section>

      <Section title={t('ui:gallery.sectionTabs')}>
        <Tabs
          items={[
            { id: 'settings', label: t('ui:tabs.settings') },
            { id: 'network', label: t('ui:tabs.network') },
            { id: 'log', label: t('ui:tabs.log'), error: true },
          ]}
          value={tab}
          onChange={setTab}
          ariaLabel={t('ui:tabs.aria')}
          className="w-full max-w-[560px]"
        >
          {tab === 'settings' && (
            <KeyValueList
              items={[
                {
                  term: t('ui:keyValue.address'),
                  value: t('ui:copyable.address'),
                  mono: true,
                },
                {
                  term: t('ui:select.label'),
                  value: t('ui:select.bash'),
                  mono: true,
                },
              ]}
            />
          )}
          {tab === 'network' && (
            <p className="text-md">{t('ui:tabs.panelNetwork')}</p>
          )}
          {tab === 'log' && (
            <p className="text-md text-danger">
              {t('ui:notification.errorText')}
            </p>
          )}
        </Tabs>
      </Section>
    </main>
  )
}
