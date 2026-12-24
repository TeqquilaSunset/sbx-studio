// Тесты состояния строки списка образов (T-3.12.21): порядок правил —
// состояние неизвестно, не собран, изменён, ошибка smoke и готов.

import { describe, expect, it } from 'vitest'

import type { ImageState } from '@/shared/api/contracts'

import type { ImageListInfo } from './image-list-info'
import { imageListState } from './image-list-state'

function info(patch: Partial<ImageListInfo> = {}): ImageListInfo {
  return {
    id: 'dotnet10',
    title: '.NET 10',
    version: '1.0.0',
    agent: 'shell',
    tools: [],
    modifiedAt: '2026-12-16T10:00:00.000Z',
    publication: null,
    template: null,
    templateKnown: true,
    tar: null,
    tarKnown: true,
    checks: {
      passed: 9,
      failed: 0,
      skipped: 0,
      builtAt: '2026-12-16T08:15:00.000Z',
    },
    checksKnown: true,
    sandboxes: 0,
    sandboxesKnown: true,
    ...patch,
  }
}

function state(patch: Partial<ImageState> = {}): ImageState {
  return {
    id: 'dotnet10',
    version: '1.0.0',
    built: true,
    outdated: false,
    changedInputs: [],
    lastBuiltAt: '2026-12-16T08:15:00.000Z',
    report: null,
    references: { profiles: [], sandboxes: [], tars: [], templates: [] },
    ...patch,
  }
}

describe('imageListState (T-3.12.21)', () => {
  it('без состояния образа — «неизвестно»', () => {
    expect(imageListState(info(), null)).toBe('unknown')
    expect(imageListState(info(), undefined)).toBe('unknown')
  })

  it('несобранный образ — «не собран», даже если у него есть отчёт проверок', () => {
    expect(imageListState(info(), state({ built: false }))).toBe('notBuilt')
    expect(
      imageListState(
        info({
          checks: {
            passed: 1,
            failed: 2,
            skipped: 0,
            builtAt: '2026-12-16T08:15:00.000Z',
          },
        }),
        state({ built: false }),
      ),
    ).toBe('notBuilt')
  })

  it('состав изменён после сборки — «изменён», даже при проваленных проверках', () => {
    expect(imageListState(info(), state({ outdated: true }))).toBe('outdated')
    expect(
      imageListState(
        info({
          checks: {
            passed: 1,
            failed: 2,
            skipped: 0,
            builtAt: '2026-12-16T08:15:00.000Z',
          },
        }),
        state({ outdated: true }),
      ),
    ).toBe('outdated')
  })

  it('провалены проверки smoke — «ошибка smoke»', () => {
    expect(
      imageListState(
        info({
          checks: {
            passed: 1,
            failed: 2,
            skipped: 0,
            builtAt: '2026-12-16T08:15:00.000Z',
          },
        }),
        state(),
      ),
    ).toBe('smokeFailed')
  })

  it('собран без проваленных проверок — «готов»', () => {
    expect(imageListState(info(), state())).toBe('ready')
    expect(imageListState(info({ checks: null }), state())).toBe('ready')
  })
})
