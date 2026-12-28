// Тесты данных списка образов (T-2.2.2): соответствие шаблона и тара образу,
// последние проверки из отчёта сборки, песочницы шаблона; недоступный
// источник не роняет список, а даёт «неизвестно».

import { afterEach, describe, expect, it, vi } from 'vitest'

import { ApiError, api } from '@/shared/api'
import type {
  BuildReport,
  DocumentEnvelope,
  DocumentSummary,
  ImageState,
  TarView,
  TemplateView,
} from '@/shared/api/contracts'

import { loadImageListInfo } from './image-list-info'

function summary(id: string, title: string): DocumentSummary {
  return {
    id,
    title,
    hash: `hash-${id}`,
    modifiedAt: '2026-12-16T10:00:00.000Z',
  }
}

function envelope(
  id: string,
  title: string,
  version: string,
  tools: unknown[],
  release: string | null = null,
): DocumentEnvelope {
  return {
    document: {
      schema: 1,
      title,
      version,
      agent: { kind: release === null ? 'shell' : 'opencode', release },
      tools,
      network: { groups: [], allow: [], deny: [], hostServices: [] },
      env: {},
      certificates: [],
      provider: null,
      server: { autostart: true, port: 4096 },
      instructions: null,
    },
    hash: `hash-${id}`,
    modifiedAt: '2026-12-16T10:00:00.000Z',
  }
}

function template(
  reference: string,
  images: string[],
  sandboxes: string[],
): TemplateView {
  const [repository, tag] = reference.split(':')
  return {
    reference,
    repository: repository ?? reference,
    tag: tag ?? '',
    digest: `sha256:${reference}`,
    size: 1024,
    flavor: null,
    createdAt: '2026-12-16T09:00:00.000Z',
    images,
    sandboxes,
  }
}

function tar(name: string, image: string | null): TarView {
  return {
    name,
    size: 2048,
    createdAt: '2026-12-16T09:30:00.000Z',
    sha256: 'a'.repeat(64),
    passport: null,
    template: null,
    image,
  }
}

function report(
  passed: number,
  failed: number,
  skipped: number,
  builtAt: string,
): BuildReport {
  return {
    image: 'dotnet10',
    version: '1.0.0',
    builtAt,
    operationId: 'op-build',
    durationSec: 6,
    kitTag: 'kit-demo',
    template: 'docker.io/library/dotnet10:1.0.0',
    checks: [],
    toolOverrides: {},
    templateSkipped: false,
    checkedAt: null,
    checkedBy: null,
    sourceInputs: null,
    passed,
    failed,
    skipped,
    sandbox: 'sbxstudio-build-dotnet10-000000',
  }
}

const NO_SBX = new ApiError(503, {
  code: 'system.no_sbx',
  params: {},
  technical: 'sbx client is unavailable',
  details: [],
  hints: [],
  output: '',
})

function imageState(id: string, built = true): ImageState {
  return {
    id,
    version: '1.0.0',
    built,
    outdated: false,
    changedInputs: [],
    lastBuiltAt: built ? '2026-12-16T08:15:00.000Z' : null,
    report: null,
    references: { profiles: [], sandboxes: [], tars: [], templates: [] },
  }
}

