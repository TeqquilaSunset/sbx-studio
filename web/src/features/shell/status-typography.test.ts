// Проверка вёрстки статусов и ошибок (NFR-A11Y-04, T-3.13.116):
// содержательные статусы и сообщения об ошибках набраны не мельче 12 px
// (text-sm); 11 px (text-xs) остаётся только техническим меткам — кодам,
// путям и дайджестам.

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const STATUS_FILES = [
  'src/features/operations/OperationListItem.tsx',
  'src/features/certificates/TlsCheckPanel.tsx',
  'src/features/runs/LaunchPanel.tsx',
]

function lineOf(source: string, index: number): number {
  return source.slice(0, index).split('\n').length
}

describe('кегль статусов и ошибок (T-3.13.116)', () => {
  it('содержательные статусы и ошибки не используют text-xs (11 px)', () => {
    for (const file of STATUS_FILES) {
      const source = readFileSync(resolve(process.cwd(), file), 'utf8')
      for (const match of source.matchAll(/text-xs/g)) {
        const index = match.index
        const where = `${file}:${lineOf(source, index)}`
        const tag = source.slice(
          source.lastIndexOf('<', index),
          source.indexOf('>', index) + 1,
        )
        // Ошибка на экране (role="alert") — не 11 px
        expect(tag, where).not.toMatch(/role="alert"/)
        // Статус операции или шага — не 11 px
        expect(source.slice(index, index + 120), where).not.toMatch(
          /operations:(?:status|stepStatus)/,
        )
      }
    }
  })
})
