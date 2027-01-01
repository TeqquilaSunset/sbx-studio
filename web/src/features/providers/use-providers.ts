// Запросы раздела провайдеров: карточки списка с доменом ключа из
// документа, документ провайдера с хешем и активный провайдер песочницы.

import { useQuery, type UseQueryResult } from '@tanstack/react-query'

import { api } from '@/shared/api'
import type {
  DocumentEnvelope,
  ProviderView,
  SandboxProvider,
} from '@/shared/api/contracts'

export const providerListKey = ['library', 'providers', 'list'] as const

export function providerDocumentKey(name: string) {
  return ['library', 'providers', 'document', name] as const
}

export function sandboxProviderKey(sandbox: string) {
  return ['sandboxes', 'provider', sandbox] as const
}

/** Карточка списка: поля ProviderView и домен ключа из auth.secret.host */
export interface ProviderCard extends ProviderView {
  secretHost: string
}

/** Хост адреса API провайдера: запасной домен ключа, если привязка не задана. */
export function hostFromEndpoint(endpoint: string): string {
  try {
    return new URL(endpoint).hostname
  } catch {
    return ''
  }
}

/** Домен ключа провайдера: `auth.secret.host` из документа или хост адреса API. */
export function providerSecretHost(card: {
  secretHost?: string
  endpoint: string
}): string {
  if (card.secretHost !== undefined && card.secretHost !== '') {
    return card.secretHost
  }
  return hostFromEndpoint(card.endpoint)
}

function secretHostOf(document: Record<string, unknown>): string {
  const auth = document.auth
  if (auth === null || typeof auth !== 'object') return ''
  const secret = (auth as Record<string, unknown>).secret
  if (secret === null || typeof secret !== 'object') return ''
  const host = (secret as Record<string, unknown>).host
  return typeof host === 'string' ? host : ''
}

/** Список провайдеров; для привязки ключа дочитывает домен из документа */
export async function loadProviderCards(): Promise<ProviderCard[]> {
  const providers = await api.listProviders()
  return Promise.all(
    providers.map(async (provider) => {
      if (provider.secretEnv == null || provider.secretEnv === '') {
        return { ...provider, secretHost: '' }
      }
      try {
        const envelope = await api.readProvider(provider.name)
        return {
          ...provider,
          secretHost: secretHostOf(envelope.document),
        }
      } catch {
        return { ...provider, secretHost: '' }
      }
    }),
  )
}

/** Карточки провайдеров библиотеки (FR-PRV-01) */
export function useProviderCards(): UseQueryResult<ProviderCard[]> {
  return useQuery({
    queryKey: providerListKey,
    queryFn: loadProviderCards,
  })
}

/** Документ провайдера для редактора (FR-PRV-02) */
export function useProviderDocument(
  name: string,
): UseQueryResult<DocumentEnvelope> {
  return useQuery({
    queryKey: providerDocumentKey(name),
    queryFn: () => api.readProvider(name),
    enabled: name !== '',
  })
}

/** Активный провайдер песочницы (FR-PRV-04) */
export function useSandboxProvider(
  sandbox: string,
): UseQueryResult<SandboxProvider> {
  return useQuery({
    queryKey: sandboxProviderKey(sandbox),
    queryFn: () => api.sandboxProvider(sandbox),
    enabled: sandbox !== '',
  })
}
