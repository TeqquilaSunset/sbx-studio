// Библиотека режима-заглушки: сетевые группы, образы и исходники в памяти
// (VITE_API_MODE=mock). Мир один на приложение — образы ссылаются на группы,
// удаление используемой группы даёт 409, как в ядре (FR-LIB-03).
// Файл общий для features/network и features/images: мир библиотеки цельный.

import { ApiError } from '@/shared/api'
import type { ErrorBody } from '@/shared/api/contracts'
import type { Operation } from '@/shared/api/contracts'
import type {
  DocumentEnvelope,
  DocumentSummary,
  RenderResult,
  SourceFile,
  ValidateResult,
} from '@/features/images/api-types'

import { collectHostIssues, checkHostService } from './host-entry'
import type { NetworkGroupDocument } from './model'
import { normalizeGroupDocument } from './model'
import { documentToYaml, lineOfKey, lineOfValue } from './mock-yaml'
import {
  isValidEnvName,
  isValidImageId,
  isValidImageVersion,
  normalizeImageDocumentForSave,
  toolEntryName,
  type ImageDocument,
} from '@/features/images/model'

interface MockDoc {
  document: NetworkGroupDocument | ImageDocument
  hash: string
  modifiedAt: string
}

const groups = new Map<string, MockDoc>()
const images = new Map<string, MockDoc>()

const nowIso = () => new Date().toISOString()

/** Стабильный хеш-вид содержимого (демо-режим; ядро считает свой) */
function hashOf(value: unknown): string {
  const text = JSON.stringify(value)
  let hash = 5381
  for (let i = 0; i < text.length; i += 1) {
    hash = (hash * 33) ^ text.charCodeAt(i)
  }
  return `mock-${(hash >>> 0).toString(16).padStart(8, '0')}`
}

function seed(): void {
  groups.clear()
  images.clear()
  const at = (minutes: number) =>
    new Date(Date.now() - minutes * 60_000).toISOString()

  groups.set('opencode', {
    document: {
      schema: 1,
      title: 'OpenCode',
      comment: 'Сайт и каталог моделей агента',
      hosts: ['opencode.ai', '*.opencode.ai', 'registry.npmjs.org'],
      probe: 'https://opencode.ai/healthz',
    },
    hash: hashOf('group-opencode'),
    modifiedAt: at(240),
  })
  groups.set('nuget', {
    document: {
      schema: 1,
      title: 'NuGet',
      hosts: ['api.nuget.org', 'www.nuget.org'],
      probe: null,
      comment: null,
    },
    hash: hashOf('group-nuget'),
    modifiedAt: at(180),
  })
  groups.set('local-tools', {
    document: {
      schema: 1,
      title: 'Локальные инструменты',
      comment: 'Внутренние службы разработки, не используется',
      hosts: ['127.0.0.1', 'host.docker.internal'],
      probe: null,
    },
    hash: hashOf('group-local-tools'),
    modifiedAt: at(90),
  })

  images.set('opencode', {
    document: {
      schema: 1,
      title: 'OpenCode',
      version: '0.1.0',
      agent: { kind: 'opencode', release: null },
      tools: [],
      network: { groups: ['opencode'], allow: [], deny: [], hostServices: [] },
      env: {},
      certificates: [],
      provider: null,
      server: { autostart: true, port: 4096 },
      instructions: null,
    },
    hash: hashOf('image-opencode'),
    modifiedAt: at(120),
  })
  images.set('dotnet10', {
    document: {
      schema: 1,
      title: '.NET 10 SDK + OpenCode',
      version: '1.0.0',
      agent: { kind: 'opencode', release: '2.5.0' },
      tools: [{ dotnet: { sdk: '10.0.405' } }, 'python', 'node'],
      network: {
        groups: ['nuget', 'opencode'],
        allow: [],
        deny: [],
        hostServices: ['localhost:4096'],
      },
      env: { DOTNET_CLI_TELEMETRY_OPTOUT: '1' },
      certificates: [],
      provider: 'zai',
      server: { autostart: true, port: 4096 },
      instructions:
        'Before reporting a task done, run `dotnet build` and the tests.',
    },
    hash: hashOf('image-dotnet10'),
    modifiedAt: at(60),
  })
  images.set('legacy', {
    document: {
      schema: 1,
      title: 'Устаревший образ с проблемами проверки',
      version: '0.9.9',
      agent: { kind: 'shell', release: null },
      tools: ['python', 'python'],
      network: {
        groups: [],
        allow: [
          'https://old.example.com',
          'old.example.com',
          '10.0.0.5',
          '10.0.0.0/24',
        ],
        deny: [],
        hostServices: [],
      },
      env: { '2BAD_NAME': '1' },
      certificates: [],
      provider: null,
      server: { autostart: false, port: 4097 },
      instructions: null,
    },
    hash: hashOf('image-legacy'),
    modifiedAt: at(30),
  })
}

