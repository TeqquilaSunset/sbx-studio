// Сокращённый вид digest для таблиц и списков: полное значение остаётся в
// тултипе и копируется через CopyableRow.

export function shortDigest(value: string): string {
  return value.length > 14 ? `${value.slice(0, 11)}…` : value
}
