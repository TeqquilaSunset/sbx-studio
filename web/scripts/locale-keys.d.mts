export interface DictionaryCandidate {
  key: string
  forms: string[]
}

export interface DynamicPrefixRecord {
  ns: string
  prefix: string
  loc: string
}

export interface UnresolvedCallRecord {
  loc: string
  text: string
  nsList: string[] | null
  explicitNs: string[] | null
}

export interface UnresolvedTemplateRecord {
  loc: string
  text: string
  nsList: string[] | null
}

export interface LocaleKeysResult {
  namespaces: string[]
  dictionary: Map<string, Map<string, string>>
  used: Map<string, Set<string>>
  candidates: Map<string, DictionaryCandidate[]>
  remaining: Map<string, DictionaryCandidate[]>
  exceptions: Array<{ key: string; reason: string }>
  dynamicPrefixes: DynamicPrefixRecord[]
  unresolvedCalls: UnresolvedCallRecord[]
  unresolvedTemplates: UnresolvedTemplateRecord[]
  missingLiterals: Array<{
    loc: string
    key: string
    nsList: string[] | null
  }>
  genericLiteralHits: Array<{ value: string; ns: string[]; loc: string }>
  coreCodes: Set<string>
  files: string[]
}

export interface AnalyzeOptions {
  webDir?: string
  localesDir?: string
  sourcesDir?: string
  coreDir?: string
  typescript?: unknown
}

export const PLURAL_SUFFIXES: string[]
export const DYNAMIC_PREFIXES: Array<{
  ns: string
  prefix: string
  suffix?: string
  source: string
}>
export const EXCEPTIONS: Array<{ key: string; reason: string }>

export function flattenDictionary(
  dictionary: Record<string, unknown>,
): Map<string, string>
export function baseKey(key: string): string
export function leafPaths(
  node: Record<string, unknown>,
  prefix?: string[],
): Array<{ key: string; path: string[]; value: string }>
export function analyzeLocaleKeys(options?: AnalyzeOptions): LocaleKeysResult