seed()

/** Тестам и повторным сценариям: вернуть библиотеку к стартовому виду */
export function resetMockLibrary(): void {
  seed()
}

const summaryList = (store: Map<string, MockDoc>): DocumentSummary[] =>
  [...store.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([id, doc]) => ({
      id,
      title: String(doc.document.title),
      hash: doc.hash,
      modifiedAt: doc.modifiedAt,
    }))

const envelope = (doc: MockDoc): DocumentEnvelope => ({
  document: structuredClone(doc.document) as unknown as Record<string, unknown>,
  hash: doc.hash,
  modifiedAt: doc.modifiedAt,
})

function notFound(what: string): ApiError {
  return new ApiError(404, {
    code: 'file.not_found',
    params: { file: what },
    technical: `mock: ${what} not found`,
    details: [],
    hints: [],
  })
}

function requireDoc(
  store: Map<string, MockDoc>,
  id: string,
  kind: string,
): MockDoc {
  const doc = store.get(id)
  if (!doc) throw notFound(`${kind}/${id}.yaml`)
  return doc
}

/** Кто ссылается на группу: образы с этой группой в network.groups (FR-LIB-03) */
function groupReferencers(
  groupId: string,
): Array<{ file: string; key: string }> {
  const refs: Array<{ file: string; key: string }> = []
  for (const [id, doc] of images) {
    const image = doc.document as ImageDocument
    if (image.network.groups.includes(groupId)) {
      refs.push({
        file: `images/${id}.yaml`,
        key: `network.groups.${image.network.groups.indexOf(groupId)}`,
      })
    }
  }
  return refs
}

/** Общий каркас сохранения: проверка хеша, запись, новый конверт */
function writeDoc(
  store: Map<string, MockDoc>,
  id: string,
  document: NetworkGroupDocument | ImageDocument,
  baseHash: string | undefined,
  kind: string,
): DocumentEnvelope {
  const normalized = isGroupDoc(document)
    ? normalizeGroupDocument(document)
    : normalizeImageDocumentForSave(document)
  const existing = store.get(id)
  if (existing) {
    // Как в ядре: правка существующего файла требует точный baseHash,
    // в том числе для первой записи формы (создание по чужому имени)
    if (baseHash !== existing.hash) {
      throw new ApiError(409, {
        code: 'library.file_changed',
        params: { file: `${kind}/${id}.yaml` },
        technical: 'mock: base hash mismatch',
        details: [],
        hints: [],
      })
    }
  } else if (kind === 'image' && !isValidImageId(id)) {
    throw new ApiError(400, {
      code: 'image.name_invalid',
      params: { name: id },
      technical: 'mock: image id invalid',
      details: [],
      hints: [],
    })
  }
  const doc: MockDoc = {
    document: normalized,
    hash: hashOf(normalized),
    modifiedAt: nowIso(),
  }
  store.set(id, doc)
  return envelope(doc)
}

const isGroupDoc = (
  doc: NetworkGroupDocument | ImageDocument,
): doc is NetworkGroupDocument =>
  Array.isArray((doc as NetworkGroupDocument).hosts)

