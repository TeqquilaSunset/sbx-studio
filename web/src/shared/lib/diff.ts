// Простой построчный diff (LCS) без зависимостей: различия исходника для
// диалога «Файл изменён вне приложения» (FR-LIB-06). Файлы библиотеки
// невелики, квадратичная таблица LCS для них достаточна.

export interface DiffRow {
  kind: 'same' | 'added' | 'removed'
  text: string
  /** Номер строки в старом тексте: для same и removed */
  oldNumber: number | null
  /** Номер строки в новом тексте: для same и added */
  newNumber: number | null
}

/** Разбивает текст на строки; завершающий перевод строки строки не создаёт */
function splitLines(text: string): string[] {
  if (text === '') return []
  const lines = text.split('\n')
  if (lines.at(-1) === '') {
    lines.pop()
  }
  return lines
}

/** Построчное сравнение: общие строки, удалённые (красным), добавленные (зелёным) */
export function diffLines(oldText: string, newText: string): DiffRow[] {
  const a = splitLines(oldText)
  const b = splitLines(newText)
  // Таблица LCS: lcs[i][j] — длина наибольшей общей подпоследовательности
  // a[i:] и b[j:]; заполняется снизу вверх, последняя строка — нули
  const lcs: number[][] = Array.from({ length: a.length + 1 }, () =>
    new Array<number>(b.length + 1).fill(0),
  )
  for (let i = a.length - 1; i >= 0; i -= 1) {
    const row = lcs[i] ?? []
    const rowBelow = lcs[i + 1] ?? []
    const lineA = a[i] ?? ''
    for (let j = b.length - 1; j >= 0; j -= 1) {
      const lineB = b[j] ?? ''
      row[j] =
        lineA === lineB
          ? (rowBelow[j + 1] ?? 0) + 1
          : Math.max(rowBelow[j] ?? 0, row[j + 1] ?? 0)
    }
  }

  const rows: DiffRow[] = []
  let i = 0
  let j = 0
  while (i < a.length && j < b.length) {
    const lineA = a[i] ?? ''
    const lineB = b[j] ?? ''
    const rowBelow = lcs[i + 1] ?? []
    const rowHere = lcs[i] ?? []
    if (lineA === lineB) {
      rows.push({
        kind: 'same',
        text: lineA,
        oldNumber: i + 1,
        newNumber: j + 1,
      })
      i += 1
      j += 1
    } else if ((rowBelow[j] ?? 0) >= (rowHere[j + 1] ?? 0)) {
      rows.push({
        kind: 'removed',
        text: lineA,
        oldNumber: i + 1,
        newNumber: null,
      })
      i += 1
    } else {
      rows.push({
        kind: 'added',
        text: lineB,
        oldNumber: null,
        newNumber: j + 1,
      })
      j += 1
    }
  }
  while (i < a.length) {
    rows.push({
      kind: 'removed',
      text: a[i] ?? '',
      oldNumber: i + 1,
      newNumber: null,
    })
    i += 1
  }
  while (j < b.length) {
    rows.push({
      kind: 'added',
      text: b[j] ?? '',
      oldNumber: null,
      newNumber: j + 1,
    })
    j += 1
  }
  return rows
}
