// Действия из журнала отсечённых (T-2.6.6, FR-NET-07, сценарий F-02):
// разрешить этой песочнице (операция policy.rule, действует сразу),
// добавить в образ (PUT образа + напоминание о пересборке), добавить в группу
// (PUT группы). Каждое действие — не больше трёх кликов: строка → диалог →
// «Применить».

import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useQuery, useQueryClient } from '@tanstack/react-query'

import { ApiError } from '@/shared/api'
import type { LogEntry } from '@/shared/api/domains/network-rules'
import {
  listImages,
  readImage,
  readImageState,
  saveImage,
} from '@/features/images/api'
import {
  normalizeImageDocument,
  normalizeImageDocumentForSave,
} from '@/features/images/model'
import {
  listNetworkGroups,
  readNetworkGroup,
  saveNetworkGroup,
} from '@/features/network/api'
import type { NetworkGroupDocument } from '@/features/network/model'
import { ApiErrorCard } from '@/features/network/ApiErrorCard'
import { useCreateSandboxRule } from '@/features/network/use-network'
import { Button } from '@/shared/ui/button'
import { Dialog } from '@/shared/ui/dialog'
import { Field } from '@/shared/ui/field'
import { Radio } from '@/shared/ui/radio'
import { Select } from '@/shared/ui/select'

export type HostActionScope = 'sandbox' | 'image' | 'group'

export interface HostActionDialogProps {
  entry: LogEntry
  onClose: () => void
  /** Операция правила подана — панель следит за её завершением */
  onOperation: (opId: string) => void
  /** Образ изменён — показать напоминание о пересборке */
  onImageChanged: (imageId: string) => void
  /** Хост уже был в образе: файл не менялся; outdated — правила образа изменены */
  onImageExists: (imageId: string, outdated: boolean) => void
  /** Хост добавлен в группу — короткое уведомление */
  onGroupChanged: (groupTitle: string) => void
  /** Демо-режим: карточку причины можно открыть, применять нельзя */
  readOnly?: boolean
  /** Область действия при открытии: действия строки журнала открывают сразу образ или группу */
  initialScope?: HostActionScope
}

