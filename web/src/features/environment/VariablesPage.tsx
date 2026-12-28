// Экран «Переменные окружения» (SC-15, FR-ENV-03/05/08): схема уровней
// «образ → песочница → сеанс», эффективные переменные образа и фактические
// переменные песочницы. Поле env образа редактируется только в «Образах»
// (T-3.11.8) — здесь переход к редактору. Переменные образа работают
// без sbx; раздел песочницы показывает EnvironmentNotice без клиента.

import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { useTranslation } from 'react-i18next'

import { ApiError, api } from '@/shared/api'
import { useSandboxes } from '@/features/sandboxes/use-sandboxes'
import { EnvironmentNotice } from '@/features/shell/EnvironmentNotice'
import { useEnvironment } from '@/features/shell/use-environment'
import {
  EmptyState,
  ErrorCard,
  ErrorState,
  LoadingState,
} from '@/features/shell/states'
import { Button } from '@/shared/ui/button'
import { Field } from '@/shared/ui/field'
import { Select } from '@/shared/ui/select'

import { EnvEntriesTable } from './EnvEntriesTable'
import { SandboxEnvView } from './SandboxEnvView'

function LevelCard({
  title,
  description,
  when,
}: {
  title: string
  description: string
  when: string
}) {
  return (
    <li className="flex flex-1 flex-col gap-1 rounded-sm border border-border p-3">
      <p className="m-0 text-md font-medium">{title}</p>
      <p className="sbx-muted m-0 text-sm">{description}</p>
      <p className="m-0 text-sm text-accent">{when}</p>
    </li>
  )
}

/** Последний открытый образ на экране «Переменные окружения» */
const LAST_IMAGE_KEY = 'sbx.variables.imageId'

function readLastImage(): string {
  try {
    return window.localStorage.getItem(LAST_IMAGE_KEY) ?? ''
  } catch {
    // хранилище недоступно (запрет или приватный режим) — выбора нет
    return ''
  }
}

function writeLastImage(value: string): void {
  try {
    window.localStorage.setItem(LAST_IMAGE_KEY, value)
  } catch {
    // запрет записи: выбор образа живёт до перезагрузки страницы
  }
}

function ImageSection() {
  const { t } = useTranslation(['environment', 'common'])
  const images = useQuery({
    queryKey: ['library', 'images', 'list'],
    queryFn: () => api.listImages(),
  })
  const [chosen, setChosen] = useState(readLastImage)
  const list = images.data ?? []
  const imageId = list.some((item) => item.id === chosen)
    ? chosen
    : (list[0]?.id ?? '')

  const effective = useQuery({
    queryKey: ['environment', 'image-env', imageId],
    queryFn: () => api.imageEnv(imageId),
    enabled: imageId !== '',
  })

  let content
  if (images.isPending) {
    content = <LoadingState label={t('variables.imageSection.loading')} />
  } else if (images.isError) {
    content = (
      <ErrorState error={images.error} retry={() => void images.refetch()} />
    )
  } else if (list.length === 0) {
    content = (
      <EmptyState
        title={t('variables.imageSection.noImages')}
        hint={t('variables.imageSection.noImagesHint')}
      />
    )
  } else {
    content = (
      <>
        <Field
          label={t('variables.imageSection.imageLabel')}
          className="max-w-xs"
        >
          <Select
            value={imageId}
            onChange={(event) => {
              setChosen(event.target.value)
              writeLastImage(event.target.value)
            }}
          >
            {list.map((item) => (
              <option key={item.id} value={item.id}>
                {item.title ? `${item.id} — ${item.title}` : item.id}
              </option>
            ))}
          </Select>
        </Field>

        <div className="flex flex-col gap-2">
          {effective.isPending ? (
            <LoadingState label={t('variables.imageSection.loading')} />
          ) : effective.isError ? (
            <div className="flex flex-col items-start gap-2">
              {effective.error instanceof ApiError ? (
                <ErrorCard error={effective.error.body} />
              ) : (
                <p role="alert" className="m-0 text-sm text-danger">
                  {t('variables.imageSection.loadFailed')}
                </p>
              )}
              <Button
                variant="secondary"
                size="sm"
                onClick={() => void effective.refetch()}
              >
                {t('common:actions.retry')}
              </Button>
            </div>
          ) : (
            <>
              <EnvEntriesTable
                entries={effective.data ?? []}
                kind="image"
                ariaLabel={t('variables.imageSection.tableLabel', {
                  image: imageId,
                })}
                emptyTitle={t('variables.imageSection.empty')}
                emptyHint={t('variables.imageSection.emptyHint')}
              />
              {/* Образ редактируется только в «Образах» (T-3.11.8): здесь —
                  эффективные значения и переход к редактору */}
              <div className="flex flex-wrap items-center gap-3">
                <Button variant="secondary" size="sm" asChild>
                  <Link to="/images" search={{ image: imageId }}>
                    {t('variables.imageSection.openEditor')}
                  </Link>
                </Button>
              </div>
            </>
          )}
        </div>
      </>
    )
  }

  return (
    <section
      aria-labelledby="variables-image-heading"
      className="flex flex-col gap-3"
    >
      <h2 id="variables-image-heading" className="m-0 text-lg font-medium">
        {t('variables.imageSection.title')}
      </h2>
      {content}
    </section>
  )
}

