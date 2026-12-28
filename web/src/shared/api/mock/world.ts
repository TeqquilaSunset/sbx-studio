// Мир-заглушки: сетевые группы, образы, исходники и операции рендера в памяти
// (VITE_API_MODE=mock). Мир один на приложение — образы ссылаются на группы,
// удаление используемой группы даёт 409, как в ядре (FR-LIB-03).
// Загружается лениво (import() только в режиме-заглушке): тянет зависимость
// `yaml`, которой в производственной сборке быть не должно.
// Поведение повторяет контракты ядра: проверка и рендер образа — операции
// (202 и объект), результат рендера — render.json с хешами.

import { parseDocument } from 'yaml'

import { ApiError } from '../client'
import type {
  BuildReport3,
  DocumentEnvelope,
  DocumentSummary,
  ErrorBody,
  Issue,
  Operation,
  OperationStep,
  RenderFile,
  RenderManifest,
  RenderRevision,
  SourceFile,
  SourcePutRequest,
  ValidateOut,
} from '../contracts'

import {
  collectHostIssues,
  checkHostService,
} from '@/features/network/host-entry'
import type { NetworkGroupDocument } from '@/features/network/model'
import { normalizeGroupDocument } from '@/features/network/model'
import {
  isValidEnvName,
  isValidImageId,
  isValidImageVersion,
  normalizeImageDocument,
  normalizeImageDocumentForSave,
  toolEntryName,
  type ImageDocument,
} from '@/features/images/model'
import { documentToYaml, lineOfKey, lineOfValue } from './yaml-text'

interface MockDoc {
  document: NetworkGroupDocument | ImageDocument
  hash: string
  modifiedAt: string
  /** Исходник, сохранённый правкой текста: комментарии и вид сохраняются */
  content?: string
}

const groups = new Map<string, MockDoc>()
const images = new Map<string, MockDoc>()
/** Образы, для которых рендер уже выполнялся: иначе render.not_rendered */
const rendered = new Set<string>()
/** Состав образов на момент последней сборки: признаки расхождения (FR-IMG-17) */
const buildSnapshots = new Map<
  string,
  { imageHash: string; groups: Record<string, string> }
>()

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
  rendered.clear()
  buildSnapshots.clear()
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
      version: '0.2.0',
      agent: { kind: 'opencode', release: null },
      tools: [],
      network: { groups: ['opencode'], allow: [], deny: [], hostServices: [] },
      env: {},
      certificates: [],
      provider: null,
      server: { autostart: true, port: 4096 },
      instructions: null,
      volumes: [],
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
      volumes: [],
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
      volumes: [],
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

/**
 * Внешняя правка файла (FR-LIB-06, тестовый сценарий e2e): документ меняется
 * мимо форм, хеш и время пересчитываются — как при правке файла в редакторе.
 */
