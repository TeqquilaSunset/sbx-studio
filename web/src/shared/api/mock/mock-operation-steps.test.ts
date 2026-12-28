// Заголовки шагов операций режима-заглушки: коды есть в словаре, а не
// «Сообщение ядра: step.render.check» (T-3.13.106).

import { describe, expect, it } from 'vitest'

import ruOperations from '@/locales/ru/operations.json'

import { createMockApi } from './mock-api'

describe('mock-api: заголовки шагов операций', () => {
  it('шаги проверки библиотеки и рендера используют существующие коды словаря', async () => {
    const api = createMockApi()
    const operations = await api.listOperations(50)
    const codes = operations.flatMap((operation) =>
      (operation.steps ?? []).map((step) => step.title.code),
    )

    expect(codes).toContain('step.check')
    expect(codes).toContain('step.report')
    expect(codes).not.toContain('step.render.check')
    expect(codes).not.toContain('step.render.report')
    for (const code of codes) {
      expect(code in ruOperations, code).toBe(true)
    }
  })
})
