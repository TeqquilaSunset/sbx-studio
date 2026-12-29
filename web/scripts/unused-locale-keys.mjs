// Утилита сверки неиспользуемых ключей словарей интерфейса (T-3.13.117):
// обходит web/src, учитывает литеральные ключи t(), шаблонные префиксы,
// ns в опциях и useTranslation, строковые совпадения с полными ключами и
// коды, которые ядро отдаёт динамически, затем пишет отчёт о кандидатах
// в tmp/unused-keys.md рабочего дерева (каталог не в репозитории).
//
// Запуск из web/: node scripts/unused-locale-keys.mjs

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { analyzeLocaleKeys, DYNAMIC_PREFIXES } from './locale-keys.mjs'

const WEB_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const WORKTREE_ROOT = path.resolve(WEB_DIR, '..')
const REPORT_PATH = path.join(WORKTREE_ROOT, 'tmp', 'unused-keys.md')

const result = analyzeLocaleKeys({
  webDir: WEB_DIR,
  localesDir: path.join(WEB_DIR, 'src', 'locales'),
  sourcesDir: path.join(WEB_DIR, 'src'),
  coreDir: path.join(WORKTREE_ROOT, 'core', 'sbx_studio'),
})

const namespaceTotals = result.namespaces.map((ns) => ({
  ns,
  keys: result.dictionary.get(ns).size,
  candidates: result.candidates.get(ns).length,
  remaining: result.remaining.get(ns).length,
}))
const totalKeys = namespaceTotals.reduce((sum, item) => sum + item.keys, 0)
const totalCandidates = namespaceTotals.reduce(
  (sum, item) => sum + item.candidates,
  0,
)
const totalRemaining = namespaceTotals.reduce(
  (sum, item) => sum + item.remaining,
  0,
)

const lines = []
lines.push('# Кандидаты на удаление ключей словарей')
lines.push('')
lines.push(
  `Всего листьев в ru: ${totalKeys}. Кандидатов (без статического использования и без динамического префикса): ${totalCandidates}. Из них оставлено явными исключениями: ${result.exceptions.length}. Неиспользуемых без исключений: ${totalRemaining}.`,
)
lines.push('')
lines.push('| Пространство | Ключей | Кандидатов | После исключений |')
lines.push('|---|---:|---:|---:|')
for (const item of namespaceTotals) {
  lines.push(
    `| ${item.ns} | ${item.keys} | ${item.candidates} | ${item.remaining} |`,
  )
}
lines.push('')
lines.push('## Неиспользуемые ключи по пространствам имён')
let hasRemaining = false
for (const ns of result.namespaces) {
  const items = result.remaining.get(ns)
  if (items.length === 0) continue
  hasRemaining = true
  lines.push('')
  lines.push(`### ${ns} (${items.length})`)
  lines.push('')
  for (const item of items) {
    const forms = item.forms.length > 1 ? ` (${item.forms.join(', ')})` : ''
    lines.push(`- \`${item.key}\`${forms}`)
  }
}
if (!hasRemaining) {
  lines.push('')
  lines.push(
    'Нет: все ключи словарей употребляются или перечислены в исключениях.',
  )
}
lines.push('')
lines.push('## Явные исключения (оставлены осознанно)')
for (const item of result.exceptions) {
  lines.push(`- \`${item.key}\` — ${item.reason}`)
}
lines.push('')
lines.push('## Ручные динамические префиксы (вызовы t(variable))')
for (const item of DYNAMIC_PREFIXES) {
  const suffix = item.suffix === undefined ? '' : ` (суффикс ${item.suffix})`
  lines.push(`- ${item.ns}: \`${item.prefix}\`${suffix} — ${item.source}`)
}
lines.push('')
lines.push('## Динамические префиксы из шаблонных литералов')
for (const item of result.dynamicPrefixes.filter((entry) => entry.loc)) {
  lines.push(`- ${item.ns}: \`${item.prefix}\` — ${item.loc}`)
}
lines.push('')
lines.push('## Места t(variable) без литерала')
for (const item of result.unresolvedCalls) {
  lines.push(
    `- ${item.loc}: ${item.text} (ns=${JSON.stringify(item.nsList)}, explicitNs=${JSON.stringify(item.explicitNs)})`,
  )
}
lines.push('')
lines.push('## Шаблоны без статического начала ключа')
for (const item of result.unresolvedTemplates) {
  lines.push(`- ${item.loc}: ${item.text} (ns=${JSON.stringify(item.nsList)})`)
}
lines.push('')

fs.mkdirSync(path.dirname(REPORT_PATH), { recursive: true })
fs.writeFileSync(REPORT_PATH, lines.join('\n'), 'utf8')

console.log(
  `Кандидатов: ${totalCandidates}, из них исключений: ${result.exceptions.length}, неиспользуемых без исключений: ${totalRemaining}; отчёт: ${path.relative(WORKTREE_ROOT, REPORT_PATH)}`,
)
for (const item of namespaceTotals) {
  if (item.remaining > 0) {
    console.log(`  ${item.ns}: ${item.remaining} (всего ${item.candidates})`)
  }
}
console.log(
  `t(variable): ${result.unresolvedCalls.length}, шаблонов без начала: ${result.unresolvedTemplates.length}, шаблонных префиксов: ${result.dynamicPrefixes.length}`,
)
