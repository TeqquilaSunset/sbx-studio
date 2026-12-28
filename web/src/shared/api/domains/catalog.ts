// Домен каталога агентов и инструментов движка (FR-IMG-04, 5.2.8).
// Каталог статичен: HTTP-реализация читает `GET /api/v1/catalog`, заглушка
// отдаёт небольшой статический снимок из `mock/catalog.ts`. Тексты записей
// выбираются по языку интерфейса: английские поля с запасом на русские.

import type { AgentEntry, Catalog, ToolEntry } from '../contracts'

type JsonObject = Record<string, unknown>

function isObject(value: unknown): value is JsonObject {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function englishText(
  english: string | null | undefined,
  fallback: string,
): string {
  return typeof english === 'string' && english.trim() !== ''
    ? english
    : fallback
}

/** Схема параметров на английском: titleEn/descriptionEn с запасом на русские */
function localizeSchemaValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(localizeSchemaValue)
  if (!isObject(value)) return value
  const result: JsonObject = {}
  for (const [key, item] of Object.entries(value)) {
    result[key] = localizeSchemaValue(item)
  }
  for (const field of ['title', 'description']) {
    const translated = value[`${field}En`]
    if (typeof translated === 'string' && translated.trim() !== '') {
      result[field] = translated
    }
  }
  return result
}

function localizeAgent(agent: AgentEntry): AgentEntry {
  return {
    ...agent,
    title: englishText(agent.titleEn, agent.title),
    summary: englishText(agent.summaryEn, agent.summary),
  }
}

function localizeTool(tool: ToolEntry): ToolEntry {
  return {
    ...tool,
    title: englishText(tool.titleEn, tool.title),
    summary: englishText(tool.summaryEn, tool.summary),
    paramsSchema: localizeSchemaValue(
      tool.paramsSchema,
    ) as ToolEntry['paramsSchema'],
  }
}

/**
 * Записи каталога на языке интерфейса: для `en` — английские тексты, при их
 * отсутствии — русские; каталог и схема параметров не меняются на месте.
 */
export function localizeCatalog(catalog: Catalog, language: string): Catalog {
  if (!language.toLowerCase().startsWith('en')) return catalog
  return {
    agents: catalog.agents.map(localizeAgent),
    tools: catalog.tools.map(localizeTool),
  }
}

/** Часть поверхности API: каталог агентов и инструментов */
export interface CatalogDomain {
  /** Каталог движка: агенты, инструменты, выпуски и схемы параметров */
  getCatalog(): Promise<Catalog>
}

/** Ответ вызова openapi-fetch до разбора конверта ошибки общим `unwrap` */
export interface CatalogCallResult {
  data?: unknown
  error?: unknown
  response: Response
}

/** HTTP-реализация домена: путь и разбор ошибки — через `unwrap` клиента */
export function createCatalogHttp(
  call: () => Promise<CatalogCallResult>,
  unwrap: <T>(call: () => Promise<CatalogCallResult>) => Promise<T>,
): CatalogDomain {
  return {
    getCatalog: () => unwrap<Catalog>(call),
  }
}

/** Режим-заглушка: отдаёт копию статического каталога */
export function createCatalogMock(catalog: Catalog): CatalogDomain {
  return {
    async getCatalog() {
      return structuredClone(catalog)
    },
  }
}