function SandboxSection() {
  const { t } = useTranslation(['environment', 'common'])
  const environment = useEnvironment()
  const sandboxes = useSandboxes()
  const [chosen, setChosen] = useState('')
  const list = sandboxes.data ?? []
  const selected = list.some((item) => item.name === chosen)
    ? chosen
    : (list[0]?.name ?? '')
  const selectedSummary = list.find((item) => item.name === selected)

  let content
  if (environment.kind === 'loading') {
    content = <LoadingState label={t('variables.sandboxSection.loading')} />
  } else if (environment.kind !== 'ok') {
    content = <EnvironmentNotice kind={environment.kind} />
  } else if (sandboxes.isPending) {
    content = <LoadingState label={t('variables.sandboxSection.loading')} />
  } else if (sandboxes.isError) {
    content = (
      <ErrorState
        error={sandboxes.error}
        retry={() => void sandboxes.refetch()}
      />
    )
  } else if (list.length === 0) {
    content = (
      <EmptyState
        title={t('variables.sandboxSection.noSandboxes')}
        hint={t('variables.sandboxSection.noSandboxesHint')}
      />
    )
  } else {
    content = (
      <>
        <Field
          label={t('variables.sandboxSection.sandboxLabel')}
          hint={t('variables.sandboxSection.sandboxHint')}
          className="max-w-xs"
        >
          <Select
            value={selected}
            onChange={(event) => setChosen(event.target.value)}
          >
            {list.map((item) => (
              <option key={item.name} value={item.name}>
                {item.name}
              </option>
            ))}
          </Select>
        </Field>
        <SandboxEnvView name={selected} state={selectedSummary?.status} />
      </>
    )
  }

  return (
    <section
      aria-labelledby="variables-sandbox-heading"
      className="flex flex-col gap-3"
    >
      <div className="flex flex-col gap-1">
        <h2 id="variables-sandbox-heading" className="m-0 text-lg font-medium">
          {t('variables.sandboxSection.title')}
        </h2>
        <p className="sbx-muted m-0 max-w-[70ch] text-md">
          {t('variables.sandboxSection.intro')}
        </p>
      </div>
      {content}
    </section>
  )
}

export function VariablesPage() {
  const { t } = useTranslation('environment')
  return (
    <div className="flex flex-col gap-6">
      <header className="flex flex-col gap-1">
        <h1 className="m-0 text-xl font-medium tracking-[-0.01em]">
          {t('variables.title')}
        </h1>
        <p className="sbx-muted m-0 max-w-[70ch] text-md">
          {t('variables.subtitle')}
        </p>
      </header>

      <details data-testid="variables-levels">
        <summary className="cursor-pointer text-lg font-medium">
          {t('variables.levels.title')}
        </summary>
        <div className="mt-2 flex flex-col gap-2">
          <p className="sbx-muted m-0 max-w-[70ch] text-md">
            {t('variables.levels.intro')}
          </p>
          <ol className="m-0 flex list-none flex-col gap-2 p-0 md:flex-row">
            <LevelCard
              title={t('variables.levels.image.name')}
              description={t('variables.levels.image.description')}
              when={t('variables.levels.image.when')}
            />
            <LevelCard
              title={t('variables.levels.sandbox.name')}
              description={t('variables.levels.sandbox.description')}
              when={t('variables.levels.sandbox.when')}
            />
            <LevelCard
              title={t('variables.levels.session.name')}
              description={t('variables.levels.session.description')}
              when={t('variables.levels.session.when')}
            />
          </ol>
        </div>
      </details>

      <ImageSection />
      <SandboxSection />
    </div>
  )
}
