// Проверка пути к реестру (FR-SET-04, T-3.6.11): кнопка запускает пробу
// POST /system/registry-path только по действию пользователя (NFR-PRV-01);
// итог по статусу — подписи словаря, рядом httpStatus и elapsedMs (Intl).
// Действие при проблемах — ссылка «Открыть диагностику». В демо-режиме
// кнопка скрыта с пояснением (registry_path.demo).

import { useState } from 'react'
import { Link } from '@tanstack/react-router'
import { useTranslation } from 'react-i18next'

import { ApiError, api } from '@/shared/api'
import type { ErrorBody } from '@/shared/api/contracts'
import type { RegistryPath } from '@/shared/api/domains/sbx-settings'
import { useSystemStatus } from '@/shared/api/queries'
import { ApiErrorCard } from '@/features/network/ApiErrorCard'
import { hintText } from '@/features/shell/message-text'
import { Button } from '@/shared/ui/button'
import { StatusBadge } from '@/shared/ui/status-badge'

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

export function RegistryPathCheck() {
  const { t, i18n } = useTranslation(['settings', 'common'])
  const demo = useSystemStatus().data?.demo === true
  const [checking, setChecking] = useState(false)
  const [result, setResult] = useState<RegistryPath | null>(null)
  const [error, setError] = useState<ErrorBody | null>(null)

  const check = () => {
    setChecking(true)
    setError(null)
    api
      .checkRegistryPath()
      .then((path) => setResult(path))
      .catch((cause: unknown) => setError(toErrorBody(cause)))
      .finally(() => setChecking(false))
  }

  const statusLabel = (status: RegistryPath['status']): string => {
    const key = `sbxSettings.registry.status.${status}`
    const translated = t(key, { ns: 'settings' })
    if (translated !== key) return translated
    return t('sbxSettings.registry.statusFallback', {
      ns: 'settings',
      status,
    })
  }

  const elapsedText = (ms: number | null | undefined): string =>
    new Intl.NumberFormat(i18n.language).format(ms ?? 0)

  return (
    <section
      aria-label={t('sbxSettings.registry.title')}
      className="flex flex-col gap-3"
      data-testid="sbx-registry-path"
    >
      <h2 className="m-0 text-lg font-medium">
        {t('sbxSettings.registry.title')}
      </h2>
      <p className="m-0 max-w-[70ch] text-md text-fg-muted">
        {t('sbxSettings.registry.description')}
      </p>

      {demo ? (
        <p role="note" className="m-0 text-md text-fg-muted">
          {hintText(i18n, 'registry_path.demo')}
        </p>
      ) : (
        <div>
          <Button
            variant="secondary"
            size="sm"
            disabled={checking}
            onClick={check}
          >
            {t('sbxSettings.registry.button')}
          </Button>
          {checking ? (
            <p role="status" className="m-0 mt-2 text-sm text-fg-muted">
              {t('sbxSettings.registry.checking')}
            </p>
          ) : null}
        </div>
      )}

      {error ? (
        <ApiErrorCard
          title={t('sbxSettings.registry.checkFailed')}
          error={error}
          namespaces={['common']}
        />
      ) : null}

      {result ? (
        <div
          className="sbx-surface flex flex-col gap-2 rounded-sm p-3"
          data-testid="sbx-registry-result"
        >
          <p className="m-0 flex flex-wrap items-center gap-2 text-md font-medium">
            {t('sbxSettings.registry.result')}
            <StatusBadge
              tone={
                result.status === 'healthy'
                  ? 'success'
                  : result.status === 'network'
                    ? 'danger'
                    : 'warning'
              }
            >
              {statusLabel(result.status)}
            </StatusBadge>
          </p>
          {result.httpStatus !== null && result.httpStatus !== undefined ? (
            <p className="sbx-mono m-0 text-sm">
              {t('sbxSettings.registry.httpStatus', {
                code: result.httpStatus,
              })}
            </p>
          ) : null}
          {result.elapsedMs !== null && result.elapsedMs !== undefined ? (
            <p className="sbx-mono m-0 text-sm">
              {t('sbxSettings.registry.elapsed', {
                ms: elapsedText(result.elapsedMs),
              })}
            </p>
          ) : null}
          {result.status !== 'healthy' ? (
            <Link
              to="/diagnostics"
              className="w-fit text-sm underline underline-offset-2 hover:text-fg-muted"
            >
              {t('sbxSettings.registry.openDiagnostics')}
            </Link>
          ) : null}
        </div>
      ) : null}
    </section>
  )
}