export function editExternalDocument(
  kind: 'group' | 'image',
  id: string,
  change: (document: Record<string, unknown>) => void,
): void {
  const store = kind === 'group' ? groups : images
  const doc = store.get(id)
  if (!doc) {
    throw new Error(`mock world: no ${kind} ${id}`)
  }
  const document = doc.document as unknown as Record<string, unknown>
  change(document)
  doc.hash = hashOf(document)
  doc.modifiedAt = nowIso()
  delete doc.content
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

const envelope = (doc: MockDoc, warnings: Issue[] = []): DocumentEnvelope => ({
  document: structuredClone(doc.document) as unknown as Record<string, unknown>,
  hash: doc.hash,
  modifiedAt: doc.modifiedAt,
  ...(warnings.length > 0 ? { warnings } : {}),
})

function notFound(what: string): ApiError {
  return new ApiError(404, {
    code: 'file.not_found',
    params: { file: what },
    technical: `mock: ${what} not found`,
    details: [],
    hints: [],
    output: '',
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
        params: {
          file: `${kind === 'group' ? 'groups' : 'images'}/${id}.yaml`,
        },
        technical: 'mock: base hash mismatch',
        details: [],
        hints: [],
        output: '',
      })
    }
  } else if (kind === 'image' && !isValidImageId(id)) {
    throw new ApiError(400, {
      code: 'image.name_invalid',
      params: { name: id },
      technical: 'mock: image id invalid',
      details: [],
      hints: [],
      output: '',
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

// --- Проверка документов (как в ядре: validate_document до записи) ---

/** Проверка документа группы; ошибки не дают сохранить файл */
function validateGroupDoc(document: NetworkGroupDocument): Issue[] {
  const issues: Issue[] = []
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
function validateImageDoc(document: ImageDocument): Issue[] {
  const issues: Issue[] = []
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
  const seenEnv = new Map<string, string>()
  for (const name of Object.keys(document.env)) {
    if (!isValidEnvName(name)) {
      issues.push({
        key: `env.${name}`,
        code: 'env.invalid_name',
        params: { name },
      })
    }
    const lowered = name.toLowerCase()
    const first = seenEnv.get(lowered)
    if (first !== undefined) {
      issues.push({
        key: `env.${name}`,
        code: 'env.duplicate_name',
        params: { key: name, first },
      })
    } else {
      seenEnv.set(lowered, name)
    }
    const value = document.env[name] ?? ''
    if (value === '') {
      issues.push({
        key: `env.${name}`,
        code: 'env.empty_value',
        params: { name },
      })
    }
    const upper = name.toUpperCase()
    const warningCode =
      upper === 'PATH'
        ? 'env.warning.path'
        : ['HTTP_PROXY', 'HTTPS_PROXY', 'NO_PROXY', 'ALL_PROXY'].includes(upper)
          ? 'env.warning.proxy'
          : [
                'BASH_ENV',
                'NODE_EXTRA_CA_CERTS',
                'JAVA_TOOL_OPTIONS',
                'PROXY_CA_CERT_B64',
                'SSL_CERT_FILE',
                'REQUESTS_CA_BUNDLE',
              ].includes(upper)
            ? 'env.warning.sbx_managed'
            : null
    if (warningCode !== null) {
      issues.push({
        key: `env.${name}`,
        code: warningCode,
        params: { name },
      })
    }
  }
  return issues
}

/** Предупреждения не делают проверку неудачной (правило ядра FR-LIB-04) */
const isWarning = (issue: Issue): boolean =>
  issue.code === 'host.duplicate' ||
  issue.code === 'host.covered' ||
  issue.code === 'env.empty_value' ||
  issue.code.startsWith('env.warning.')

function saveValidationError(
  kind: string,
  id: string,
  issues: Issue[],
): ApiError {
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
    output: '',
  })
}

// --- Проверка библиотеки (как в ядре: POST /library/validate, синхронно) ---

/** Полная проверка библиотеки: все группы и образы, предупреждения не мешают ok */
export function mockValidateLibrary(): ValidateOut {
  const issues: ValidateOut['issues'] = []
  for (const [id, doc] of groups) {
    issues.push(
      ...validateGroupDoc(doc.document as NetworkGroupDocument).map((issue) =>
        withFile(issue, `groups/${id}.yaml`),
      ),
    )
  }
  for (const [id, doc] of images) {
    issues.push(
      ...validateImageDoc(doc.document as ImageDocument).map((issue) =>
        withFile(issue, `images/${id}.yaml`),
      ),
    )
  }
  const ok = issues.every((issue) => isWarning(issue))
  return { ok, issues }
}

/** Подробности проверки носят имя файла (как Issue ядра) */
function withFile(issue: Issue, file: string): Issue {
  return { ...issue, file: issue.file ?? file }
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
  const errors = issues.filter((issue) => !isWarning(issue))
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
      output: '',
    })
  }
  groups.delete(id)
}

// --- Маршруты образов ---

export function mockListImages(): DocumentSummary[] {
  return summaryList(images)
}

export function mockReadImage(id: string): DocumentEnvelope {
  const doc = requireDoc(images, id, 'images')
  const warnings = validateImageDoc(doc.document as ImageDocument).filter(
    isWarning,
  )
  return envelope(doc, warnings)
}

export function mockSaveImage(
  id: string,
  document: ImageDocument,
  baseHash: string | undefined,
): DocumentEnvelope {
  const normalized = normalizeImageDocumentForSave(document)
  const issues = validateImageDoc(normalized)
  const errors = issues.filter((issue) => !isWarning(issue))
  if (errors.length > 0) throw saveValidationError('images', id, errors)
  const saved = writeDoc(images, id, normalized, baseHash, 'image')
  const warnings = issues.filter(isWarning)
  return { ...saved, ...(warnings.length > 0 ? { warnings } : {}) }
}

