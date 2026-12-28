// Экран «Библиотека» (T-3.11.15, D-36, SC-33): вся библиотека образов одним
// видом, только для чтения. Видно, что лежит в текущей библиотеке — образы,
// сетевые группы, провайдеры, сертификаты и хранилища, — сколько и в каком
// состоянии; правка остаётся в своих разделах, куда ведут строки. Здесь же
// проверка всех файлов библиотеки (FR-LIB-05). Источники читаются независимо:
// недоступный раздел показывает ошибку только у себя.

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import {
  CircleAlert,
  CircleCheck,
  TriangleAlert,
  type LucideIcon,
} from 'lucide-react'
import type { MouseEvent, ReactNode } from 'react'
import { useTranslation } from 'react-i18next'

import { ApiError, api } from '@/shared/api'
import type { ErrorBody, Issue } from '@/shared/api/contracts'
import { useLibraries } from '@/shared/api/queries'
import {
  lastValidateResult,
  loadImageListInfo,
} from '@/features/images/image-list-info'
import { loadGroupListInfo } from '@/features/network/api'
import { issueText } from '@/features/network/issue-text'
import { useProviderCards } from '@/features/providers/use-providers'
import { ErrorState, LoadingState } from '@/features/shell/states'
import { useStores } from '@/features/stores/use-stores'
import { formatDate, formatNumber } from '@/shared/lib/format'
import { Button } from '@/shared/ui/button'
import { StatusBadge } from '@/shared/ui/status-badge'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/shared/ui/table'

// Ключи запросов разделов совпадают с ключами своих страниц — кеш общий;
// смена библиотеки в «Настройках» инвалидирует префикс `['library']`
const currentLibraryKey = ['library', 'current'] as const
const certificatesKey = ['certificates', 'list'] as const

const SECTIONS = [
  'images',
  'groups',
  'providers',
  'certificates',
  'stores',
] as const
type SectionId = (typeof SECTIONS)[number]

const ISSUE_NAMESPACES = [
  'library',
  'network',
  'images',
  'settings',
  'onboarding',
]

function errorBodyOf(error: unknown): ErrorBody {
  return error instanceof ApiError
    ? error.body
    : {
        code: 'api.unknown',
        params: {},
        technical: String(error),
        details: [],
        hints: [],
        output: '',
      }
}

