// Тесты построчного diff (FR-LIB-06): общие строки, удалённые и добавленные
// с номерами строк обеих версий.

import { describe, expect, it } from 'vitest'

import { diffLines } from './diff'

describe('diffLines', () => {
  it('одинаковые тексты — только общие строки', () => {
    const rows = diffLines('a\nb\nc', 'a\nb\nc')
    expect(rows.map((row) => row.kind)).toEqual(['same', 'same', 'same'])
    expect(rows[0]).toEqual({
      kind: 'same',
      text: 'a',
      oldNumber: 1,
      newNumber: 1,
    })
    expect(rows[2]).toEqual({
      kind: 'same',
      text: 'c',
      oldNumber: 3,
      newNumber: 3,
    })
  })

  it('завершающий перевод строки не считается изменением', () => {
    expect(diffLines('a\nb\n', 'a\nb')).toHaveLength(2)
    expect(diffLines('a\nb', 'a\nb\n')).toHaveLength(2)
  })

  it('добавленные строки в конце', () => {
    const rows = diffLines('a', 'a\nb\nc')
    expect(rows).toEqual([
      { kind: 'same', text: 'a', oldNumber: 1, newNumber: 1 },
      { kind: 'added', text: 'b', oldNumber: null, newNumber: 2 },
      { kind: 'added', text: 'c', oldNumber: null, newNumber: 3 },
    ])
  })

  it('удалённые строки в начале', () => {
    const rows = diffLines('x\ny\na', 'a')
    expect(rows).toEqual([
      { kind: 'removed', text: 'x', oldNumber: 1, newNumber: null },
      { kind: 'removed', text: 'y', oldNumber: 2, newNumber: null },
      { kind: 'same', text: 'a', oldNumber: 3, newNumber: 1 },
    ])
  })

  it('замена в середине: удалённая и добавленная с номерами своих версий', () => {
    const rows = diffLines('a\nold\nb', 'a\nnew\nb')
    expect(rows).toEqual([
      { kind: 'same', text: 'a', oldNumber: 1, newNumber: 1 },
      { kind: 'removed', text: 'old', oldNumber: 2, newNumber: null },
      { kind: 'added', text: 'new', oldNumber: null, newNumber: 2 },
      { kind: 'same', text: 'b', oldNumber: 3, newNumber: 3 },
    ])
  })

  it('пустой старый текст — все строки добавлены', () => {
    const rows = diffLines('', 'a\nb')
    expect(rows.map((row) => row.kind)).toEqual(['added', 'added'])
    expect(rows[1]?.newNumber).toBe(2)
  })

  it('пустой новый текст — все строки удалены', () => {
    const rows = diffLines('a\nb', '')
    expect(rows.map((row) => row.kind)).toEqual(['removed', 'removed'])
    expect(rows[0]?.oldNumber).toBe(1)
  })

  it('смешанное изменение: общий хвост остаётся общим', () => {
    const rows = diffLines(
      'title: A\nhosts: [x]\nprobe: p',
      'title: B\nhosts: [x]\nprobe: p',
    )
    expect(rows.map((row) => row.kind)).toEqual([
      'removed',
      'added',
      'same',
      'same',
    ])
    expect(rows[2]).toEqual({
      kind: 'same',
      text: 'hosts: [x]',
      oldNumber: 2,
      newNumber: 2,
    })
  })
})