/** Исходник файла библиотеки: groups/<имя>.yaml, images/<имя>.yaml */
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
    content:
      doc.content ??
      documentToYaml(doc.document as unknown as Record<string, unknown>),
    hash: doc.hash,
    modifiedAt: doc.modifiedAt,
  }
}

/** Номер строки ключа ошибки в исходнике (для формы правки текста) */
function lineOfIssue(
  content: string,
  key: string | null | undefined,
): number | null {
  if (key == null || key === '') return null
  const lines = content.split('\n')
  for (const segment of key.split('.')) {
    const clean = segment.replace(/\[\d+\]$/, '')
    if (clean === '') continue
    const index = lines.findIndex((line) =>
      line.trimStart().startsWith(`${clean}:`),
    )
    if (index !== -1) return index + 1
  }
  return null
}

function imageNotFoundError(id: string): ApiError {
  return new ApiError(404, {
    code: 'render.image_not_found',
    params: { name: id },
    technical: `mock: image ${id} not found`,
    details: [],
    hints: [],
    output: '',
  })
}

function imageNameInvalidError(name: string): ApiError {
  return new ApiError(400, {
    code: 'image.name_invalid',
    params: { name },
    technical: `mock: image name ${name} is invalid`,
    details: [],
    hints: [],
    output: '',
  })
}

function imageAlreadyExistsError(name: string): ApiError {
  return new ApiError(409, {
    code: 'image.already_exists',
    params: { name },
    technical: `mock: image ${name} already exists`,
    details: [],
    hints: [],
    output: '',
  })
}

/**
 * Сохранение исходника файла библиотеки (FR-LIB-07): разбор YAML, проверка
 * документа и запись с проверкой baseHash. Комментарии сохраняются как текст.
 */
export function mockSaveFileSource(body: SourcePutRequest): SourceFile {
  const imageMatch = /^images\/([\w-]+)\.yaml$/.exec(body.path)
  const groupMatch = /^groups\/([\w-]+)\.yaml$/.exec(body.path)
  if (!imageMatch && !groupMatch) throw notFound(body.path)
  const isImage = imageMatch !== null
  const id = (imageMatch?.[1] ?? groupMatch?.[1]) as string
  const store = isImage ? images : groups
  const existing = store.get(id)
  if (!existing) throw notFound(body.path)
  if (body.baseHash != null && body.baseHash !== existing.hash) {
    throw new ApiError(409, {
      code: 'library.file_changed',
      params: { file: body.path },
      technical: 'mock: base hash mismatch',
      details: [],
      hints: [],
      output: '',
    })
  }
  const parsed = parseDocument(body.content)
  if (parsed.errors.length > 0) {
    const error = parsed.errors[0] as unknown as {
      message: string
      linePos?: Array<{ line: number; col: number }>
    }
    const position = error.linePos?.[0]
    throw new ApiError(400, {
      code: 'file.unreadable',
      params: { file: body.path },
      technical: error.message,
      details: [
        {
          file: body.path,
          code: 'yaml.syntax',
          line: position?.line ?? null,
          column: position?.col ?? null,
          params: { message: error.message },
        },
      ],
      hints: [],
      output: '',
    })
  }
  const raw = parsed.toJS() as unknown
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new ApiError(400, {
      code: 'library.validation_failed',
      params: { file: body.path },
      technical: 'mock: document is not a mapping',
      details: [
        {
          file: body.path,
          key: 'schema',
          code: 'schema.field_required',
          params: { key: 'schema' },
        },
      ],
      hints: [],
      output: '',
    })
  }
  const normalized = isImage
    ? normalizeImageDocumentForSave(
        normalizeImageDocument(raw as Record<string, unknown>),
      )
    : normalizeGroupDocument(raw as unknown as NetworkGroupDocument)
  const issues = isImage
    ? validateImageDoc(normalized as ImageDocument)
    : validateGroupDoc(normalized as NetworkGroupDocument)
  const errors = issues.filter((issue) => !isWarning(issue))
  if (errors.length > 0) {
    const details = errors.map((issue) => {
      const line = lineOfIssue(body.content, issue.key)
      return {
        file: issue.file ?? body.path,
        ...(issue.key != null ? { key: issue.key } : {}),
        ...(line !== null ? { line } : {}),
        code: issue.code,
        ...(issue.params != null ? { params: issue.params } : {}),
      }
    })
    throw new ApiError(400, {
      code: 'library.validation_failed',
      params: { file: body.path },
      technical: 'mock: validation failed',
      details,
      hints: [],
      output: '',
    })
  }
  const doc: MockDoc = {
    document: normalized,
    hash: hashOf(normalized),
    modifiedAt: nowIso(),
    content: body.content,
  }
  store.set(id, doc)
  return {
    path: body.path,
    content: body.content,
    hash: doc.hash,
    modifiedAt: doc.modifiedAt,
  }
}

