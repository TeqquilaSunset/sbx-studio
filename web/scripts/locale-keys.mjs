// Сверка ключей словарей с использованием в интерфейсе: находит ключи без
// статического употребления с учётом шаблонных ключей и динамических
// префиксов, а также ключи, которые ядро отдаёт кодами и переводит
// динамически (messageText, issueText, hintText, diagnosticsText).
// Общий модуль для утилиты scripts/unused-locale-keys.mjs и теста
// src/locales/unused-keys.test.ts — логика сверки одна.

import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

export const PLURAL_SUFFIXES = ['_one', '_few', '_many', '_other']

const WEB_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const REPO_ROOT = path.resolve(WEB_DIR, '..')

/**
 * Динамические префиксы из вызовов t(…) с ключом-переменной и из шаблонов,
 * где начало ключа вычисляется в коде (непосредственно в литерале шаблона
 * его нет). Места вызова читаются вручную; у каждого — причина и файл.
 */
export const DYNAMIC_PREFIXES = [
  {
    ns: 'diagnostics',
    prefix: 'logLevel.level.',
    source:
      'features/diagnostics/log-level-section.tsx:35 — levelLabel получает t параметром и собирает t(`logLevel.level.${level}`)',
  },
  {
    ns: 'environment',
    prefix: 'variables.imageSection.source.',
    source:
      'features/environment/env-model.ts:178 — envSourceText собирает t(`variables.imageSection.source.${kindName}`)',
  },
  {
    ns: 'environment',
    prefix: 'variables.imageSection.column',
    source:
      'features/environment/EnvEntriesTable.tsx:91-93 — columns = `variables.imageSection` → t(`${columns}.columnName|Value|Source`)',
  },
  {
    ns: 'environment',
    prefix: 'variables.sandboxSection.column',
    source:
      'features/environment/EnvEntriesTable.tsx:91-93 — columns = `variables.sandboxSection` → t(`${columns}.columnName|Value|Source`)',
  },
  {
    ns: 'onboarding',
    prefix: 'install.os.',
    source:
      "features/onboarding/OnboardingSteps.tsx:131 — t('install.os.' + os)",
  },
  {
    ns: 'stores',
    prefix: 'kinds.fileType.',
    source:
      'features/stores/PublishToStoreDialog.tsx:55, StoreCatalogPage.tsx:117 — helper с t параметром собирает t(`kinds.fileType.${store.file.type}`)',
  },
  {
    ns: 'stores',
    prefix: 'kinds.',
    source:
      'features/stores/PublishToStoreDialog.tsx:58, StoreCatalogPage.tsx:120 — helper с t параметром собирает t(`kinds.${store.kind}`)',
  },
  {
    ns: 'settings',
    prefix: 'sbxSettings.card.',
    source:
      'features/sbx-settings/SbxSettingsSection.tsx:44,56 — cardTexts собирает titleKey по cardId и описание шаблоном',
  },
  {
    ns: 'settings',
    prefix: 'sbxSettings.descriptions.',
    source:
      'features/sbx-settings/setting-description.ts:11 — settingDescriptionKey собирает ключ из ключа настройки',
  },
  {
    ns: 'settings',
    prefix: 'sbxSettings.settingLabel.',
    source:
      'features/sbx-settings/setting-description.ts:32 — settingLabel собирает ключ подписи из ключа настройки',
  },
  {
    ns: 'settings',
    prefix: 'sbxSettings.source.',
    source:
      'features/sbx-settings/setting-view.ts:113 — sourceLabel собирает t(`sbxSettings.source.${source}`)',
  },
  {
    ns: 'settings',
    prefix: 'sbxSettings.registry.status.',
    source:
      'features/sbx-settings/RegistryPathCheck.tsx:38 — statusLabel собирает t(`sbxSettings.registry.status.${status}`)',
  },
  {
    ns: 'sandboxes',
    prefix: 'card.policyValues.',
    source:
      'features/sandboxes/SandboxStateTab.tsx:39 — formatRecordValue собирает t(`card.policyValues.${value}`)',
  },
  {
    ns: 'sandboxes',
    prefix: 'card.policyKeys.',
    source:
      'features/sandboxes/SandboxStateTab.tsx:63 — recordEntries собирает t(`card.policyKeys.${rawKey}`)',
  },
  {
    ns: 'operations',
    prefix: 'queueNames.',
    source:
      'features/shell/message-text.ts:56 — queueLabel собирает t(`queueNames.${name}`)',
  },
  {
    ns: 'common',
    prefix: 'store.credential_reason.',
    source:
      'features/network/issue-text.ts:66 — issueReasonText собирает ключ store.credential_reason.<reason>',
  },
  // Коды ядра, собираемые f-строками в ядре: daemon.py:390 f"daemon.{what}_failed"
  // при what = start/restart/stop (вызовы _command в daemon.py).
  {
    ns: 'common',
    prefix: 'daemon.',
    suffix: '_failed',
    source:
      'core/sbx_studio/diagnostics/daemon.py:390 — f"daemon.{what}_failed" (what = start/restart/stop)',
  },
]

