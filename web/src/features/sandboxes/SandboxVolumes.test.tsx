// Тесты блока «Тома» карточки песочницы: список томов песочницы и пустое состояние.

import { render, screen } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, describe, expect, it, vi } from 'vitest'

import '@/app/i18n'
import '@/app/i18n-namespaces'
import { ApiError, api } from '@/shared/api'
import type { VolumeView } from '@/shared/api/contracts'

import { SandboxVolumes } from './SandboxVolumes'

function renderBlock(sandbox = 'dotnet10') {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  return render(
    <QueryClientProvider client={client}>
      <SandboxVolumes sandbox={sandbox} />
    </QueryClientProvider>,
  )
}

const VOLUMES: VolumeView[] = [
  {
    name: 'v1',
    sandbox: 'dotnet10',
    path: '/home/agent/.nuget/packages',
    size: '2g',
    mode: '0755',
    mounted: true,
    inUse: true,
    sandboxExists: true,
  },
  {
    name: 'v2',
    sandbox: 'dotnet10',
    path: '/home/agent/.local/share',
    size: '1g',
    mode: '0755',
    mounted: false,
    inUse: false,
    sandboxExists: true,
  },
]

afterEach(() => {
  vi.restoreAllMocks()
})

describe('SandboxVolumes', () => {
  it('показывает тома песочницы: путь, размер, смонтирован', async () => {
    const list = vi.spyOn(api, 'listVolumes').mockResolvedValue(VOLUMES)
    renderBlock('dotnet10')

    expect(
      await screen.findByText('/home/agent/.nuget/packages'),
    ).toBeInTheDocument()
    expect(screen.getByText('/home/agent/.local/share')).toBeInTheDocument()
    expect(screen.getByText('2g')).toBeInTheDocument()
    expect(screen.getByText('1g')).toBeInTheDocument()
    expect(screen.getByText('смонтирован')).toBeInTheDocument()
    expect(screen.getByText('не смонтирован')).toBeInTheDocument()
    expect(list).toHaveBeenCalledWith('dotnet10')
  })

  it('без томов показывает пояснение', async () => {
    vi.spyOn(api, 'listVolumes').mockResolvedValue([])
    renderBlock('dotnet10')

    expect(
      await screen.findByText('У песочницы нет постоянных томов'),
    ).toBeInTheDocument()
  })

  it('при ошибке показывает карточку ошибки', async () => {
    vi.spyOn(api, 'listVolumes').mockRejectedValue(
      new ApiError(503, {
        code: 'system.no_sbx',
        params: {},
        technical: 'no sbx',
        details: [],
        hints: [],
        output: '',
      }),
    )
    renderBlock('dotnet10')

    expect(await screen.findByRole('alert')).toBeInTheDocument()
    expect(screen.getByText(/Клиент sbx недоступен/)).toBeInTheDocument()
  })
})
