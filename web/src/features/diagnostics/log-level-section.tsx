// Карточка «Журнал демона» в «Настройках sbx» (T-3.6.4, FR-DIA-11; с
// T-3.11.11 смонтирована на /settings/sbx вместо «Доктора» — настройки sbx
// в одном разделе): действующие уровни по категориям general/proxy
// (unknown — «неизвестно»), выбор уровня из известных (debug, info, warn,
// error) и «Применить» — операция `system.log_level` на месте; после
// успеха уровни и «Доктор» перечитываются (events.ts и страховка в
// disk-operation). В демо-режиме применение скрыто с пояснением.

import { useEffect, useState } from 'react'
import { useRouter } from '@tanstack/react-router'
import { useTranslation } from 'react-i18next'

import type { Operation } from '@/shared/api/contracts'
import type { DaemonLogLevels } from '@/shared/api/domains/diagnostics'
import { ApiErrorCard } from '@/features/network/ApiErrorCard'
import { ErrorState, LoadingState } from '@/features/shell/states'
import { Button } from '@/shared/ui/button'
import { Field } from '@/shared/ui/field'
import { Select } from '@/shared/ui/select'
import { useSystemStatus } from '@/shared/api/queries'

import { apiErrorBody, useLogLevels, useSubmitLogLevel } from './disk-queries'
import { DaemonNotRunningBlock, DiskOperationView } from './disk-operation'

/** Известные уровни журнала демона (T-3.6.4) */
const LEVELS = ['debug', 'info', 'warn', 'error'] as const
const CATEGORIES = ['general', 'proxy'] as const

type Category = (typeof CATEGORIES)[number]

/** Подпись уровня: известные — словарём, прочее — как есть */
function levelLabel(t: (key: string) => string, level: string): string {
  const known = LEVELS.some((item) => item === level)
  if (!known && level !== 'unknown') return level
  return t(`logLevel.level.${level}`)
}

/** Уровень категории из ответа: missing — «unknown» */
function levelOf(levels: DaemonLogLevels, category: Category): string {
  return levels[category] ?? 'unknown'
}