function mockBase(states?: ImageState[]) {
  vi.spyOn(api, 'listImages').mockResolvedValue([
    summary('dotnet10', '.NET 10'),
    summary('legacy', 'Старый'),
  ])
  vi.spyOn(api, 'readImage').mockImplementation(async (id) => {
    if (id === 'dotnet10') {
      return envelope(
        'dotnet10',
        '.NET 10 SDK',
        '1.0.0',
        [{ dotnet: {} }, 'python', 'node'],
        '2.5.1',
      )
    }
    return envelope('legacy', 'Старый образ', '0.9.9', ['python'])
  })
  vi.spyOn(api, 'listTemplates').mockResolvedValue([
    // Реестровый шаблон того же образа не должен побеждать собранный
    template('127.0.0.1:8083/dotnet10:1.0.0', ['dotnet10'], []),
    template(
      'docker.io/library/dotnet10:1.0.0',
      ['dotnet10'],
      ['dotnet10', 'sandbox-2'],
    ),
  ])
  vi.spyOn(api, 'listTars').mockResolvedValue([
    tar('dotnet10-1.0.0.tar', 'dotnet10'),
    tar('legacy-0.9.9.tar', null),
  ])
  vi.spyOn(api, 'listImageStates').mockResolvedValue(
    states ?? [imageState('dotnet10'), imageState('legacy')],
  )
  const reportSpy = vi
    .spyOn(api, 'imageReport')
    .mockImplementation(async (id) => {
      if (id === 'dotnet10') {
        return report(8, 1, 2, '2026-12-16T08:15:00.000Z')
      }
      return null
    })
  return reportSpy
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('loadImageListInfo (T-2.2.2)', () => {
  it('сопоставляет шаблон, тар, проверки и песочницы образам', async () => {
    mockBase()

    const rows = await loadImageListInfo()

    expect(rows).toHaveLength(2)
    const dotnet = rows.find((row) => row.id === 'dotnet10')
    expect(dotnet).toMatchObject({
      title: '.NET 10 SDK',
      version: '1.0.0',
      agent: 'opencode 2.5.1',
      tools: ['dotnet', 'python', 'node'],
      template: 'docker.io/library/dotnet10:1.0.0',
      templateKnown: true,
      tar: 'dotnet10-1.0.0.tar',
      tarKnown: true,
      checks: {
        passed: 8,
        failed: 1,
        skipped: 2,
        builtAt: '2026-12-16T08:15:00.000Z',
      },
      checksKnown: true,
      sandboxes: 2,
      sandboxesKnown: true,
    })

    const legacy = rows.find((row) => row.id === 'legacy')
    expect(legacy).toMatchObject({
      template: null,
      templateKnown: true,
      tar: null,
      tarKnown: true,
      checks: null,
      checksKnown: true,
      sandboxes: 0,
      sandboxesKnown: true,
    })
  })

  it('недоступный список шаблонов даёт «неизвестно», список не падает', async () => {
    mockBase()
    vi.spyOn(api, 'listTemplates').mockRejectedValue(NO_SBX)

    const rows = await loadImageListInfo()

    expect(rows).toHaveLength(2)
    for (const row of rows) {
      expect(row.template).toBeNull()
      expect(row.templateKnown).toBe(false)
      expect(row.sandboxes).toBe(0)
      expect(row.sandboxesKnown).toBe(false)
    }
    // Остальные источники всё равно прочитаны
    const dotnet = rows.find((row) => row.id === 'dotnet10')
    expect(dotnet?.tar).toBe('dotnet10-1.0.0.tar')
    expect(dotnet?.checks?.passed).toBe(8)
  })

  it('недоступный список таров даёт «неизвестно» только в колонке тара', async () => {
    mockBase()
    vi.spyOn(api, 'listTars').mockRejectedValue(new Error('no dist'))

    const rows = await loadImageListInfo()

    const dotnet = rows.find((row) => row.id === 'dotnet10')
    expect(dotnet?.tar).toBeNull()
    expect(dotnet?.tarKnown).toBe(false)
    expect(dotnet?.template).toBe('docker.io/library/dotnet10:1.0.0')
    expect(dotnet?.checksKnown).toBe(true)
  })

  it('404 отчёта — «не собирали», прочий сбой отчёта — «неизвестно»', async () => {
    mockBase()
    vi.spyOn(api, 'imageReport').mockImplementation(async (id) => {
      if (id === 'dotnet10') {
        throw new ApiError(404, {
          code: 'pipeline.report_not_found',
          params: {},
          technical: 'report not found',
          details: [],
          hints: [],
          output: '',
        })
      }
      throw new Error('report failed')
    })

    const rows = await loadImageListInfo()

    const dotnet = rows.find((row) => row.id === 'dotnet10')
    expect(dotnet?.checks).toBeNull()
    expect(dotnet?.checksKnown).toBe(true)
    const legacy = rows.find((row) => row.id === 'legacy')
    expect(legacy?.checks).toBeNull()
    expect(legacy?.checksKnown).toBe(false)
  })

  it('не запрашивает отчёт о сборке для несобранного образа', async () => {
    const reportSpy = mockBase([
      imageState('dotnet10'),
      imageState('legacy', false),
    ])

    const rows = await loadImageListInfo()

    const dotnet = rows.find((row) => row.id === 'dotnet10')
    expect(dotnet?.checks?.passed).toBe(8)
    const legacy = rows.find((row) => row.id === 'legacy')
    expect(legacy?.checks).toBeNull()
    expect(legacy?.checksKnown).toBe(true)
    expect(reportSpy).toHaveBeenCalledWith('dotnet10')
    expect(reportSpy).not.toHaveBeenCalledWith('legacy')
  })
})
