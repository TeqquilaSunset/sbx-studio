// Домен сертификатов (T-2.7.14/15/17): хранилище библиотеки — список, чтение,
// импорт, удаление; сертификаты песочницы — список, установка и удаление
// операциями `cert.install` и `cert.uninstall`. Один интерфейс — две
// реализации: HTTP поверх типизированного клиента ядра и режим-заглушка.

import type { Client } from 'openapi-fetch'

import { ApiError } from '../errors'
import type {
  CertInfo,
  CertificateDetail,
  CertificateImportRequest,
  CertificateView,
  ErrorBody,
  Operation,
  SandboxCertificates,
  TlsCheckRequest,
} from '../contracts'
import type { paths } from '../schema'
import {
  immediateMockOperation,
  type MockOperationRunner,
  type MockOperationStepSpec,
} from '../mock/mock-operation'

export type {
  CertInfo,
  CertificateDetail,
  CertificateImportRequest,
  CertificateUsage,
  CertificateView,
  SandboxCertificate,
  SandboxCertificateRequest,
  SandboxCertificates,
  TlsCheckRequest,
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
  /** Проверить TLS провайдера по шагам (`cert.tls_check`) */
  tlsCheck(sandbox: string, provider: string): Promise<Operation>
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

    tlsCheck(sandbox, provider) {
      const body: TlsCheckRequest = { provider }
      return unwrap<Operation>(() =>
        client.POST('/api/v1/sandboxes/{name}/tls-check', {
          ...REQUEST_INIT,
          params: { path: { name: sandbox } },
          body,
        }),
      )
    },
  }
}

// ---------------------------------------------------------------------------
// Режим-заглушка (VITE_API_MODE=mock): демо-сертификат в памяти; в демо
// изменения недоступны, в редактируемом режиме e2e — сертификаты и операции
// в памяти.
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

const MOCK_CERTIFICATE_PEM =
  '-----BEGIN CERTIFICATE-----\nMOCK\n-----END CERTIFICATE-----\n'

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

function certificateError(
  status: number,
  code: string,
  params: Record<string, string>,
  technical: string,
): ApiError {
  return new ApiError(status, {
    code,
    params,
    technical,
    details: [],
    hints: [],
    output: '',
  })
}

function mockNotFound(name: string): ApiError {
  return certificateError(
    404,
    'certificate.not_found',
    { value: name },
    'mock: certificate is not in the library',
  )
}

const cloneCertInfo = (info: CertInfo): CertInfo => ({ ...info })

function cloneCertificateView(view: CertificateView): CertificateView {
  return {
    ...view,
    chain: (view.chain ?? []).map(cloneCertInfo),
    usedBy: {
      images: [...(view.usedBy?.images ?? [])],
      providers: [...(view.usedBy?.providers ?? [])],
    },
  }
}

function cloneCertificateDetail(detail: CertificateDetail): CertificateDetail {
  return { ...cloneCertificateView(detail), pem: detail.pem }
}

const CERT_NAME_RE = /^[a-zA-Z0-9-]{2,41}$/
const PRIVATE_KEY_RE =
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----|-----BEGIN PKCS12-----/
const PEM_CERT_RE =
  /-----BEGIN CERTIFICATE-----[\s\S]*?-----END CERTIFICATE-----/g

function mockFingerprint(text: string): string {
  let hash = 5381
  for (let i = 0; i < text.length; i += 1) {
    hash = (hash * 33) ^ text.charCodeAt(i)
  }
  const part = (hash >>> 0).toString(16).padStart(8, '0')
  return part.repeat(8).slice(0, 64)
}

