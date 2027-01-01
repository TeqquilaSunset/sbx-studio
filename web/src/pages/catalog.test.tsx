// Тест маршрута /catalog (SC-34, T-3.14.5): каталог готовых образов открывается
// по адресу, рисует строки из двух хранилищ и ставит заголовок вкладки.

import { render, screen, waitFor } from '@testing-library/react'
import { RouterProvider, createMemoryHistory } from '@tanstack/react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'

import '@/app/i18n'
import '@/app/i18n-namespaces'
import { i18n } from '@/app/i18n'
import { createAppRouter } from '@/app/router'
import { api } from '@/shared/api'
import type {
  CatalogItem,
  StoreCatalog,
  StoreSummary,
} from '@/shared/api/contracts'
import { resetMockSettings } from '@/shared/api/mock/mock-api'

const NEXUS: StoreSummary = {
  id: 'corp-nexus',
  title: 'Корпоративный Nexus',
  kind: 'oci',
  endpoint: 'nexus.corp.local:8443',
  namespace: 'sbx',
  pathPrefix: null,
  auth: { method: 'credentials', username: 'sbx-deploy' },
  baseHash: 'h-nexus',
  ca: null,
  file: null,
  publicationCount: 1,
  credentialPresent: true,
}

const BACKUP: StoreSummary = {
  id: 'backup-tars',
  title: 'Резервные тары',
  kind: 'file',
  endpoint: 'https://nexus.corp.local',
  namespace: 'sbx',
  pathPrefix: null,
  auth: { method: 'anonymous' },
  baseHash: 'h-backup',
  ca: null,
  file: { type: 'nexus-raw', repository: 'sbx-images' },
  publicationCount: 1,
  credentialPresent: false,
}

function item(image: string, version: string, title: string): CatalogItem {
  return {
    image,
    version,
    title,
    size: 1000,
    createdAt: '2026-12-13T08:00:00.000Z',
    digest: `sha256:${'a'.repeat(64)}`,
    reference: `${image}:${version}`,
    present: false,
    published: false,
  }
}

function catalog(store: string, items: CatalogItem[]): StoreCatalog {
  return { store, checkedAt: '2026-12-16T10:00:00.000Z', items }
}

afterEach(async () => {
  vi.restoreAllMocks()
  resetMockSettings()
  await i18n.changeLanguage('ru')
})

describe('маршрут /catalog (SC-34, T-3.14.5)', () => {
  it('открывает каталог готовых образов и рисует строки двух хранилищ', async () => {
    vi.spyOn(api, 'listStores').mockResolvedValue([NEXUS, BACKUP])
    vi.spyOn(api, 'catalog').mockImplementation(async (storeId) =>
      storeId === 'corp-nexus'
        ? catalog('corp-nexus', [
            item('dotnet10', '1.0.0', '.NET 10 SDK + OpenCode'),
          ])
        : catalog('backup-tars', [item('opencode', '0.1.0', 'OpenCode')]),
    )
    vi.spyOn(api, 'listTemplates').mockResolvedValue([])
    vi.spyOn(api, 'listSandboxes').mockResolvedValue([])
    vi.spyOn(api, 'listProfiles').mockResolvedValue({
      profiles: [],
      unreadableFiles: [],
    })
    vi.spyOn(api, 'alerts').mockResolvedValue({
      items: [],
      unchecked: [],
      checkedAt: '2026-12-16T10:00:00.000Z',
    })
    vi.spyOn(api, 'listImages').mockResolvedValue([])

    const history = createMemoryHistory({ initialEntries: ['/catalog'] })
    const router = createAppRouter(history)
    render(<RouterProvider router={router} />)

    expect(
      await screen.findByRole('heading', {
        name: 'Готовые образы',
        level: 1,
      }),
    ).toBeInTheDocument()
    await waitFor(() =>
      expect(
        document.querySelector(
          '[data-catalog-row="corp-nexus:dotnet10:1.0.0"]',
        ),
      ).not.toBeNull(),
    )
    expect(
      document.querySelector('[data-catalog-row="backup-tars:opencode:0.1.0"]'),
    ).not.toBeNull()
    await waitFor(() =>
      expect(document.title).toBe('Готовые образы — sbx-studio'),
    )
  })
})
