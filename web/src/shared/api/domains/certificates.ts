// Домен сертификатов (T-2.7.14/15/17): хранилище библиотеки — список, чтение,
// импорт, удаление; сертификаты песочницы — список, установка и удаление
// операциями `cert.install` и `cert.uninstall`. Один интерфейс — две
// реализации: HTTP поверх типизированного клиента ядра и режим-заглушка.

import type { Client } from 'openapi-fetch'

import { ApiError } from '../errors'
import type {
  CertificateDetail,
  CertificateImportRequest,
  CertificateView,
  ErrorBody,
  Operation,
  SandboxCertificates,
} from '../contracts'
import type { paths } from '../schema'

export type {
  CertInfo,
  CertificateDetail,
  CertificateImportRequest,
  CertificateUsage,
  CertificateView,
  SandboxCertificate,
  SandboxCertificateRequest,
  SandboxCertificates,
} from '../contracts'

/** Поверхность домена: её реализуют HTTP-клиент и режим-заглушка */
export interface CertificatesApi {
  /** Список сертификатов `certs/` текущей библиотеки */
  listCertificates(): Promise<CertificateView[]>
  /** Сертификат с содержимым PEM; неизвестный — 404 certificate.not_found */
  readCertificate(name: string): Promise<CertificateDetail>
  /** Импорт PEM, DER или base64-DER; файл сохраняется в каноническом PEM */
  importCertificate(name: string, content: string): Promise<CertificateDetail>
  /** Удалить сертификат; используется — 409 certificate.in_use */
  deleteCertificate(name: string): Promise<void>
  /** Сертификаты песочницы: добавленные образом и установленные вручную */
  sandboxCertificates(sandbox: string): Promise<SandboxCertificates>
  /** Установить сертификат библиотеки в работающую песочницу (`cert.install`) */
  installCertificate(sandbox: string, name: string): Promise<Operation>
  /** Удалить сертификат из песочницы (`cert.uninstall`) */
  uninstallCertificate(sandbox: string, name: string): Promise<Operation>
}

export interface CertificatesHttpDeps {
  client: Client<paths>
  unwrap: <T>(
    call: () => Promise<{
      data?: unknown
      error?: unknown
      response: Response
    }>,
  ) => Promise<T>
}

const REQUEST_INIT = { credentials: 'same-origin' } as const

/** HTTP-реализация домена поверх типизированного клиента ядра */
export function createHttpCertificatesApi({
  client,
  unwrap,
}: CertificatesHttpDeps): CertificatesApi {
  return {
    listCertificates() {
      return unwrap<CertificateView[]>(() =>
        client.GET('/api/v1/certificates', REQUEST_INIT),
      )
    },

    readCertificate(name) {
      return unwrap<CertificateDetail>(() =>
        client.GET('/api/v1/certificates/{name}', {
          ...REQUEST_INIT,
          params: { path: { name } },
        }),
      )
    },

    importCertificate(name, content) {
      const body: CertificateImportRequest = { name, content }
      return unwrap<CertificateDetail>(() =>
        client.POST('/api/v1/certificates', {
          ...REQUEST_INIT,
          body,
        }),
      )
    },

    async deleteCertificate(name) {
      await unwrap<null>(() =>
        client.DELETE('/api/v1/certificates/{name}', {
          ...REQUEST_INIT,
          params: { path: { name } },
        }),
      )
    },

    sandboxCertificates(sandbox) {
      return unwrap<SandboxCertificates>(() =>
        client.GET('/api/v1/sandboxes/{name}/certificates', {
          ...REQUEST_INIT,
          params: { path: { name: sandbox } },
        }),
      )
    },

    installCertificate(sandbox, name) {
      return unwrap<Operation>(() =>
        client.POST('/api/v1/sandboxes/{name}/certificates', {
          ...REQUEST_INIT,
          params: { path: { name: sandbox } },
          body: { name },
        }),
      )
    },

    uninstallCertificate(sandbox, name) {
      return unwrap<Operation>(() =>
        client.DELETE('/api/v1/sandboxes/{name}/certificates/{cert_name}', {
          ...REQUEST_INIT,
          params: { path: { name: sandbox, cert_name: name } },
        }),
      )
    },
  }
}

// ---------------------------------------------------------------------------
// Режим-заглушка (VITE_API_MODE=mock): демо-сертификат в памяти, изменения
// недоступны — как у остальных доменов в демо-режиме.
// ---------------------------------------------------------------------------

const MOCK_CERTIFICATE: CertificateView = {
  name: 'demo-ca',
  chain: [
    {
      subject: 'CN=sbx-studio Demo CA,O=sbx-studio Demo,OU=demo-only',
      issuer: 'CN=sbx-studio Demo CA,O=sbx-studio Demo,OU=demo-only',
      notBefore: '2026-12-15T02:56:54.000Z',
      notAfter: '2126-11-21T02:56:54.000Z',
      fingerprint:
        '1f2a9c0b7d4e5f60718293a4b5c6d7e8f90123456789abcdef0123456789abcd',
      kind: 'root',
      serial: '2b3b36fd1fcc0fa736b3ff7e944602ed',
      daysLeft: 36500,
      expiresSoon: false,
      expired: false,
    },
  ],
  firstNotBefore: '2026-12-15T02:56:54.000Z',
  lastNotAfter: '2126-11-21T02:56:54.000Z',
  daysLeft: 36500,
  expiresSoon: false,
  expired: false,
  usedBy: { images: ['demo-provider-cert'], providers: ['demo-cloud'] },
  problem: null,
}

function mockCertificateError(): ApiError {
  return new ApiError(409, {
    code: 'sbx.demo_no_record',
    params: {},
    technical: 'mock: changing certificates is unavailable in demo',
    details: [],
    hints: [],
    output: '',
  })
}

function mockNotFound(name: string): ApiError {
  const body: ErrorBody = {
    code: 'certificate.not_found',
    params: { value: name },
    technical: 'mock: certificate is not in the library',
    details: [],
    hints: [],
    output: '',
  }
  return new ApiError(404, body)
}

/** Домен сертификатов без ядра: демо-сертификат, изменения недоступны */
export function createMockCertificatesApi(): CertificatesApi {
  return {
    async listCertificates() {
      return [
        { ...MOCK_CERTIFICATE, chain: [...(MOCK_CERTIFICATE.chain ?? [])] },
      ]
    },

    async readCertificate(name) {
      if (name !== MOCK_CERTIFICATE.name) throw mockNotFound(name)
      return {
        ...MOCK_CERTIFICATE,
        chain: [...(MOCK_CERTIFICATE.chain ?? [])],
        pem: '-----BEGIN CERTIFICATE-----\nMOCK\n-----END CERTIFICATE-----\n',
      }
    },

    async importCertificate() {
      throw mockCertificateError()
    },

    async deleteCertificate() {
      throw mockCertificateError()
    },

    async sandboxCertificates() {
      return { builtin: [], manual: [], installedCount: 0 }
    },

    async installCertificate() {
      throw mockCertificateError()
    },

    async uninstallCertificate() {
      throw mockCertificateError()
    },
  }
}