/**
 * Явные исключения — ключи, которые не употребляются в коде экранов, но
 * оставлены осознанно (например, нужны только тесту перевода). Ключ —
 * `${пространство}:${базовый ключ}`.
 */
export const EXCEPTIONS = [
  {
    key: 'common:store.hint.storage_corrupt',
    reason:
      'тест store-storage-corrupt.test.ts проверяет подсказку; карточки ошибки ядро её пока не отдаёт',
  },
  {
    key: 'common:actions.open',
    reason:
      'на подпись опирается тест dialog.test.tsx; экраны используют onboarding.actions.open и доменные actions.*',
  },
  {
    key: 'ui:tabs.panelSettings',
    reason:
      'текст вкладки в shared/ui/operations.test.tsx; панель берёт подпись из своего содержимого',
  },
  {
    key: 'common:launch.hint.password_mismatch',
    reason:
      'код упомянут в журнале ядра (launch/operations.py:1095), но подсказкой в теле ошибки пока не отдаётся',
  },
]

function flattenObject(obj, prefix = '', out = new Map()) {
  for (const [key, value] of Object.entries(obj)) {
    const full = prefix === '' ? key : `${prefix}.${key}`
    if (typeof value === 'string') {
      out.set(full, value)
    } else if (value !== null && typeof value === 'object') {
      flattenObject(value, full, out)
    }
  }
  return out
}

/** Листья словаря: полный ключ с точками → текст (вложенность и плоские ключи) */
export function flattenDictionary(dictionary) {
  return flattenObject(dictionary)
}

export function baseKey(key) {
  for (const suffix of PLURAL_SUFFIXES) {
    if (key.endsWith(suffix)) return key.slice(0, -suffix.length)
  }
  return key
}

/** Все листья JSON-файла с фактическим путём ключей (для удаления) */
export function leafPaths(node, prefix = [], out = []) {
  for (const [key, value] of Object.entries(node)) {
    const next = [...prefix, key]
    if (typeof value === 'string') {
      out.push({ key: [...prefix, key].join('.'), path: next, value })
    } else if (value !== null && typeof value === 'object') {
      leafPaths(value, next, out)
    }
  }
  return out
}

function loadDictionaries(webDir, localesDir) {
  const namespaces = fs
    .readdirSync(path.join(localesDir, 'ru'))
    .filter((name) => name.endsWith('.json'))
    .map((name) => name.replace(/\.json$/, ''))
    .sort()
  const dictionary = new Map()
  const bases = new Map()
  const keyNamespaces = new Map()
  for (const ns of namespaces) {
    const leaves = flattenDictionary(
      JSON.parse(
        fs.readFileSync(path.join(localesDir, 'ru', `${ns}.json`), 'utf8'),
      ),
    )
    dictionary.set(ns, leaves)
    const baseSet = new Set()
    for (const key of leaves.keys()) {
      const base = baseKey(key)
      baseSet.add(base)
      const holders = keyNamespaces.get(base) ?? new Set()
      holders.add(ns)
      keyNamespaces.set(base, holders)
    }
    bases.set(ns, baseSet)
  }
  return {
    namespaces,
    dictionary,
    bases,
    keyNamespaces,
    webDir: webDir ?? WEB_DIR,
  }
}

function walkTsFiles(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      if (entry.name === 'locales') continue
      walkTsFiles(full, out)
    } else if (
      /\.(ts|tsx)$/.test(entry.name) &&
      !/\.(test|spec)\./.test(entry.name)
    ) {
      out.push(full)
    }
  }
  return out
}