function certificateFromContent(
  name: string,
  content: string,
): { view: CertificateView; pem: string } {
  const now = new Date()
  const notBefore = now.toISOString()
  const notAfter = new Date(
    now.getTime() + 365 * 24 * 60 * 60 * 1000,
  ).toISOString()
  const blocks = content.match(PEM_CERT_RE) ?? []
  const count = Math.max(blocks.length, 1)
  const chain: CertInfo[] = Array.from({ length: count }, (_, index) => ({
    subject: `CN=${name}`,
    issuer: `CN=${name}`,
    notBefore,
    notAfter,
    fingerprint: mockFingerprint(`${name}:${index}:${content}`),
    kind: count === 1 ? 'root' : index === 0 ? 'root' : 'intermediate',
    serial: String(index + 1).padStart(2, '0'),
    daysLeft: 365,
    expiresSoon: false,
    expired: false,
  }))
  return {
    view: {
      name,
      chain,
      firstNotBefore: notBefore,
      lastNotAfter: notAfter,
      daysLeft: 365,
      expiresSoon: false,
      expired: false,
      usedBy: { images: [], providers: [] },
      problem: null,
    },
    pem: blocks.length > 0 ? blocks.join('\n') + '\n' : content,
  }
}

export interface MockCertificatesOptions {
  /** Редактируемая заглушка e2e: сертификаты и операции меняют состояние в памяти */
  interactive?: boolean
  /** Движок операций заглушки: шаги с задержкой и запись в хранилище */
  runOperation?: MockOperationRunner
}

