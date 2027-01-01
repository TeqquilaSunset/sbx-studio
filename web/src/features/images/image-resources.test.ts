// Тесты рекомендации ресурсов образа (T-3.14.13): чтение и запись
// `resources` не теряют блок при сохранении документа из редактора.

import { describe, expect, it } from 'vitest'

import {
  emptyImageDocument,
  normalizeImageDocument,
  normalizeImageDocumentForSave,
} from './model'

const RAW = {
  schema: 1,
  title: 'Образ',
  version: '1.0.0',
  agent: { kind: 'opencode' },
  resources: { cpus: 2, memory: '4g' },
}

describe('ресурсы образа в модели документа', () => {
  it('читает и сохраняет рекомендацию автора', () => {
    const document = normalizeImageDocument(RAW)
    expect(document.resources).toEqual({ cpus: 2, memory: '4g' })
    expect(normalizeImageDocumentForSave(document).resources).toEqual({
      cpus: 2,
      memory: '4g',
    })
  })

  it('отсутствующий и пустой блок — null, при записи пустой блок не пишется', () => {
    expect(
      normalizeImageDocument({ ...RAW, resources: undefined }).resources,
    ).toBeNull()
    expect(
      normalizeImageDocument({
        ...RAW,
        resources: { cpus: null, memory: null },
      }).resources,
    ).toBeNull()
    const empty = normalizeImageDocumentForSave(emptyImageDocument('Пусто'))
    expect(empty.resources).toBeUndefined()
  })

  it('нечисловой CPU отбрасывается, память сохраняется', () => {
    const document = normalizeImageDocument({
      ...RAW,
      resources: { cpus: 'два', memory: ' 2g ' },
    })
    expect(document.resources).toEqual({ cpus: null, memory: '2g' })
  })
})