/** Разбор Python-строк в исходниках ядра: точные значения и f-шаблоны */
function pythonStringLiterals(text) {
  const literals = []
  let index = 0
  while (index < text.length) {
    const ch = text[index]
    if (ch === '#') {
      while (index < text.length && text[index] !== '\n') index += 1
      continue
    }
    if (ch !== '"' && ch !== "'") {
      index += 1
      continue
    }
    // Префикс строки: f/r/b/u перед кавычкой
    let letters = ''
    let cursor = index - 1
    while (cursor >= 0 && /[A-Za-z]/.test(text[cursor])) {
      letters = text[cursor] + letters
      cursor -= 1
    }
    const isF = /^[fFrRbBuU]+$/.test(letters) && /f/i.test(letters)
    const triple = text.startsWith(ch.repeat(3), index)
    const quote = triple ? ch.repeat(3) : ch
    let content = ''
    let cursorIndex = index + quote.length
    let closed = false
    while (cursorIndex < text.length) {
      if (text.startsWith(quote, cursorIndex)) {
        closed = true
        cursorIndex += quote.length
        break
      }
      const c = text[cursorIndex]
      if (c === '\\' && cursorIndex + 1 < text.length) {
        content += c + text[cursorIndex + 1]
        cursorIndex += 2
        continue
      }
      content += c
      cursorIndex += 1
    }
    if (closed) {
      literals.push({ content, isF })
      index = cursorIndex
    } else {
      index += quote.length
    }
  }
  return literals
}

/** Коды и подсказки, которые ядро отдаёт интерфейсу и которые переводятся динамически */
function collectCoreCodes(coreDir, globalBases, markUsed) {
  const coreCodes = new Set()
  if (!fs.existsSync(coreDir)) return coreCodes
  const pythonFiles = []
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) walk(full)
      else if (entry.name.endsWith('.py')) pythonFiles.push(full)
    }
  }
  walk(coreDir)
  const exactCodes = new Set()
  const suffixTemplates = new Set()
  for (const file of pythonFiles) {
    const text = fs.readFileSync(file, 'utf8')
    for (const literal of pythonStringLiterals(text)) {
      if (literal.isF) {
        // f-шаблон вида f"{code}_unknown": один статический суффикс после
        // подстановки — применяем его к точным кодам ядра (ports.py:203).
        const placeholders = [...literal.content.matchAll(/\{[^{}]*\}/g)]
        if (placeholders.length === 1 && placeholders[0].index === 0) {
          const suffix = literal.content.slice(placeholders[0][0].length)
          if (suffix !== '' && !/[{}\s]/.test(suffix))
            suffixTemplates.add(suffix)
        }
        continue
      }
      if (!literal.content.includes('.')) continue
      const code = literal.content
      if (globalBases.has(baseKey(code))) {
        exactCodes.add(baseKey(code))
      }
    }
  }
  for (const code of exactCodes) coreCodes.add(code)
  for (const suffix of suffixTemplates) {
    for (const code of exactCodes) {
      const candidate = `${code}${suffix}`
      if (globalBases.has(candidate)) coreCodes.add(candidate)
    }
  }
  // Коды причин и действий справочника ошибок CLI: cli.<id>.cause/action
  const catalogPath = path.join(coreDir, 'sbx', 'error_catalog.py')
  if (fs.existsSync(catalogPath)) {
    const catalog = fs.readFileSync(catalogPath, 'utf8')
    for (const match of catalog.matchAll(/\bid="([a-z][a-z0-9_]*)"/g)) {
      const id = match[1]
      if (id === undefined) continue
      for (const suffix of ['cause', 'action']) {
        const code = `cli.${id}.${suffix}`
        if (globalBases.has(code)) coreCodes.add(code)
      }
    }
  }
  // Шаблоны внешних кодов операций: op.<тип> из реестра типов
  const registryPath = path.join(coreDir, 'ops', 'types.py')
  if (fs.existsSync(registryPath)) {
    const registry = fs.readFileSync(registryPath, 'utf8')
    for (const match of registry.matchAll(
      /\badd\(\s*"([a-z][a-z0-9_]*(?:\.[a-z0-9_]+)+)"/g,
    )) {
      const name = match[1]
      if (name === undefined) continue
      const code = `op.${name}`
      if (globalBases.has(code)) coreCodes.add(code)
    }
  }
  for (const code of coreCodes) markUsed(code)
  return coreCodes
}