/** Проверка образа на режиме-заглушке: правила ядра по сохранённому документу */
function validateImageMock(id: string): ValidateResult {
  const doc = requireDoc(images, id, 'images')
  const image = doc.document as ImageDocument
  const source = documentToYaml(
    doc.document as unknown as Record<string, unknown>,
  )
  const issues: ValidateResult['issues'] = []

  if (!isValidImageVersion(image.version)) {
    issues.push({
      key: 'version',
      line: lineOfValue(source, image.version),
      code: 'schema.field_invalid',
      params: {
        reason: 'string_pattern',
        message: 'version must be MAJOR.MINOR.PATCH',
      },
    })
  }
  const pushHosts = (keyPath: string, entries: string[]) => {
    const { byIndex } = collectHostIssues(entries)
    for (const [index, rules] of byIndex) {
      for (const rule of rules) {
        issues.push({
          key: `${keyPath}.${index}`,
          line: lineOfValue(source, entries[index] ?? ''),
          code: rule.code,
          params: rule.params,
        })
      }
    }
  }
  pushHosts('network.allow', image.network.allow)
  pushHosts('network.deny', image.network.deny)
  for (const [index, service] of image.network.hostServices.entries()) {
    const rule = checkHostService(service)
    if (rule) {
      issues.push({
        key: `network.hostServices.${index}`,
        line: lineOfValue(source, service),
        code: rule.code,
        params: rule.params,
      })
    }
  }
  for (const [index, name] of image.tools.map(toolEntryName).entries()) {
    if (name !== '' && image.tools.map(toolEntryName).indexOf(name) !== index) {
      issues.push({
        key: `tools[${index}]`,
        line: lineOfValue(source, name),
        code: 'tool.duplicate',
        params: { value: name },
      })
    }
  }
  for (const name of Object.keys(image.env)) {
    if (!isValidEnvName(name)) {
      issues.push({
        key: `env.${name}`,
        line: lineOfKey(source, name) ?? lineOfValue(source, name),
        code: 'env.invalid_name',
        params: { name },
      })
    }
  }
  const ok = issues.every(
    (issue) => issue.code === 'host.duplicate' || issue.code === 'host.covered',
  )
  return { ok, issues }
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

function renderOperation(id: string, status: Operation['status']): Operation {
  return {
    id: `render-${id}`,
    type: 'image.render',
    status,
    title: { code: 'op.title.image.render', params: { image: id } },
    object: id,
    queueClass: 'render',
    createdAt: nowIso(),
    startedAt: nowIso(),
    finishedAt: status === 'running' ? null : nowIso(),
    steps: [
      {
        id: 'render',
        title: { code: 'op.step.render' },
        status: status === 'succeeded' ? 'succeeded' : 'running',
        detail: null,
        startedAt: nowIso(),
        finishedAt: status === 'succeeded' ? nowIso() : null,
      },
    ],
    progress: null,
    cancellable: false,
    logSize: 0,
    logLines: 0,
    error: null,
  }
}

/** Предпросмотр рендера на заглушке: файлы кита, полученные из документа */
function renderResultMock(id: string): RenderResult {
  const doc = requireDoc(images, id, 'images')
  const image = doc.document as ImageDocument
  return {
    files: [
      {
        path: `images/${id}/kit/kit.yaml`,
        content: documentToYaml(
          doc.document as unknown as Record<string, unknown>,
        ),
      },
      {
        path: `images/${id}/kit/Dockerfile`,
        content: [
          `# Rendered from images/${id}.yaml (demo)`,
          'FROM ubuntu:24.04',
          '',
          'RUN apt-get update \\',
          '    && apt-get install -y --no-install-recommends ca-certificates',
        ].join('\n'),
      },
      {
        path: `images/${id}/kit/checks.yaml`,
        content: [
          '# Сценарий проверок (demo)',
          `- name: smoke`,
          `  cmd: ["/bin/true"]`,
        ].join('\n'),
      },
      {
        path: `images/${id}/kit/agent.json`,
        content: JSON.stringify(
          { autostart: image.server.autostart, port: image.server.port },
          null,
          2,
        ),
      },
    ],
  }
}

// --- Проверка при сохранении (как в ядре: validate_document до записи) ---

/** Проверка документа группы; ошибки не дают сохранить файл */
function validateGroupDoc(
  document: NetworkGroupDocument,
): ValidateResult['issues'] {
  const issues: ValidateResult['issues'] = []
  if (document.title.trim() === '') {
    issues.push({
      key: 'title',
      code: 'schema.field_required',
      params: { key: 'title' },
    })
  }
  const { byIndex } = collectHostIssues(document.hosts)
  for (const [index, rules] of byIndex) {
    for (const rule of rules) {
      issues.push({
        key: `hosts.${index}`,
        code: rule.code,
        params: rule.params,
      })
    }
  }
  if (document.hosts.length === 0) {
    issues.push({
      key: 'hosts',
      code: 'schema.field_required',
      params: { key: 'hosts' },
    })
  }
  const probe = document.probe?.trim() ?? ''
  if (probe !== '' && /^https?:\/\//.test(probe) === false) {
    issues.push({
      key: 'probe',
      code: 'probe.invalid',
      params: { value: probe },
    })
  }
  return issues
}

/** Проверка документа образа; ошибки не дают сохранить файл */
function validateImageDoc(document: ImageDocument): ValidateResult['issues'] {
  const issues: ValidateResult['issues'] = []
  if (document.title.trim() === '') {
    issues.push({
      key: 'title',
      code: 'schema.field_required',
      params: { key: 'title' },
    })
  }
  if (!isValidImageVersion(document.version.trim())) {
    issues.push({
      key: 'version',
      code: 'schema.field_invalid',
      params: {
        key: 'version',
        reason: 'string_pattern',
        message: 'version must be MAJOR.MINOR.PATCH',
      },
    })
  }
  const pushHosts = (keyPath: string, entries: string[]) => {
    const { byIndex } = collectHostIssues(entries)
    for (const [index, rules] of byIndex) {
      for (const rule of rules) {
        issues.push({
          key: `${keyPath}.${index}`,
          code: rule.code,
          params: rule.params,
        })
      }
    }
  }
  pushHosts('network.allow', document.network.allow)
  pushHosts('network.deny', document.network.deny)
  for (const [index, service] of document.network.hostServices.entries()) {
    const rule = checkHostService(service)
    if (rule) {
      issues.push({
        key: `network.hostServices.${index}`,
        code: rule.code,
        params: rule.params,
      })
    }
  }
  const names = document.tools.map(toolEntryName)
  for (const [index, name] of names.entries()) {
    if (name !== '' && names.indexOf(name) !== index) {
      issues.push({
        key: `tools[${index}]`,
        code: 'tool.duplicate',
        params: { value: name },
      })
    }
  }
  for (const name of Object.keys(document.env)) {
    if (!isValidEnvName(name)) {
      issues.push({
        key: `env.${name}`,
        code: 'env.invalid_name',
        params: { name },
      })
    }
  }
  return issues
}

function saveValidationError(
  kind: string,
  id: string,
  issues: ValidateResult['issues'],
): ApiError {
  // Подробности в теле ошибки — ErrorBody из контракта каркаса: без null
  const details: ErrorBody['details'] = issues.map((issue) => ({
    ...(issue.file != null ? { file: issue.file } : {}),
    ...(issue.key != null ? { key: issue.key } : {}),
    ...(issue.line != null ? { line: issue.line } : {}),
    ...(issue.column != null ? { column: issue.column } : {}),
    code: issue.code,
    ...(issue.params != null ? { params: issue.params } : {}),
    ...(issue.hint != null ? { hint: issue.hint } : {}),
  }))
  return new ApiError(400, {
    code: 'library.validation_failed',
    params: { file: `${kind}/${id}.yaml` },
    technical: 'mock: validation failed',
    details,
    hints: [],
  })
}

// --- Маршруты сетевых групп ---

export function mockListGroups(): DocumentSummary[] {
  return summaryList(groups)
}

export function mockReadGroup(id: string): DocumentEnvelope {
  return envelope(requireDoc(groups, id, 'groups'))
}

export function mockSaveGroup(
  id: string,
  document: NetworkGroupDocument,
  baseHash: string | undefined,
): DocumentEnvelope {
  const normalized = normalizeGroupDocument(document)
  const issues = validateGroupDoc(normalized)
  const errors = issues.filter(
    (issue) => issue.code !== 'host.duplicate' && issue.code !== 'host.covered',
  )
  if (errors.length > 0) throw saveValidationError('groups', id, errors)
  return writeDoc(groups, id, normalized, baseHash, 'group')
}

export function mockDeleteGroup(id: string): void {
  requireDoc(groups, id, 'groups')
  const refs = groupReferencers(id)
  if (refs.length > 0) {
    throw new ApiError(409, {
      code: 'network.group_in_use',
      params: { group: id },
      technical: `mock: group ${id} is referenced`,
      details: refs.map((ref) => ({
        file: ref.file,
        key: ref.key,
        code: 'network.group_in_use.reference',
        params: { id, kind: 'image' },
      })),
      hints: [],
    })
  }
  groups.delete(id)
}

// --- Маршруты образов ---

export function mockListImages(): DocumentSummary[] {
  return summaryList(images)
}

export function mockReadImage(id: string): DocumentEnvelope {
  return envelope(requireDoc(images, id, 'images'))
}

export function mockSaveImage(
  id: string,
  document: ImageDocument,
  baseHash: string | undefined,
): DocumentEnvelope {
  const normalized = normalizeImageDocumentForSave(document)
  const issues = validateImageDoc(normalized)
  const errors = issues.filter(
    (issue) => issue.code !== 'host.duplicate' && issue.code !== 'host.covered',
  )
  if (errors.length > 0) throw saveValidationError('images', id, errors)
  return writeDoc(images, id, normalized, baseHash, 'image')
}

export async function mockValidateImage(id: string): Promise<ValidateResult> {
  await sleep(300)
  return validateImageMock(id)
}

export async function mockRequestRender(id: string): Promise<Operation> {
  requireDoc(images, id, 'images')
  await sleep(600)
  return renderOperation(id, 'succeeded')
}

export function mockRenderResult(id: string): RenderResult {
  return renderResultMock(id)
}

/** Исходник файла библиотеки: группы/<имя>.yaml, images/<имя>.yaml */
export function mockFileSource(path: string): SourceFile {
  const groupMatch = /^groups\/([\w-]+)\.yaml$/.exec(path)
  const imageMatch = /^images\/([\w-]+)\.yaml$/.exec(path)
  const store = groupMatch ? groups : imageMatch ? images : null
  const id = groupMatch?.[1] ?? imageMatch?.[1]
  if (!store || !id) throw notFound(path)
  const doc = store.get(id)
  if (!doc) throw notFound(path)
  return {
    path,
    content: documentToYaml(doc.document as unknown as Record<string, unknown>),
    hash: doc.hash,
    modifiedAt: doc.modifiedAt,
  }
}