export function HostActionDialog({
  entry,
  onClose,
  onOperation,
  onImageChanged,
  onImageExists,
  onGroupChanged,
  readOnly = false,
  initialScope = 'sandbox',
}: HostActionDialogProps) {
  const { t } = useTranslation('network')
  const queryClient = useQueryClient()
  const createRule = useCreateSandboxRule()
  const [scope, setScope] = useState<HostActionScope>(initialScope)
  const [imageId, setImageId] = useState('')
  const [groupId, setGroupId] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<ApiError | null>(null)
  const [failed, setFailed] = useState(false)

  const images = useQuery({
    queryKey: ['library', 'images', 'list'],
    queryFn: listImages,
    enabled: scope === 'image',
    staleTime: 5_000,
  })
  const groups = useQuery({
    queryKey: ['library', 'network', 'ids'],
    queryFn: listNetworkGroups,
    enabled: scope === 'group',
    staleTime: 5_000,
  })

  const reasonText = /default deny/i.test(entry.reason ?? '')
    ? t('action.reasonDefaultDeny')
    : entry.reason || t('action.reasonUnknown')

  const canApply =
    !readOnly &&
    !saving &&
    !createRule.isPending &&
    (scope === 'sandbox'
      ? true
      : scope === 'image'
        ? imageId !== ''
        : groupId !== '')

  const apply = async () => {
    if (!canApply) return
    setError(null)
    setFailed(false)
    setSaving(true)
    try {
      if (scope === 'sandbox') {
        const operation = await createRule.mutateAsync({
          sandbox: entry.sandboxId,
          decision: 'allow',
          resources: [entry.host],
        })
        onOperation(operation.id)
        onClose()
      } else if (scope === 'image') {
        const envelope = await readImage(imageId)
        const document = normalizeImageDocument(
          envelope.document as Record<string, unknown>,
        )
        if (document.network.allow.includes(entry.host)) {
          // Хост уже в образе: файл не переписываем; пересборка нужна только
          // если правила образа изменены после сборки
          let outdated = false
          try {
            outdated = (await readImageState(imageId)).outdated
          } catch {
            outdated = false
          }
          onImageExists(imageId, outdated)
          onClose()
          return
        }
        document.network.allow = [...document.network.allow, entry.host]
        await saveImage(
          imageId,
          normalizeImageDocumentForSave(document),
          envelope.hash,
        )
        await queryClient.invalidateQueries({ queryKey: ['library'] })
        onImageChanged(imageId)
        onClose()
      } else {
        const envelope = await readNetworkGroup(groupId)
        const document = envelope.document as unknown as NetworkGroupDocument
        const hosts = Array.isArray(document.hosts) ? document.hosts : []
        const nextHosts = hosts.includes(entry.host)
          ? hosts
          : [...hosts, entry.host]
        const summary = (groups.data ?? []).find((item) => item.id === groupId)
        await saveNetworkGroup(
          groupId,
          { ...document, hosts: nextHosts },
          envelope.hash,
        )
        await queryClient.invalidateQueries({ queryKey: ['library'] })
        onGroupChanged(summary?.title ?? groupId)
        onClose()
      }
    } catch (caught) {
      if (caught instanceof ApiError) {
        setError(caught)
      } else {
        setFailed(true)
      }
    } finally {
      setSaving(false)
    }
  }

  return (
    <Dialog
      open
      onClose={onClose}
      title={t('action.title', { host: entry.host })}
      size="md"
      onPrimary={() => void apply()}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            {t('action.cancel')}
          </Button>
          <Button
            variant="primary"
            disabled={!canApply}
            loading={saving || createRule.isPending}
            onClick={() => void apply()}
          >
            {t('action.apply')}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        <div className="flex flex-col gap-1">
          <p className="m-0 text-md">
            {t('action.sandboxLine', {
              sandbox: entry.sandboxId,
              host: entry.host,
            })}
          </p>
          <p className="sbx-muted m-0 text-md">
            {t('action.reason', { reason: reasonText })}
          </p>
        </div>

        <fieldset className="flex flex-col gap-2">
          <legend className="font-medium text-fg">
            {t('action.scopeLegend')}
          </legend>
          <Radio
            name="host-action-scope"
            label={t('action.scopeSandbox')}
            inputProps={{
              checked: scope === 'sandbox',
              onChange: () => setScope('sandbox'),
            }}
          />
          {scope === 'sandbox' ? (
            <p className="sbx-muted m-0 ml-6 text-sm">
              {t('action.scopeSandboxHint')}
            </p>
          ) : null}
          <Radio
            name="host-action-scope"
            label={t('action.scopeImage')}
            inputProps={{
              checked: scope === 'image',
              onChange: () => setScope('image'),
            }}
          />
          {scope === 'image' ? (
            <div className="ml-6 flex flex-col gap-2">
              <Field
                label={t('action.imageLabel')}
                hint={t('action.scopeImageHint')}
              >
                <Select
                  value={imageId}
                  onChange={(event) => setImageId(event.target.value)}
                >
                  <option value="">{t('action.chooseImage')}</option>
                  {(images.data ?? []).map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.title} ({item.id})
                    </option>
                  ))}
                </Select>
              </Field>
              {images.isPending ? (
                <p className="sbx-muted m-0 text-sm">
                  {t('action.imagesLoading')}
                </p>
              ) : null}
              {images.isError ? (
                <p className="m-0 text-sm text-danger">
                  {t('action.imagesFailed')}
                </p>
              ) : null}
            </div>
          ) : null}
          <Radio
            name="host-action-scope"
            label={t('action.scopeGroup')}
            inputProps={{
              checked: scope === 'group',
              onChange: () => setScope('group'),
            }}
          />
          {scope === 'group' ? (
            <div className="ml-6 flex flex-col gap-2">
              <Field
                label={t('action.groupLabel')}
                hint={t('action.scopeGroupHint')}
              >
                <Select
                  value={groupId}
                  onChange={(event) => setGroupId(event.target.value)}
                >
                  <option value="">{t('action.chooseGroup')}</option>
                  {(groups.data ?? []).map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.title} ({item.id})
                    </option>
                  ))}
                </Select>
              </Field>
              {groups.isPending ? (
                <p className="sbx-muted m-0 text-sm">
                  {t('action.groupsLoading')}
                </p>
              ) : null}
              {groups.isError ? (
                <p className="m-0 text-sm text-danger">
                  {t('action.groupsFailed')}
                </p>
              ) : null}
            </div>
          ) : null}
        </fieldset>

        {error ? (
          <ApiErrorCard
            title={t('action.failed')}
            error={error.body}
            namespaces={['network', 'operations']}
          />
        ) : null}
        {failed ? (
          <p role="alert" className="m-0 text-md text-danger">
            {t('action.failed')}
          </p>
        ) : null}
      </div>
    </Dialog>
  )
}
