// Тесты логики ресурсов профиля (T-3.14.13): порядок значений по умолчанию,
// плейсхолдеры, предупреждение о нехватке ресурсов машины и неполные данные.

import { describe, expect, it } from 'vitest'

import type { SystemResources } from '@/shared/api/contracts'
import {
  halfMachineCpus,
  halfMachineMib,
  memoryInputValue,
  summarizeResources,
} from './resources'

const GIB = 1024 ** 3

const SYSTEM: SystemResources = {
  machine: { cpus: 8, memoryBytes: 16 * GIB },
  used: { cpus: 4, memoryBytes: 8 * GIB, sandboxes: 1 },
}

describe('resources-model', () => {
  it('половина машины sbx: CPU и память с минимумом sbx', () => {
    expect(halfMachineCpus({ cpus: 8 })).toBe(4)
    expect(halfMachineCpus({ cpus: 1 })).toBe(1)
    expect(halfMachineCpus({ cpus: 0 })).toBeNull()
    expect(halfMachineMib({ memoryBytes: 16 * GIB })).toBe(8192)
    expect(halfMachineMib({ memoryBytes: 512 * 1024 ** 2 })).toBeNull()
    expect(halfMachineMib({ memoryBytes: null })).toBeNull()
    expect(memoryInputValue(8192)).toBe('8g')
    expect(memoryInputValue(768)).toBe('768m')
  })

  it('цепочка по умолчанию: образ → компания → половина машины', () => {
    const fromImage = summarizeResources({
      cpus: '',
      memory: '',
      image: { cpus: 2, memory: '4g' },
      company: { cpus: 3, memory: '6g' },
      system: SYSTEM,
    })
    expect(fromImage.placeholderCpus).toBe(2)
    expect(fromImage.placeholderMemory).toBe('4g')

    const fromCompany = summarizeResources({
      cpus: '',
      memory: '',
      image: { cpus: null, memory: null },
      company: { cpus: 3, memory: '6g' },
      system: SYSTEM,
    })
    expect(fromCompany.placeholderCpus).toBe(3)
    expect(fromCompany.placeholderMemory).toBe('6g')

    const fromMachine = summarizeResources({
      cpus: '',
      memory: '',
      image: null,
      company: null,
      system: SYSTEM,
    })
    expect(fromMachine.placeholderCpus).toBe(4)
    expect(fromMachine.placeholderMemory).toBe('8g')

    const unknown = summarizeResources({
      cpus: '',
      memory: '',
      image: null,
      company: null,
      system: undefined,
    })
    expect(unknown.placeholderCpus).toBeNull()
    expect(unknown.placeholderMemory).toBeNull()
  })

  it('явные значения профиля перекрывают цепочку и не дают предупреждений в пределах машины', () => {
    const summary = summarizeResources({
      cpus: '2',
      memory: '4g',
      image: { cpus: 2, memory: '4g' },
      company: { cpus: 4, memory: '8g' },
      system: SYSTEM,
    })
    expect(summary.effectiveCpus).toBe(2)
    expect(summary.effectiveCpusSource).toBe('profile')
    expect(summary.effectiveMemoryMib).toBe(4096)
    expect(summary.warnings).toEqual([])
  })

  it('предупреждает о превышении машины и суммы с работающими песочницами', () => {
    const overCpus = summarizeResources({
      cpus: '10',
      memory: '',
      image: null,
      company: null,
      system: SYSTEM,
    })
    expect(overCpus.warnings).toEqual([
      { kind: 'cpusOverMachine', requested: 10, machine: 8 },
    ])

    const overMemory = summarizeResources({
      cpus: '',
      memory: '20g',
      image: null,
      company: null,
      system: SYSTEM,
    })
    expect(overMemory.warnings).toEqual([
      {
        kind: 'memoryOverMachine',
        requestedBytes: 20 * GIB,
        machineBytes: 16 * GIB,
      },
    ])

    const withUsed = summarizeResources({
      cpus: '6',
      memory: '4g',
      image: null,
      company: null,
      system: SYSTEM,
    })
    expect(withUsed.warnings).toEqual([
      {
        kind: 'cpusWithUsed',
        requested: 6,
        used: 4,
        total: 10,
        machine: 8,
      },
    ])

    const withUsedMemory = summarizeResources({
      cpus: '',
      memory: '12g',
      image: null,
      company: null,
      system: SYSTEM,
    })
    expect(withUsedMemory.warnings).toEqual([
      {
        kind: 'memoryWithUsed',
        requestedBytes: 12 * GIB,
        usedBytes: 8 * GIB,
        totalBytes: 20 * GIB,
        machineBytes: 16 * GIB,
      },
    ])
  })

  it('пустые поля предупреждают по фактическому значению цепочки', () => {
    const summary = summarizeResources({
      cpus: '',
      memory: '',
      image: { cpus: 6, memory: '8g' },
      company: null,
      system: SYSTEM,
    })
    expect(summary.warnings).toEqual([
      {
        kind: 'cpusWithUsed',
        requested: 6,
        used: 4,
        total: 10,
        machine: 8,
      },
    ])
  })

  it('used: null и memoryBytes: null — без падения и ложных предупреждений', () => {
    const noUsed = summarizeResources({
      cpus: '8',
      memory: '16g',
      image: null,
      company: null,
      system: { machine: { cpus: 8, memoryBytes: 16 * GIB }, used: null },
    })
    expect(noUsed.warnings).toEqual([])

    const noMemory = summarizeResources({
      cpus: '',
      memory: '',
      image: null,
      company: null,
      system: {
        machine: { cpus: 8, memoryBytes: null },
        used: { cpus: 4, memoryBytes: 8 * GIB, sandboxes: 1 },
      },
    })
    expect(noMemory.placeholderCpus).toBe(4)
    expect(noMemory.placeholderMemory).toBeNull()
    expect(noMemory.warnings).toEqual([])

    const overCpusOnly = summarizeResources({
      cpus: '9',
      memory: '',
      image: null,
      company: null,
      system: {
        machine: { cpus: 8, memoryBytes: null },
        used: null,
      },
    })
    expect(overCpusOnly.warnings).toEqual([
      { kind: 'cpusOverMachine', requested: 9, machine: 8 },
    ])
  })

  it('неверное значение поля не заменяется цепочкой для предупреждения', () => {
    const summary = summarizeResources({
      cpus: 'abc',
      memory: 'много',
      image: { cpus: 2, memory: '4g' },
      company: null,
      system: SYSTEM,
    })
    expect(summary.placeholderCpus).toBe(2)
    expect(summary.effectiveCpus).toBeNull()
    expect(summary.effectiveMemoryMib).toBeNull()
    expect(summary.warnings).toEqual([])
  })
})