export function LibraryPage() {
  const { t, i18n } = useTranslation(['library', 'common'])
  const lang = i18n.language
  const queryClient = useQueryClient()
  const library = useQuery({
    queryKey: currentLibraryKey,
    queryFn: () => api.currentLibrary(),
  })
  const libraries = useLibraries()
  const images = useQuery({
    queryKey: ['library', 'images', 'list', 'info'],
    queryFn: loadImageListInfo,
  })
  const groups = useQuery({
    queryKey: ['library', 'network', 'list'],
    queryFn: loadGroupListInfo,
  })
  const providers = useProviderCards()
  const certificates = useQuery({
    queryKey: certificatesKey,
    queryFn: () => api.listCertificates(),
  })
  const stores = useStores()
  const validation = useMutation({ mutationFn: () => api.validateLibrary() })

  const counts: Record<SectionId, number | null> = {
    images: images.data?.length ?? null,
    groups: groups.data?.length ?? null,
    providers: providers.data?.length ?? null,
    certificates: certificates.data?.length ?? null,
    stores: stores.data?.length ?? null,
  }
  const result = validation.data
  const brokenCount = library.data?.brokenCount ?? 0
  const validationError = validation.isError
    ? errorBodyOf(validation.error)
    : null
  const number = (value: number) => formatNumber(value, { lang })
  // Переход к разделу внутри экрана: прокручивается содержание, адрес не меняется
  const jump = (event: MouseEvent<HTMLAnchorElement>, id: SectionId) => {
    event.preventDefault()
    const heading = document.getElementById(`library-${id}-title`)
    heading?.scrollIntoView?.({ block: 'start' })
    heading?.focus()
  }

  return (
    <section aria-label={t('title')} className="flex flex-col gap-6">
      <div className="flex flex-col gap-2">
        <h1 className="m-0 text-xl font-medium tracking-[-0.01em]">
          {t('title')}
        </h1>
        {library.isPending ? (
          <LoadingState label={t('library.loading')} />
        ) : library.isError ? (
          <ErrorState
            error={library.error}
            retry={() => void library.refetch()}
          />
        ) : (
          <p className="m-0 flex flex-wrap items-baseline gap-x-2 gap-y-1 text-md">
            <span className="font-medium">{library.data.name}</span>
            <span className="sbx-mono sbx-muted text-sm">
              {library.data.path}
            </span>
            {(libraries.data ?? []).length > 1 ? (
              <Link
                to="/settings"
                className="ml-auto text-sm underline underline-offset-2"
              >
                {t('library.switch')}
              </Link>
            ) : null}
          </p>
        )}
        <nav
          aria-label={t('contents.title')}
          className="flex flex-wrap gap-x-4 gap-y-1 text-sm"
        >
          {SECTIONS.map((id) => (
            <a
              key={id}
              href={`#library-${id}`}
              className="underline underline-offset-2"
              onClick={(event) => jump(event, id)}
            >
              {t(`sections.${id}`)}
            </a>
          ))}
        </nav>
        <div className="flex flex-wrap items-start gap-3">
          <Button
            variant="secondary"
            disabled={validation.isPending}
            onClick={() => validation.mutate()}
          >
            {validation.isPending
              ? t('validate.running')
              : t('validate.button')}
          </Button>
          {validationError ? (
            <section
              role="alert"
              className="flex flex-col items-start gap-2 rounded-sm border border-danger bg-surface px-4 py-3"
            >
              <p className="m-0 flex items-center gap-2 font-medium text-danger">
                <CircleAlert aria-hidden className="size-4 flex-none" />
                {t('validate.error')}
              </p>
              <p className="m-0 text-md">
                {issueText(
                  i18n,
                  {
                    code: validationError.code,
                    params: validationError.params,
                  },
                  ISSUE_NAMESPACES,
                )}
              </p>
              <p className="sbx-mono sbx-muted m-0 text-xs">
                {t('validate.errorCode', { code: validationError.code })}
              </p>
              {validationError.technical ? (
                <details className="text-sm">
                  <summary className="sbx-muted cursor-pointer text-sm font-medium">
                    {t('validate.technical')}
                  </summary>
                  <pre className="sbx-mono m-0 mt-1 max-h-64 overflow-auto rounded-xs border border-border bg-surface-2 p-2 font-mono text-xs break-words whitespace-pre-wrap">
                    {validationError.technical}
                  </pre>
                </details>
              ) : null}
              <div className="flex flex-wrap items-center gap-3">
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => validation.mutate()}
                >
                  {t('validate.button')}
                </Button>
                <Link
                  to="/operations"
                  className="text-sm underline underline-offset-2"
                >
                  {t('common:actions.openOperations')}
                </Link>
              </div>
            </section>
          ) : null}
        </div>
        {brokenCount > 0 ? (
          <p
            role="status"
            className="m-0 flex flex-wrap items-center gap-2 text-md text-danger"
          >
            <CircleAlert aria-hidden className="size-4 flex-none" />
            {t('library.brokenFiles', { count: number(brokenCount) })}
            <Button
              variant="ghost"
              size="sm"
              onClick={() => validation.mutate()}
            >
              {t('validate.button')}
            </Button>
          </p>
        ) : null}
        {result ? (
          <ValidationResult
            ok={result.ok}
            issues={result.issues}
            warnings={result.warnings ?? []}
          />
        ) : null}
      </div>

      <div className="flex flex-col gap-6">
        <Section
          id="images"
          title={t('sections.images')}
          count={counts.images}
          to="/images"
          pending={images.isPending}
          error={images.isError ? images.error : null}
          retry={() => void images.refetch()}
          empty={t('images.empty')}
        >
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead scope="col">{t('images.columns.image')}</TableHead>
                <TableHead scope="col">
                  {t('images.columns.template')}
                </TableHead>
                <TableHead scope="col">{t('images.columns.checks')}</TableHead>
                <TableHead scope="col">
                  {t('images.columns.modified')}
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {(images.data ?? []).map((image) => {
                const validation = lastValidateResult(queryClient, image.id)
                const checksFailed =
                  validation !== null
                    ? !validation.ok
                    : (image.checks?.failed ?? 0) > 0
                return (
                  <TableRow key={image.id}>
                    <TableCell>
                      <Link
                        to="/images"
                        search={{ image: image.id }}
                        className="underline underline-offset-2"
                      >
                        {image.title}
                      </Link>
                      <span className="sbx-mono sbx-muted block text-xs">
                        {t('images.nameVersion', {
                          id: image.id,
                          version: image.version,
                        })}
                      </span>
                    </TableCell>
                    <TableCell>
                      {!image.templateKnown ? (
                        <StatusBadge tone="neutral">{t('unknown')}</StatusBadge>
                      ) : image.template !== null ? (
                        <StatusBadge tone="success">
                          {t('images.template.present')}
                        </StatusBadge>
                      ) : (
                        <StatusBadge tone="neutral">
                          {t('images.template.missing')}
                        </StatusBadge>
                      )}
                    </TableCell>
                    <TableCell>
                      {checksFailed ? (
                        <StatusBadge tone="danger">
                          {t('images.checks.failed')}
                        </StatusBadge>
                      ) : image.checks === null ? (
                        t('images.checks.never')
                      ) : (
                        t('images.checks.summary', {
                          passed: number(image.checks.passed),
                          failed: number(image.checks.failed),
                          skipped: number(image.checks.skipped),
                        })
                      )}
                    </TableCell>
                    <TableCell>
                      {formatDate(new Date(image.modifiedAt), { lang })}
                    </TableCell>
                  </TableRow>
                )
              })}
            </TableBody>
          </Table>
        </Section>

        <Section
          id="groups"
          title={t('sections.groups')}
          count={counts.groups}
          to="/network"
          pending={groups.isPending}
          error={groups.isError ? groups.error : null}
          retry={() => void groups.refetch()}
          empty={t('groups.empty')}
        >
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead scope="col">{t('groups.columns.group')}</TableHead>
                <TableHead scope="col">{t('groups.columns.hosts')}</TableHead>
                <TableHead scope="col">{t('groups.columns.images')}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {(groups.data ?? []).map((group) => (
                <TableRow key={group.summary.id}>
                  <TableCell>
                    {group.summary.title}
                    <span className="sbx-mono sbx-muted block text-xs">
                      {group.summary.id}
                    </span>
                  </TableCell>
                  <TableCell>{number(group.hostCount)}</TableCell>
                  <TableCell>
                    {group.usedByImages.length === 0
                      ? t('notUsed')
                      : group.usedByImages.join(', ')}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </Section>

        <Section
          id="providers"
          title={t('sections.providers')}
          count={counts.providers}
          to="/environment/providers"
          pending={providers.isPending}
          error={providers.isError ? providers.error : null}
          retry={() => void providers.refetch()}
          empty={t('providers.empty')}
        >
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead scope="col">
                  {t('providers.columns.provider')}
                </TableHead>
                <TableHead scope="col">
                  {t('providers.columns.endpoint')}
                </TableHead>
                <TableHead scope="col">
                  {t('providers.columns.models')}
                </TableHead>
                <TableHead scope="col">{t('providers.columns.key')}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {(providers.data ?? []).map((provider) => (
                <TableRow key={provider.name}>
                  <TableCell>
                    {provider.title}
                    <span className="sbx-mono sbx-muted block text-xs">
                      {provider.name}
                    </span>
                  </TableCell>
                  <TableCell className="sbx-mono text-xs">
                    {provider.endpoint}
                  </TableCell>
                  <TableCell>{number(provider.models?.length ?? 0)}</TableCell>
                  <TableCell>
                    {provider.secretEnv == null || provider.secretEnv === ''
                      ? t('providers.key.notNeeded')
                      : provider.keyPresent == null
                        ? t('unknown')
                        : provider.keyPresent
                          ? t('providers.key.present')
                          : t('providers.key.missing')}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </Section>

        <Section
          id="certificates"
          title={t('sections.certificates')}
          count={counts.certificates}
          to="/environment/certificates"
          pending={certificates.isPending}
          error={certificates.isError ? certificates.error : null}
          retry={() => void certificates.refetch()}
          empty={t('certificates.empty')}
        >
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead scope="col">
                  {t('certificates.columns.name')}
                </TableHead>
                <TableHead scope="col">
                  {t('certificates.columns.expires')}
                </TableHead>
                <TableHead scope="col">
                  {t('certificates.columns.state')}
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {(certificates.data ?? []).map((certificate) => (
                <TableRow key={certificate.name}>
                  <TableCell className="sbx-mono text-xs">
                    {certificate.name}
                  </TableCell>
                  <TableCell>
                    {certificate.lastNotAfter
                      ? formatDate(new Date(certificate.lastNotAfter), { lang })
                      : t('unknown')}
                  </TableCell>
                  <TableCell>
                    {certificate.problem ? (
                      <StatusBadge tone="danger">
                        {t('certificates.state.problem')}
                      </StatusBadge>
                    ) : certificate.expired ? (
                      <StatusBadge tone="danger">
                        {t('certificates.state.expired')}
                      </StatusBadge>
                    ) : certificate.expiresSoon ? (
                      <StatusBadge tone="warning">
                        {t('certificates.state.expiresSoon')}
                      </StatusBadge>
                    ) : (
                      <StatusBadge tone="success">
                        {t('certificates.state.valid')}
                      </StatusBadge>
                    )}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </Section>

        <Section
          id="stores"
          title={t('sections.stores')}
          count={counts.stores}
          to="/distribution/stores"
          pending={stores.isPending}
          error={stores.isError ? stores.error : null}
          retry={() => void stores.refetch()}
          empty={t('stores.empty')}
        >
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead scope="col">{t('stores.columns.store')}</TableHead>
                <TableHead scope="col">{t('stores.columns.kind')}</TableHead>
                <TableHead scope="col">
                  {t('stores.columns.endpoint')}
                </TableHead>
                <TableHead scope="col">{t('stores.columns.auth')}</TableHead>
                <TableHead scope="col">
                  {t('stores.columns.publications')}
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {(stores.data ?? []).map((store) => (
                <TableRow key={store.id}>
                  <TableCell>
                    {store.title}
                    <span className="sbx-mono sbx-muted block text-xs">
                      {store.id}
                    </span>
                  </TableCell>
                  <TableCell>{t(`stores.kind.${store.kind}`)}</TableCell>
                  <TableCell className="sbx-mono text-xs">
                    {store.endpoint}
                  </TableCell>
                  <TableCell>{t(`stores.auth.${store.auth.method}`)}</TableCell>
                  <TableCell>{number(store.publicationCount)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </Section>
      </div>
    </section>
  )
}

/** Раздел библиотеки: заголовок со счётчиком, переход в свой экран, таблица */
function Section({
  id,
  title,
  count,
  to,
  pending,
  error,
  retry,
  empty,
  children,
}: {
  id: SectionId
  title: string
  count: number | null
  to:
    | '/images'
    | '/network'
    | '/environment/providers'
    | '/environment/certificates'
    | '/distribution/stores'
  pending: boolean
  error: unknown
  retry: () => void
  empty: string
  children: ReactNode
}) {
  const { t } = useTranslation('library')
  const emptyShown = !pending && error === null && count === 0
  return (
    <section
      id={`library-${id}`}
      aria-labelledby={`library-${id}-title`}
      className="flex min-w-0 scroll-mt-4 flex-col gap-3 rounded-sm border border-border bg-surface p-4"
    >
      <div className="flex items-start justify-between gap-3">
        <h2
          id={`library-${id}-title`}
          tabIndex={-1}
          className="m-0 text-lg font-medium"
        >
          {title}
          {count !== null ? (
            <span className="sbx-muted ml-2 text-md font-normal">
              {t('count', { count })}
            </span>
          ) : null}
        </h2>
        <Link to={to} className="text-sm underline underline-offset-2">
          {t('open')}
        </Link>
      </div>
      {pending ? (
        <LoadingState label={t('loading')} />
      ) : error !== null ? (
        <ErrorState error={error} retry={retry} />
      ) : emptyShown ? (
        <p className="sbx-muted m-0 text-sm">{empty}</p>
      ) : (
        children
      )}
    </section>
  )
}

/** Итог проверки библиотеки: ошибки — предупреждением, они же и предупреждения — списком */
function ValidationResult({
  ok,
  issues,
  warnings,
}: {
  ok: boolean
  issues: Issue[]
  warnings: Issue[]
}) {
  const { t, i18n } = useTranslation('library')
  const text = (issue: Issue) =>
    issueText(i18n, issue, [
      'library',
      'network',
      'images',
      'settings',
      'onboarding',
    ])
  return (
    <div
      role={ok ? 'status' : 'alert'}
      className="flex flex-col gap-2 text-sm"
      aria-live="polite"
    >
      <p className="m-0 flex items-center gap-2 font-medium">
        {ok ? (
          <>
            <CircleCheck
              aria-hidden
              className="size-4 flex-none text-success"
            />
            {t('validate.ok')}
          </>
        ) : (
          <>
            <CircleAlert aria-hidden className="size-4 flex-none text-danger" />
            {t('validate.failed', { count: issues.length })}
          </>
        )}
      </p>
      {issues.length > 0 ? (
        <IssueList
          icon={CircleAlert}
          tone="text-danger"
          items={issues}
          text={text}
        />
      ) : null}
      {warnings.length > 0 ? (
        <IssueList
          icon={TriangleAlert}
          tone="text-warning"
          items={warnings}
          text={text}
        />
      ) : null}
    </div>
  )
}

function IssueList({
  icon: Icon,
  tone,
  items,
  text,
}: {
  icon: LucideIcon
  tone: string
  items: Issue[]
  text: (issue: Issue) => string
}) {
  return (
    <ul className="m-0 flex list-none flex-col gap-1 p-0">
      {items.map((issue, index) => (
        <li key={index} className="flex items-start gap-2">
          <Icon aria-hidden className={`mt-0.5 size-4 flex-none ${tone}`} />
          <span>
            {text(issue)}
            {issue.file ? ' ' : null}
            {issue.file ? (
              <span className="sbx-mono sbx-muted text-xs">
                {issue.file}
                {issue.line != null ? `:${issue.line}` : ''}
              </span>
            ) : null}
          </span>
        </li>
      ))}
    </ul>
  )
}
