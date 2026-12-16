// Тесты редактируемого режима заглушки для ключей и сертификатов:
// сертификаты и ключи меняются в памяти, операции возвращают шаги,
// значение ключа никуда не сохраняется, ошибки соответствуют кодам ядра.

import { describe, expect, it } from 'vitest'

import { ApiError } from '../errors'
import { createMockCertificatesApi } from './certificates'
import { createMockSecretsApi } from './secrets'

const KEY_MARKER = 'sk-interactive-MARKER-0123456789'
const PEM = `-----BEGIN CERTIFICATE-----
MIIBdemoCertificateBody
-----END CERTIFICATE-----
`

describe('createMockCertificatesApi — редактируемый режим', () => {
  it('импортирует, показывает и удаляет сертификат; хранит установленные в песочнице', async () => {
    const api = createMockCertificatesApi({ interactive: true })

    const before = await api.listCertificates()
    expect(before.map((item) => item.name)).toEqual(['demo-ca'])
    const imported = await api.importCertificate('e2e-ca', PEM)
    expect(imported.name).toBe('e2e-ca')
    expect(imported.pem).toContain('BEGIN CERTIFICATE')
    expect((await api.listCertificates()).map((item) => item.name)).toEqual([
      'demo-ca',
      'e2e-ca',
    ])

    const install = await api.installCertificate('dotnet10', 'e2e-ca')
    expect(install.status).toBe('succeeded')
    expect(install.type).toBe('cert.install')
    expect(install.steps?.map((step) => step.id)).toEqual([
      'check',
      'install',
      'verify',
      'restart',
    ])
    const restart = install.steps?.find((step) => step.id === 'restart')
    expect(restart?.status).toBe('skipped')
    expect(restart?.detail?.reason).toBe('agent_restart_unverified')

    const listed = await api.sandboxCertificates('dotnet10')
    expect((listed.manual ?? []).map((item) => item.name)).toEqual(['e2e-ca'])
    expect(listed.manual?.[0]?.temporary).toBe(true)
    expect(listed.installedCount).toBe(1)

    const uninstall = await api.uninstallCertificate('dotnet10', 'e2e-ca')
    expect(uninstall.status).toBe('succeeded')
    expect(uninstall.type).toBe('cert.uninstall')
    expect((await api.sandboxCertificates('dotnet10')).manual).toEqual([])

    const missing = await api.uninstallCertificate('dotnet10', 'e2e-ca')
    expect(missing.status).toBe('failed')
    expect(missing.error?.code).toBe('certificate.not_installed')

    await api.deleteCertificate('e2e-ca')
    expect((await api.listCertificates()).map((item) => item.name)).toEqual([
      'demo-ca',
    ])
  })

  it('блокирует закрытый ключ, неверное имя, дубликат и использование', async () => {
    const api = createMockCertificatesApi({ interactive: true })

    await expect(
      api.importCertificate(
        'secret-key',
        '-----BEGIN PRIVATE KEY-----\nSECRET-BODY\n-----END PRIVATE KEY-----',
      ),
    ).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof ApiError &&
        error.status === 400 &&
        error.body.code === 'certificate.private_key' &&
        !JSON.stringify(error.body).includes('SECRET-BODY'),
    )
    await expect(api.importCertificate('X', PEM)).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof ApiError &&
        error.body.code === 'certificate.id_invalid',
    )
    await expect(api.importCertificate('demo-ca', PEM)).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof ApiError &&
        error.body.code === 'certificate.already_exists',
    )
    await expect(api.deleteCertificate('demo-ca')).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof ApiError &&
        error.status === 409 &&
        error.body.code === 'certificate.in_use' &&
        String(error.body.params?.usedBy).includes('demo-provider-cert'),
    )
    await expect(
      api.importCertificate('garbage', 'not-a-certificate !!!'),
    ).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof ApiError &&
        error.body.code === 'certificate.unreadable',
    )
  })
})

describe('createMockSecretsApi — редактируемый режим', () => {
  it('записывает ключ с маской, не хранит значение, удаляет и возвращает шаги', async () => {
    const api = createMockSecretsApi({ interactive: true })

    const set = await api.setSecret(
      {
        hosts: ['api.example.com', '*.example.org'],
        env: 'NEW_KEY',
        headers: ['X-Api-Key'],
        placeholder: '{rand}',
      },
      KEY_MARKER,
    )
    expect(set.status).toBe('succeeded')
    expect(set.type).toBe('secret.set')
    expect(set.steps?.map((step) => step.id)).toEqual([
      'check',
      'set',
      'verify',
    ])

    const view = await api.listSecrets()
    const entry = view.custom.find((item) => item.env === 'NEW_KEY')
    expect(entry).toMatchObject({
      scope: 'global',
      targets: ['api.example.com', '*.example.org'],
      placeholder: '{rand}',
      headerBinding: 'X-Api-Key',
    })
    expect(entry?.maskedValue).not.toBe(KEY_MARKER)
    expect(JSON.stringify(view)).not.toContain(KEY_MARKER)
    expect(JSON.stringify(set)).not.toContain(KEY_MARKER)

    const remove = await api.removeSecret({ env: 'NEW_KEY' })
    expect(remove.status).toBe('succeeded')
    expect(remove.steps?.map((step) => step.id)).toEqual([
      'check',
      'remove',
      'verify',
    ])
    expect((await api.listSecrets()).custom).toEqual([])

    const missing = await api.removeSecret({ env: 'NEW_KEY' })
    expect(missing.status).toBe('failed')
    expect(missing.error?.code).toBe('secret.not_found')
  })

  it('невалидные параметры дают операцию с ошибкой secret.invalid_spec', async () => {
    const api = createMockSecretsApi({ interactive: true })
    const invalidHosts = await api.setSecret(
      { hosts: [], env: 'API_KEY' },
      KEY_MARKER,
    )
    expect(invalidHosts.status).toBe('failed')
    expect(invalidHosts.error?.code).toBe('secret.invalid_spec')
    expect(invalidHosts.error?.params?.field).toBe('hosts')

    const invalidEnv = await api.setSecret(
      { hosts: ['api.example.com'], env: '2BAD' },
      KEY_MARKER,
    )
    expect(invalidEnv.status).toBe('failed')
    expect(invalidEnv.error?.code).toBe('secret.invalid_spec')
    expect(invalidEnv.error?.params?.field).toBe('env')
  })
})