/** Копия образа с новым идентификатором (FR-IMG-16): без отчёта и сборки */
export function mockDuplicateImage(
  sourceId: string,
  newId: string,
  title?: string | null,
): DocumentEnvelope {
  const source = images.get(sourceId)
  if (!source) throw imageNotFoundError(sourceId)
  if (!isValidImageId(newId)) throw imageNameInvalidError(newId)
  if (images.has(newId)) throw imageAlreadyExistsError(newId)
  const copy = structuredClone(source.document) as ImageDocument
  if (title !== undefined && title !== null && title.trim() !== '') {
    copy.title = title.trim()
  }
  const normalized = normalizeImageDocumentForSave(copy)
  const doc: MockDoc = {
    document: normalized,
    hash: hashOf(normalized),
    modifiedAt: nowIso(),
  }
  images.set(newId, doc)
  return envelope(doc)
}

/** Переименование образа (FR-IMG-16): файл переезжает, сборка сбрасывается */
export function mockRenameImage(
  oldId: string,
  newId: string,
): DocumentEnvelope {
  const source = images.get(oldId)
  if (!source) throw imageNotFoundError(oldId)
  if (!isValidImageId(newId)) throw imageNameInvalidError(newId)
  if (images.has(newId)) throw imageAlreadyExistsError(newId)
  images.delete(oldId)
  buildSnapshots.delete(oldId)
  const doc: MockDoc = { ...source, modifiedAt: nowIso() }
  images.set(newId, doc)
  return envelope(doc)
}

/** Удаление образа из мира-заглушки; проверка ссылок — в mock-api */
export function mockDeleteImage(id: string): void {
  if (!images.has(id)) throw imageNotFoundError(id)
  images.delete(id)
  buildSnapshots.delete(id)
}

/** Сборка запомнила состав образа: с него считается расхождение (FR-IMG-17) */
export function mockRecordBuild(imageId: string): void {
  const doc = images.get(imageId)
  if (!doc) return
  const image = doc.document as ImageDocument
  const groupHashes: Record<string, string> = {}
  for (const groupId of image.network.groups) {
    const group = groups.get(groupId)
    if (group) groupHashes[groupId] = group.hash
  }
  buildSnapshots.set(imageId, { imageHash: doc.hash, groups: groupHashes })
}

/** Основа состояния образа без ссылок: из неё mock-api собирает ImageState */
export interface MockImageStateBase {
  id: string
  version: string
  built: boolean
  outdated: boolean
  changedInputs: string[]
  lastBuiltAt: string | null
  report: BuildReport3 | null
}

function imageStateBaseOf(
  id: string,
  report: BuildReport3 | null,
): MockImageStateBase {
  const doc = images.get(id)
  if (!doc) throw imageNotFoundError(id)
  const image = doc.document as ImageDocument
  const snapshot = buildSnapshots.get(id)
  const changedInputs: string[] = []
  if (report !== null && snapshot !== undefined) {
    if (snapshot.imageHash !== doc.hash) changedInputs.push('image')
    const currentGroups: Record<string, string> = {}
    for (const groupId of image.network.groups) {
      const group = groups.get(groupId)
      if (group) currentGroups[groupId] = group.hash
    }
    const names = new Set([
      ...Object.keys(snapshot.groups),
      ...Object.keys(currentGroups),
    ])
    for (const name of [...names].sort()) {
      if (snapshot.groups[name] !== currentGroups[name]) {
        changedInputs.push(`group:${name}`)
      }
    }
  }
  return {
    id,
    version: image.version,
    built: report !== null,
    outdated: changedInputs.length > 0,
    changedInputs,
    lastBuiltAt: report?.builtAt ?? null,
    report,
  }
}