/** Основная сверка: множество используемых ключей и кандидаты на удаление */
export function analyzeLocaleKeys(options = {}) {
  const webDir = options.webDir ?? WEB_DIR
  const localesDir = options.localesDir ?? path.join(webDir, 'src', 'locales')
  const sourcesDir = options.sourcesDir ?? path.join(webDir, 'src')
  const coreDir = options.coreDir ?? path.join(REPO_ROOT, 'core', 'sbx_studio')
  const requireFromWeb = createRequire(path.join(webDir, 'package.json'))
  const ts = options.typescript ?? requireFromWeb('typescript')

  const loaded = loadDictionaries(webDir, localesDir)
  const { namespaces, dictionary, bases, keyNamespaces } = loaded
  const namespaceSet = new Set(namespaces)
  const globalBases = new Set(keyNamespaces.keys())

  const used = new Map(namespaces.map((ns) => [ns, new Set()]))
  const fileDynamicPrefixes = []
  const unresolvedCalls = []
  const unresolvedTemplates = []
  const missingLiterals = []
  const genericLiteralHits = []

  function markUsed(key, preferredNs = null) {
    const base = baseKey(key)
    if (preferredNs !== null) {
      if (!namespaces.includes(preferredNs)) return false
      if (!bases.get(preferredNs).has(base)) return false
      used.get(preferredNs).add(base)
      return true
    }
    const holders = keyNamespaces.get(base)
    if (!holders) return false
    for (const ns of holders) used.get(ns).add(base)
    return true
  }

  function markInNamespaces(nsList, key) {
    const base = baseKey(key)
    for (const ns of nsList) {
      if (bases.get(ns)?.has(base)) {
        used.get(ns).add(base)
        return ns
      }
    }
    return null
  }

  function exists(ns, key) {
    return bases.get(ns)?.has(baseKey(key)) ?? false
  }

  function existsPrefix(ns, prefix) {
    const set = bases.get(ns)
    if (!set) return false
    for (const base of set) {
      if (base.startsWith(prefix)) return true
    }
    return false
  }

  class Scope {
    constructor(parent) {
      this.parent = parent
      this.tBindings = new Map()
      this.consts = new Map()
      this.values = new Map()
    }
    lookupT(name) {
      if (this.tBindings.has(name)) {
        return { found: true, nsList: this.tBindings.get(name) }
      }
      return this.parent
        ? this.parent.lookupT(name)
        : { found: false, nsList: null }
    }
    lookupConst(name) {
      if (this.consts.has(name)) return this.consts.get(name)
      return this.parent ? this.parent.lookupConst(name) : null
    }
    lookupValues(name) {
      if (this.values.has(name)) return this.values.get(name)
      return this.parent ? this.parent.lookupValues(name) : null
    }
  }

  function evalStrings(node, scope, sf, depth = 0) {
    if (!node || depth > 20) return null
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
      return [node.text]
    }
    if (ts.isParenthesizedExpression(node)) {
      return evalStrings(node.expression, scope, sf, depth + 1)
    }
    if (ts.isTemplateExpression(node)) {
      let result = node.head.text
      for (const span of node.templateSpans) {
        const values = evalStrings(span.expression, scope, sf, depth + 1)
        if (!values || values.length !== 1) return null
        result += values[0] + span.literal.text
      }
      return [result]
    }
    if (ts.isIdentifier(node)) {
      const values = scope.lookupValues(node.text)
      if (values) return values
      const initializer = scope.lookupConst(node.text)
      if (initializer) return evalStrings(initializer, scope, sf, depth + 1)
      return null
    }
    if (
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind === ts.SyntaxKind.PlusToken
    ) {
      const left = evalStrings(node.left, scope, sf, depth + 1)
      const right = evalStrings(node.right, scope, sf, depth + 1)
      if (!left || !right) return null
      const out = []
      for (const a of left) for (const b of right) out.push(a + b)
      return out
    }
    if (ts.isConditionalExpression(node)) {
      const whenTrue = evalStrings(node.whenTrue, scope, sf, depth + 1)
      const whenFalse = evalStrings(node.whenFalse, scope, sf, depth + 1)
      if (whenTrue || whenFalse) {
        return [...(whenTrue ?? []), ...(whenFalse ?? [])]
      }
    }
    return null
  }

  function evalStringArray(node, scope, sf) {
    if (!node) return null
    if (ts.isArrayLiteralExpression(node)) {
      const out = []
      for (const element of node.elements) {
        if (ts.isSpreadElement(element)) {
          const values = evalStrings(element.expression, scope, sf)
          if (!values) return null
          out.push(...values)
        } else {
          const values = evalStrings(element, scope, sf)
          if (!values || values.length !== 1) return null
          out.push(values[0])
        }
      }
      return out
    }
    const values = evalStrings(node, scope, sf)
    if (values) return values
    return null
  }

  function getProperty(objectLiteral, name) {
    for (const prop of objectLiteral.properties) {
      if (
        !ts.isPropertyAssignment(prop) &&
        !ts.isShorthandPropertyAssignment(prop)
      ) {
        continue
      }
      const propName = ts.isIdentifier(prop.name)
        ? prop.name.text
        : ts.isStringLiteral(prop.name)
          ? prop.name.text
          : null
      if (propName === name) return prop
    }
    return null
  }

  function optionsNamespace(arg, scope, sf) {
    if (!arg || !ts.isObjectLiteralExpression(arg)) {
      return { present: false, values: null }
    }
    const prop = getProperty(arg, 'ns')
    if (!prop) return { present: false, values: null }
    if (ts.isShorthandPropertyAssignment(prop)) {
      const values = scope.lookupValues(prop.name.text)
      return { present: true, values: values ?? null }
    }
    if (ts.isPropertyAssignment(prop)) {
      return {
        present: true,
        values: evalStringArray(prop.initializer, scope, sf),
      }
    }
    return { present: true, values: null }
  }

  function lineOf(sf, pos) {
    return sf.getLineAndCharacterOfPosition(pos).line + 1
  }
  function snippet(sf, node) {
    return node.getText(sf).replace(/\s+/g, ' ').slice(0, 140)
  }

  const skippedKeyNodes = new WeakSet()

  function processCall(call, sf, scope) {
    const callee = call.expression
    let isTranslation = false
    let receiver = null
    if (ts.isIdentifier(callee) && callee.text === 't') {
      isTranslation = true
      receiver = 't'
    } else if (ts.isPropertyAccessExpression(callee)) {
      const object = callee.expression
      const name = callee.name.text
      if (
        (name === 't' || name === 'exists') &&
        ts.isIdentifier(object) &&
        ['i18n', 'i18next', 'i18nInstance'].includes(object.text)
      ) {
        isTranslation = true
        receiver = object.text
      }
    }
    if (!isTranslation) return false

    const keyArg = call.arguments[0]
    if (!keyArg) return true
    const { present: nsPresent, values: explicitNs } = optionsNamespace(
      call.arguments[1],
      scope,
      sf,
    )

    if (
      ts.isStringLiteral(keyArg) ||
      ts.isNoSubstitutionTemplateLiteral(keyArg)
    ) {
      skippedKeyNodes.add(keyArg)
    }

    const binding = receiver === 't' ? scope.lookupT('t') : null
    const contextNs =
      binding === null ? ['common'] : binding.found ? binding.nsList : null

    const resolveTargets = (keyPart) => {
      let nsTargets
      const colon = /^([a-z][a-z0-9-]*):(.+)$/.exec(keyPart)
      if (colon && namespaceSet.has(colon[1])) {
        nsTargets = [colon[1]]
        keyPart = colon[2]
      } else if (explicitNs) {
        nsTargets = explicitNs
      } else if (nsPresent) {
        nsTargets = null
      } else if (receiver === 't') {
        const binding = scope.lookupT('t')
        nsTargets = binding.found ? binding.nsList : null
      } else {
        nsTargets = ['common']
      }
      return { nsTargets, keyPart }
    }

    const loc = `${path.relative(webDir, sf.fileName)}:${lineOf(sf, call.getStart(sf))}`

    if (ts.isTemplateExpression(keyArg)) {
      const { nsTargets, keyPart } = resolveTargets('')
      const prefix = keyPart === '' ? keyArg.head.text : keyPart
      if (prefix === '') {
        unresolvedTemplates.push({
          loc,
          text: snippet(sf, call),
          nsList: nsTargets,
        })
        return true
      }
      let effectivePrefix = prefix
      let effectiveNs = nsTargets
      const colon = /^([a-z][a-z0-9-]*):(.+)$/.exec(prefix)
      if (colon && namespaceSet.has(colon[1])) {
        effectiveNs = [colon[1]]
        effectivePrefix = colon[2]
      }
      if (effectiveNs === null) {
        for (const ns of namespaces) {
          if (existsPrefix(ns, effectivePrefix)) {
            fileDynamicPrefixes.push({
              ns,
              prefix: effectivePrefix,
              loc,
            })
          }
        }
      } else {
        for (const ns of effectiveNs) {
          if (!namespaceSet.has(ns)) continue
          if (existsPrefix(ns, effectivePrefix)) {
            fileDynamicPrefixes.push({ ns, prefix: effectivePrefix, loc })
          }
        }
      }
      return true
    }

    const values = evalStrings(keyArg, scope, sf)
    if (!values) {
      unresolvedCalls.push({
        loc,
        text: snippet(sf, call),
        nsList: contextNs,
        explicitNs: explicitNs,
      })
      return true
    }
    for (const rawKey of values) {
      const { nsTargets, keyPart } = resolveTargets(rawKey)
      const base = baseKey(keyPart)
      if (nsTargets === null) {
        const holders = keyNamespaces.get(base)
        if (!holders) {
          missingLiterals.push({ loc, key: keyPart, nsList: null })
          continue
        }
        for (const ns of holders) used.get(ns).add(base)
      } else {
        const found = nsTargets.some((ns) => exists(ns, keyPart))
        if (!found) {
          missingLiterals.push({
            loc,
            key: keyPart,
            nsList: nsTargets,
          })
        } else {
          markInNamespaces(nsTargets, keyPart)
        }
      }
    }
    return true
  }

  const files = walkTsFiles(sourcesDir)
  for (const file of files) {
    const rel = path.relative(webDir, file)
    const text = fs.readFileSync(file, 'utf8')
    const kind = file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS
    const sf = ts.createSourceFile(
      file,
      text,
      ts.ScriptTarget.Latest,
      true,
      kind,
    )
    const fileNs = new Set()

    function handleGenericLiteral(value, node) {
      let rest = value
      let explicitNamespace = null
      const colon = /^([a-z][a-z0-9-]*):(.+)$/.exec(value)
      if (colon && namespaceSet.has(colon[1])) {
        explicitNamespace = colon[1]
        rest = colon[2]
      }
      const base = baseKey(rest)
      const targets = keyNamespaces.get(base)
      if (!targets) return
      let chosen
      if (explicitNamespace !== null) {
        if (!targets.has(explicitNamespace)) return
        chosen = [explicitNamespace]
      } else if (fileNs.size > 0) {
        const within = [...targets].filter((ns) => fileNs.has(ns))
        chosen = within.length > 0 ? within : [...targets]
      } else {
        chosen = [...targets]
      }
      for (const ns of chosen) used.get(ns).add(base)
      genericLiteralHits.push({
        value: rest,
        ns: chosen,
        loc: `${rel}:${lineOf(sf, node.getStart(sf))}`,
      })
    }

    function visit(node, scope) {
      let current = scope
      if (
        ts.isFunctionDeclaration(node) ||
        ts.isFunctionExpression(node) ||
        ts.isArrowFunction(node) ||
        ts.isMethodDeclaration(node)
      ) {
        current = new Scope(scope)
        const parameters = node.parameters ?? []
        for (const parameter of parameters) {
          if (ts.isIdentifier(parameter.name) && parameter.name.text === 't') {
            current.tBindings.set('t', null)
          }
        }
      } else if (ts.isBlock(node) || ts.isSourceFile(node)) {
        current = ts.isSourceFile(node) ? scope : new Scope(scope)
      } else if (ts.isForOfStatement(node) || ts.isForStatement(node)) {
        current = new Scope(scope)
      }

      if (ts.isVariableDeclarationList(node)) {
        for (const decl of node.declarations) {
          const initializer = decl.initializer
          if (initializer && ts.isCallExpression(initializer)) {
            const callee = initializer.expression
            if (ts.isIdentifier(callee) && callee.text === 'useTranslation') {
              let nsList = ['common']
              const arg0 = initializer.arguments[0]
              if (arg0) {
                const values = evalStringArray(arg0, current, sf)
                nsList = values && values.length > 0 ? values : null
              }
              if (ts.isObjectBindingPattern(decl.name)) {
                for (const element of decl.name.elements) {
                  const local = ts.isIdentifier(element.name)
                    ? element.name.text
                    : null
                  if (!local) continue
                  const propName = element.propertyName
                    ? ts.isIdentifier(element.propertyName)
                      ? element.propertyName.text
                      : ts.isStringLiteral(element.propertyName)
                        ? element.propertyName.text
                        : null
                    : local
                  if (propName === 't') current.tBindings.set(local, nsList)
                  if (nsList) for (const ns of nsList) fileNs.add(ns)
                }
              }
            }
          }
          if (ts.isIdentifier(decl.name) && initializer) {
            current.consts.set(decl.name.text, initializer)
            const values = ts.isArrayLiteralExpression(initializer)
              ? evalStringArray(initializer, current, sf)
              : evalStrings(initializer, current, sf)
            if (values) current.values.set(decl.name.text, values)
          }
        }
      }

      if (ts.isForOfStatement(node)) {
        if (
          ts.isVariableDeclarationList(node.initializer) &&
          node.initializer.declarations.length === 1 &&
          ts.isIdentifier(node.initializer.declarations[0].name)
        ) {
          const values = evalStringArray(node.expression, current, sf)
          if (values) {
            current.values.set(
              node.initializer.declarations[0].name.text,
              values,
            )
          }
        }
      }

      if (ts.isCallExpression(node)) {
        processCall(node, sf, current)
      }

      if (
        ts.isStringLiteral(node) ||
        ts.isNoSubstitutionTemplateLiteral(node)
      ) {
        if (!skippedKeyNodes.has(node)) {
          handleGenericLiteral(node.text, node)
        }
      }

      ts.forEachChild(node, (child) => visit(child, current))
    }

    visit(sf, new Scope(null))
  }

  // Автоматические префиксы из шаблонных литералов
  const dynamicPrefixes = [...fileDynamicPrefixes]
  for (const entry of dynamicPrefixes) {
    if (!namespaceSet.has(entry.ns)) continue
    for (const base of bases.get(entry.ns)) {
      if (base.startsWith(entry.prefix)) used.get(entry.ns).add(base)
    }
  }
  // Ручные динамические префиксы
  for (const entry of DYNAMIC_PREFIXES) {
    if (!namespaceSet.has(entry.ns)) continue
    for (const base of bases.get(entry.ns)) {
      const prefixMatch = base.startsWith(entry.prefix)
      if (!prefixMatch) continue
      if (entry.suffix !== undefined && !base.endsWith(entry.suffix)) continue
      used.get(entry.ns).add(base)
    }
  }

  // Коды ядра (переводятся динамически через messageText/issueText/...)
  const coreCodes = collectCoreCodes(coreDir, globalBases, (key) => {
    markUsed(key)
  })

  // Кандидаты: базовые ключи без использования; формы числа собраны вместе
  const candidates = new Map()
  for (const ns of namespaces) {
    const list = []
    for (const base of bases.get(ns)) {
      if (used.get(ns).has(base)) continue
      const forms = [...dictionary.get(ns).keys()].filter(
        (key) => baseKey(key) === base,
      )
      list.push({ key: base, forms: forms.sort() })
    }
    list.sort((a, b) => a.key.localeCompare(b.key))
    candidates.set(ns, list)
  }

  const exceptionSet = new Set(EXCEPTIONS.map((item) => item.key))
  const remaining = new Map()
  for (const ns of namespaces) {
    remaining.set(
      ns,
      candidates
        .get(ns)
        .filter((item) => !exceptionSet.has(`${ns}:${item.key}`)),
    )
  }

  return {
    namespaces,
    dictionary,
    used,
    candidates,
    remaining,
    exceptions: EXCEPTIONS,
    dynamicPrefixes,
    unresolvedCalls,
    unresolvedTemplates,
    missingLiterals,
    genericLiteralHits,
    coreCodes,
    files,
  }
}