/** Домен сертификатов без ядра: демо-сертификат, изменения недоступны */
export function createMockCertificatesApi(
  options: MockCertificatesOptions = {},
): CertificatesApi {
  const interactive = options.interactive === true
  const runOperation = options.runOperation ?? immediateMockOperation

  if (!interactive) {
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
          pem: MOCK_CERTIFICATE_PEM,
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

      async tlsCheck(sandbox, provider) {
        return mockTlsCheck(sandbox, provider, () => false, runOperation)
      },
    }
  }

  // Редактируемая заглушка: хранилище и установленные в песочницы в памяти
  const store = new Map<
    string,
    { view: CertificateView; pem: string; usedByText: string }
  >()
  store.set('demo-ca', {
    view: cloneCertificateView(MOCK_CERTIFICATE),
    pem: MOCK_CERTIFICATE_PEM,
    usedByText: 'image:demo-provider-cert, provider:demo-cloud',
  })
  const installed = new Map<string, Set<string>>()

  const requireCertificate = (name: string) => {
    const item = store.get(name)
    if (!item) throw mockNotFound(name)
    return item
  }

  return {
    async listCertificates() {
      return [...store.values()].map((item) => cloneCertificateView(item.view))
    },

    async readCertificate(name) {
      const item = requireCertificate(name)
      return cloneCertificateDetail({ ...item.view, pem: item.pem })
    },

    async importCertificate(name, content) {
      if (certNameInvalid(name)) {
        throw certificateError(
          400,
          'certificate.id_invalid',
          { name },
          'mock: certificate id invalid',
        )
      }
      if (store.has(name)) {
        throw certificateError(
          409,
          'certificate.already_exists',
          { name },
          `mock: certificate ${name} already exists`,
        )
      }
      if (PRIVATE_KEY_RE.test(content)) {
        throw certificateError(
          400,
          'certificate.private_key',
          { name },
          'mock: content contains private key material',
        )
      }
      if (
        !content.includes('-----BEGIN CERTIFICATE-----') &&
        !/^[A-Za-z0-9+/=\s]+$/.test(content.trim())
      ) {
        throw certificateError(
          400,
          'certificate.unreadable',
          { name },
          'mock: content is not a certificate',
        )
      }
      const created = certificateFromContent(name, content)
      store.set(name, { ...created, usedByText: '' })
      return cloneCertificateDetail({ ...created.view, pem: created.pem })
    },

    async deleteCertificate(name) {
      const item = requireCertificate(name)
      if (item.usedByText !== '') {
        throw certificateError(
          409,
          'certificate.in_use',
          { name, usedBy: item.usedByText },
          `mock: certificate ${name} is in use`,
        )
      }
      store.delete(name)
    },

    async sandboxCertificates(sandbox) {
      const names = [...(installed.get(sandbox) ?? new Set<string>())].sort()
      const manual = names.map((name) => ({
        name,
        temporary: true,
        inImage: false,
        certificate: store.has(name)
          ? cloneCertificateView(
              (store.get(name) as { view: CertificateView }).view,
            )
          : null,
      }))
      return { builtin: [], manual, installedCount: manual.length }
    },

    async installCertificate(sandbox, name) {
      const exists = store.has(name)
      const failure = exists
        ? undefined
        : {
            stepId: 'check',
            error: {
              code: 'certificate.not_found',
              params: { value: name },
              technical: `mock: certificate ${name} not found`,
              details: [],
              hints: [],
              output: '',
            } satisfies ErrorBody,
          }
      if (exists) {
        const set = installed.get(sandbox) ?? new Set<string>()
        set.add(name)
        installed.set(sandbox, set)
      }
      const steps = [
        {
          id: 'check',
          title: 'step.cert.check',
          detail: { found: exists },
        },
        { id: 'install', title: 'step.cert.install' },
        {
          id: 'verify',
          title: 'step.cert.verify',
          detail: { inStore: true, issuerTrusted: true },
        },
        {
          id: 'restart',
          title: 'step.cert.restart',
          status: 'skipped' as const,
          detail: { reason: 'agent_restart_unverified' },
        },
      ]
      return runOperation({
        type: 'cert.install',
        title: {
          code: 'op.cert.install',
          params: { name, sandbox },
        },
        object: sandbox,
        queueClass: `sandbox:${sandbox}`,
        steps,
        ...(failure === undefined ? {} : { failure }),
      })
    },

    async uninstallCertificate(sandbox, name) {
      const set = installed.get(sandbox)
      const present = set?.has(name) === true
      if (present) set.delete(name)
      const failure = present
        ? undefined
        : {
            stepId: 'check',
            error: {
              code: 'certificate.not_installed',
              params: { name, sandbox },
              technical: `mock: certificate ${name} is not installed in ${sandbox}`,
              details: [],
              hints: [],
              output: '',
            } satisfies ErrorBody,
          }
      return runOperation({
        type: 'cert.uninstall',
        title: {
          code: 'op.cert.uninstall',
          params: { name, sandbox },
        },
        object: sandbox,
        queueClass: `sandbox:${sandbox}`,
        steps: [
          { id: 'check', title: 'step.cert.check' },
          { id: 'remove', title: 'step.cert.remove' },
          { id: 'verify', title: 'step.cert.verify' },
        ],
        ...(failure === undefined ? {} : { failure }),
      })
    },

    async tlsCheck(sandbox, provider) {
      return mockTlsCheck(
        sandbox,
        provider,
        (name) => installed.get(sandbox)?.has(name) === true,
        runOperation,
      )
    },
  }
}

interface MockTlsProvider {
  endpoint: string
  host: string
  port: number
  scheme: string
  certificate: string | null
}

const MOCK_TLS_PROVIDERS: Record<string, MockTlsProvider> = {
  'demo-cloud': {
    endpoint: 'https://api.demo-cloud.test/v1',
    host: 'api.demo-cloud.test',
    port: 443,
    scheme: 'https',
    certificate: 'demo-ca',
  },
  'demo-local': {
    endpoint: 'http://localhost:11434/v1',
    host: 'localhost',
    port: 11434,
    scheme: 'http',
    certificate: null,
  },
}