/** Состояния всех образов мира-заглушки (без ссылок) */
export function mockListImageStateBases(
  reportOf: (id: string) => BuildReport3 | null,
): MockImageStateBase[] {
  return [...images.keys()]
    .sort((left, right) => left.localeCompare(right))
    .map((id) => imageStateBaseOf(id, reportOf(id)))
}

/** Состояние одного образа мира-заглушки (без ссылок); нет — 404 */
export function mockReadImageStateBase(
  id: string,
  report: BuildReport3 | null,
): MockImageStateBase {
  return imageStateBaseOf(id, report)
}

// --- Операции проверки и рендера (как в ядре: 202 и объект операции) ---

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

const step = (
  id: string,
  status: OperationStep['status'],
  detail: Record<string, string | number | boolean> = {},
): OperationStep => {
  const at = nowIso()
  // Как в ядре: шаги рендера — step.render.<id>, проверка кита — step.kit
  const code = id === 'kit' ? 'step.kit' : `step.render.${id}`
  return {
    id,
    title: { code },
    status,
    detail,
    startedAt: status === 'pending' ? null : at,
    finishedAt: status === 'pending' || status === 'running' ? null : at,
  }
}

function operation(
  id: string,
  type: 'image.render' | 'image.validate',
  status: Operation['status'],
  steps: OperationStep[],
  error: ErrorBody | null,
): Operation {
  const at = nowIso()
  const done = status !== 'running' && status !== 'queued'
  return {
    id: `mock-${type}-${id}`,
    type,
    status,
    title: {
      code: type === 'image.render' ? 'op.image.render' : 'op.image.validate',
      params: { name: id },
    },
    object: id,
    queueClass: 'render',
    createdAt: at,
    startedAt: at,
    finishedAt: done ? at : null,
    steps,
    progress: null,
    cancellable: false,
    logSize: 0,
    logLines: 0,
    error,
  }
}

/**
 * Проверка образа на заглушке: правила сохранённого документа как ошибки
 * операции `image.validate` — по завершению список в error.details.
 */
export async function mockSubmitValidate(id: string): Promise<Operation> {
  const doc = requireDoc(images, id, 'images')
  await sleep(300)
  const image = doc.document as ImageDocument
  const source = documentToYaml(
    doc.document as unknown as Record<string, unknown>,
  )
  const issues: Issue[] = []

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

  const errors = issues.filter((issue) => !isWarning(issue))
  if (errors.length > 0) {
    // Как ядро: шаг «kit» падает, ошибки — в error.details операции
    return operation(
      id,
      'image.validate',
      'failed',
      [
        step('load', 'succeeded'),
        step('resolve', 'succeeded'),
        step('render', 'succeeded', { files: 4 }),
        step('assets', 'succeeded', { assets: 0, cached: 0 }),
        step('kit', 'failed', { issues: errors.length }),
      ],
      {
        code: 'render.kit_invalid',
        params: { name: id },
        technical: `mock: own kit check found ${errors.length} issue(s)`,
        details: errors,
        hints: [],
        output: '',
      },
    )
  }
  return operation(
    id,
    'image.validate',
    'succeeded',
    [
      step('load', 'succeeded'),
      step('resolve', 'succeeded'),
      step('render', 'succeeded', { files: 4 }),
      step('assets', 'succeeded', { assets: 0, cached: 0 }),
      step('kit', 'succeeded', { issues: 0 }),
    ],
    null,
  )
}

/**
 * Предпросмотр рендера на заглушке: операция `image.render` с шагами ядра.
 * Первый рендер пишет файлы, повторный — оставляет как есть (report.clean).
 */