export function LogLevelSection() {
  const { t } = useTranslation('diagnostics')
  const router = useRouter()
  const demo = useSystemStatus().data?.demo === true
  const levels = useLogLevels()
  const submit = useSubmitLogLevel()
  const [operation, setOperation] = useState<Operation | null>(null)

  // Якорь #log-level из строки «Уровень журнала демона» на «Докторе»:
  // карточка в поле зрения при входе и при повторном действии
  useEffect(() => {
    const scroll = () =>
      document.getElementById('log-level')?.scrollIntoView({ block: 'start' })
    let timer: number | undefined
    const scrollToLogLevel = () => {
      if (router.state.location.hash !== 'log-level') return
      scroll()
      window.clearTimeout(timer)
      timer = window.setTimeout(scroll, 800)
    }
    scrollToLogLevel()
    const unsubscribe = router.subscribe('onResolved', scrollToLogLevel)
    return () => {
      unsubscribe()
      window.clearTimeout(timer)
    }
  }, [router])
  // Черновик выбора привязан к прочитанному ответу: после перечитывания
  // (успех операции, инвалидация) он сам становится неактуальным
  const [draft, setDraft] = useState<{
    basedOn: DaemonLogLevels
    levels: Record<Category, string>
  } | null>(null)

  const data = levels.data
  // Черновик действует, только пока не перечитали уровни
  const activeDraft = draft !== null && draft.basedOn === data ? draft : null

  const current = (category: Category): string =>
    activeDraft !== null
      ? activeDraft.levels[category]
      : data
        ? levelOf(data, category)
        : 'unknown'

  const changedCategories = (): Category[] => {
    if (data === undefined || activeDraft === null) return []
    return CATEGORIES.filter(
      (category) => activeDraft.levels[category] !== levelOf(data, category),
    )
  }

  const apply = async () => {
    if (data === undefined || activeDraft === null || submit.isPending) return
    const targets = changedCategories()
    const first = targets[0]
    if (targets.length === 0 || first === undefined) return
    // Отказ подачи не прерывает экран: ошибку покажет DiskOperationView
    // через submitError
    try {
      // Одинаковый уровень на обе категории — одна операция target=all;
      // иначе по операции на категорию
      const both = targets.length === CATEGORIES.length
      const sameLevel =
        both &&
        new Set(targets.map((category) => activeDraft.levels[category]))
          .size === 1
      if (both && sameLevel) {
        const op = await submit.mutateAsync({
          target: 'all',
          level: activeDraft.levels[first],
        })
        setOperation(op)
        return
      }
      let last: Operation | null = null
      for (const category of targets) {
        last = await submit.mutateAsync({
          target: category,
          level: activeDraft.levels[category],
        })
      }
      if (last !== null) setOperation(last)
    } catch {
      // Ошибка уже в submit.error — карточка показывается и без операции
    }
  }

  const errorBody = apiErrorBody(levels.error)
  const daemonDown = errorBody?.code === 'daemon.not_running'
  const pendingChanges = changedCategories().length > 0

  return (
    <section
      id="log-level"
      aria-label={t('logLevel.title')}
      className="sbx-surface rounded-lg p-4"
      data-testid="log-level-card"
    >
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <h2 className="m-0 text-lg font-medium">{t('logLevel.title')}</h2>
        {!demo ? (
          <Button
            variant="secondary"
            size="sm"
            className="ml-auto"
            disabled={!pendingChanges || submit.isPending || levels.isPending}
            onClick={() => void apply()}
          >
            {t('logLevel.apply')}
          </Button>
        ) : null}
      </div>
      <p className="sbx-muted m-0 mt-1 text-sm">{t('logLevel.hint')}</p>

      {levels.isPending ? <LoadingState label={t('logLevel.loading')} /> : null}
      {levels.isError ? (
        daemonDown ? (
          <div className="mt-2">
            <DaemonNotRunningBlock
              title={t('logLevel.readFailedTitle')}
              error={levels.error}
            />
          </div>
        ) : errorBody !== null ? (
          <div className="mt-2">
            <ApiErrorCard
              title={t('logLevel.readFailedTitle')}
              error={errorBody}
              namespaces={['diagnostics', 'common']}
            />
          </div>
        ) : (
          <div className="mt-2">
            <ErrorState
              error={levels.error}
              retry={() => void levels.refetch()}
            />
          </div>
        )
      ) : null}

      {data ? (
        <div
          className="mt-2 grid gap-2 sm:grid-cols-2"
          data-testid="log-levels"
        >
          {CATEGORIES.map((category) => (
            <Field key={category} label={t(`logLevel.category.${category}`)}>
              <Select
                value={current(category)}
                disabled={demo}
                onChange={(event) => {
                  const level = event.target.value
                  setDraft({
                    basedOn: data,
                    levels: {
                      general:
                        activeDraft?.levels.general ?? levelOf(data, 'general'),
                      proxy:
                        activeDraft?.levels.proxy ?? levelOf(data, 'proxy'),
                      [category]: level,
                    },
                  })
                }}
                aria-label={t(`logLevel.category.${category}`)}
              >
                {LEVELS.map((level) => (
                  <option key={level} value={level}>
                    {levelLabel((key) => t(key), level)}
                  </option>
                ))}
                {/* Прочитанный уровень вне известных — показать как есть */}
                {!LEVELS.includes(
                  levelOf(data, category) as (typeof LEVELS)[number],
                ) ? (
                  <option value={levelOf(data, category)}>
                    {levelOf(data, category) === 'unknown'
                      ? t('logLevel.level.unknown')
                      : levelOf(data, category)}
                  </option>
                ) : null}
              </Select>
            </Field>
          ))}
        </div>
      ) : null}

      {operation !== null || submit.error !== null ? (
        <div className="mt-3">
          <DiskOperationView
            operationId={operation?.id ?? null}
            submitError={submit.error}
            failedTitle={t('logLevel.failedTitle')}
            successText={t('logLevel.success')}
          />
        </div>
      ) : null}
    </section>
  )
}