function mockTlsCheck(
  sandbox: string,
  provider: string,
  installed: (name: string) => boolean,
  runOperation: MockOperationRunner,
): Operation {
  const known = MOCK_TLS_PROVIDERS[provider]
  const endpoint = known?.endpoint ?? `https://${provider}.test/v1`
  const host = known?.host ?? `${provider}.test`
  const scheme = known?.scheme ?? 'https'
  const port = known?.port ?? (scheme === 'https' ? 443 : 80)
  const certificate = known?.certificate ?? null
  const base = {
    type: 'cert.tls_check',
    title: {
      code: 'op.cert.tls_check',
      params: { provider, sandbox } as Record<string, string>,
    },
    object: sandbox,
    queueClass: null,
  }
  if (scheme !== 'https') {
    return runOperation({
      ...base,
      steps: [
        {
          id: 'check',
          title: 'step.tls.check',
          detail: { provider, endpoint, host, port, scheme },
        },
        ...['resolve', 'host', 'rule', 'sandbox', 'chain', 'agent'].map(
          (id): MockOperationStepSpec => ({
            id,
            title: `step.tls.${id}`,
            status: 'skipped',
            detail: { reason: 'not_https' },
          }),
        ),
        {
          id: 'verdict',
          title: 'step.tls.verdict',
          status: 'failed',
          detail: {
            verdict: 'not_https',
            chainVerifiedAt: null,
            hostTrusted: null,
            sandboxOk: null,
            ruleGranted: null,
            certificate: null,
          },
        },
      ],
    })
  }
  const fixSandbox = certificate !== null && !installed(certificate)
  const steps: MockOperationStepSpec[] = [
    {
      id: 'check',
      title: 'step.tls.check',
      detail: { provider, endpoint, host, port, scheme },
    },
    {
      id: 'resolve',
      title: 'step.tls.resolve',
      detail: { resolved: true, addresses: ['192.0.2.10'] },
    },
    {
      id: 'host',
      title: 'step.tls.host',
      detail: {
        ok: true,
        trusted: true,
        subject: `CN=${host}`,
        issuer: 'CN=sbx-studio Demo CA',
        notAfter: '2126-11-21T02:56:54.000Z',
        fingerprint: MOCK_CERTIFICATE.chain?.[0]?.fingerprint ?? '',
        daysLeft: 36500,
      },
    },
    {
      id: 'rule',
      title: 'step.tls.rule',
      detail: {
        granted: true,
        resource: `${host}:${port}`,
        source: 'rule',
      },
    },
    fixSandbox
      ? {
          id: 'sandbox',
          title: 'step.tls.sandbox',
          status: 'failed',
          detail: {
            ok: false,
            reason: 'issuer_untrusted',
            verifyCode: 20,
            message: 'unable to get local issuer certificate (20)',
          },
        }
      : {
          id: 'sandbox',
          title: 'step.tls.sandbox',
          detail: { ok: true, httpCode: 200 },
        },
    {
      id: 'chain',
      title: 'step.tls.chain',
      detail: {
        proxy: 'gateway.docker.internal:3128',
        directIssuer: `CN=${host}`,
        proxyIssuer: `CN=${host}`,
        same: true,
      },
    },
    fixSandbox
      ? {
          id: 'agent',
          title: 'step.tls.agent',
          status: 'failed',
          detail: {
            ok: false,
            reason: 'issuer_untrusted',
            code: 'UNABLE_TO_GET_ISSUER_CERT_LOCALLY',
            message: 'unable to get local issuer certificate',
          },
        }
      : {
          id: 'agent',
          title: 'step.tls.agent',
          detail: { ok: true, httpCode: 200 },
        },
    {
      id: 'verdict',
      title: 'step.tls.verdict',
      status: fixSandbox ? 'failed' : 'succeeded',
      detail: {
        verdict: fixSandbox ? 'fix_sandbox' : 'ok',
        chainVerifiedAt: 'sandbox',
        hostTrusted: true,
        sandboxOk: !fixSandbox,
        ruleGranted: true,
        certificate: fixSandbox ? certificate : null,
      },
    },
  ]
  return runOperation({ ...base, steps })
}

function certNameInvalid(name: string): boolean {
  return !CERT_NAME_RE.test(name)
}