export async function mockSubmitRender(id: string): Promise<Operation> {
  requireDoc(images, id, 'images')
  await sleep(600)
  const first = !rendered.has(id)
  rendered.add(id)
  const writeDetail = first
    ? { written: 4, unchanged: 0 }
    : { written: 0, unchanged: 4 }
  return operation(
    id,
    'image.render',
    'succeeded',
    [
      step('load', 'succeeded', { groups: 0, certificates: 0 }),
      step('resolve', 'succeeded', { metadata: 0 }),
      step('render', 'succeeded', { files: 4, assets: 0 }),
      step('assets', 'succeeded', { assets: 0, missing: 0 }),
      step('write', 'succeeded', writeDetail),
      step('verify', 'succeeded', { unchanged: !first }),
    ],
    null,
  )
}

/** Файлы кита заглушки: те же имена, что даёт рендер ядра */
function kitFileContent(id: string, doc: MockDoc, path: string): string {
  if (path === 'kit.yaml') {
    return documentToYaml(doc.document as unknown as Record<string, unknown>)
  }
  if (path === 'Dockerfile') {
    return [
      `# Rendered from images/${id}.yaml (demo)`,
      'FROM ubuntu:24.04',
      '',
      'RUN apt-get update \\',
      '    && apt-get install -y --no-install-recommends ca-certificates',
    ].join('\n')
  }
  if (path === 'checks.yaml') {
    return [
      '# Сценарий проверок (demo)',
      '- name: smoke',
      '  cmd: ["/bin/true"]',
    ].join('\n')
  }
  const image = doc.document as ImageDocument
  return image.instructions ?? '# No instructions\nRun the agent server.\n'
}

const KIT_FILE_PATHS = [
  'kit.yaml',
  'Dockerfile',
  'checks.yaml',
  'instructions.md',
]

/**
 * render.json последнего рендера: хеши входов и выходов, как в ядре
 * (render/manifest.py). Рендера не было — 404 render.not_rendered.
 */
export function mockReadRender(id: string): RenderManifest {
  if (!images.has(id)) throw imageNotFoundError(id)
  const doc = requireDoc(images, id, 'images')
  if (!rendered.has(id)) {
    throw new ApiError(404, {
      code: 'render.not_rendered',
      params: { name: id },
      technical: `mock: no render manifest for image ${id}`,
      details: [],
      hints: [],
      output: '',
    })
  }
  const outputs: Record<string, string> = {}
  const contents: Record<string, string> = {}
  for (const path of KIT_FILE_PATHS) {
    const content = kitFileContent(id, doc, path)
    contents[path] = content
    outputs[path] = hashOf(content)
  }
  return {
    schemaVersion: 1,
    image: { name: id },
    inputs: {
      image: doc.hash,
      groups: {},
      provider: null,
      certificates: {},
      catalog: hashOf('catalog'),
      arch: 'x64',
    },
    outputs,
    contents,
    assets: [],
  }
}

/** Манифест рендера по ревизии: у заглушки архивного рендера нет */
export function mockReadRenderManifest(
  id: string,
  revision: RenderRevision = 'current',
): RenderManifest {
  if (!images.has(id)) throw imageNotFoundError(id)
  if (revision === 'previous') {
    throw new ApiError(404, {
      code: 'render.previous_missing',
      params: { name: id },
      technical: `mock: no previous render manifest for image ${id}`,
      details: [],
      hints: [],
      output: '',
    })
  }
  return mockReadRender(id)
}

/** Файл кита заглушки по ревизии: содержание из манифеста, иначе 404 */
export function mockReadRenderFile(
  id: string,
  path: string,
  revision: RenderRevision = 'current',
): RenderFile {
  if (!images.has(id)) throw imageNotFoundError(id)
  if (revision === 'previous') {
    throw new ApiError(404, {
      code: 'render.previous_missing',
      params: { name: id },
      technical: `mock: no previous render archive for image ${id}`,
      details: [],
      hints: [],
      output: '',
    })
  }
  const manifest = mockReadRender(id)
  const content = manifest.contents?.[path]
  if (!(path in manifest.outputs) || content === undefined) {
    throw new ApiError(404, {
      code: 'render.file_not_found',
      params: { path },
      technical: `mock: kit file ${path} is missing or not in the render outputs`,
      details: [],
      hints: [],
      output: '',
    })
  }
  return { path, content, truncated: false, binary: false }
}
