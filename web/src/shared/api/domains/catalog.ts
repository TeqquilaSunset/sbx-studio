// Домен каталога агентов и инструментов движка (FR-IMG-04, 5.2.8).
// Каталог статичен: HTTP-реализация читает `GET /api/v1/catalog`, заглушка
// отдаёт небольшой статический снимок из `mock/catalog.ts`.

import type { Catalog } from '../contracts'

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
