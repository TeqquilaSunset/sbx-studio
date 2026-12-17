// Разбор подробностей проверки томов образа (details сохранения):
// ключи volumes[N].<поле> или volumes.N.<поле> → ошибка строки и поля.

import type { ErrorDetail } from '@/shared/api/contracts'

const VOLUME_ISSUE_KEY =
  /^volumes\.?(?:\[(\d+)\]|(\d+))(?:\.(path|size|mode|tmpfs))?$/

/** Ключ подробности относится к томам образа (volumes, volumes[0].path…) */
export function isVolumeIssueKey(key: string): boolean {
  return /^volumes(?:\.|\[|$)/.test(key)
}

/** Ключ подробности привязан к строке тома (volumes[0].path, volumes.0.size) */
export function isVolumeRowIssueKey(key: string): boolean {
  return VOLUME_ISSUE_KEY.test(key)
}

/** Подробности проверки по строкам томов: номер строки → поле → ошибка */
export function volumeIssuesByRow(
  details: readonly ErrorDetail[] | undefined,
): Map<number, Map<string, ErrorDetail>> {
  const rows = new Map<number, Map<string, ErrorDetail>>()
  for (const detail of details ?? []) {
    const match = VOLUME_ISSUE_KEY.exec(detail.key ?? '')
    if (!match) continue
    const index = Number(match[1] ?? match[2] ?? '')
    if (!Number.isInteger(index)) continue
    const field = match[3] ?? ''
    const row = rows.get(index) ?? new Map<string, ErrorDetail>()
    row.set(field, detail)
    rows.set(index, row)
  }
  return rows
}
