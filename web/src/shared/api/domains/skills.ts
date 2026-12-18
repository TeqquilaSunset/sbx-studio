// Домен навыков агентов (T-3.7.1/2, FR-SKL-01…05): список установленных
// навыков, предпросмотр импорта с компьютера и операции добавления,
// импорта, обновления и удаления. Один интерфейс — две реализации: HTTP
// поверх типизированного клиента ядра и режим-заглушка по записи
// skills-ls.json (список меняется в памяти, как у демо-подделки ядра).

import type { Client } from 'openapi-fetch'

import { ApiError } from '../errors'
import type {
  ErrorBody,
  Operation,
  SkillsAddBody,
  SkillsImportBody,
  SkillsImportPreview,
  SkillsUpdateBody,
  SkillsView,
} from '../contracts'
import type { paths } from '../schema'
import {
  immediateMockOperation,
  type MockOperationRunner,
  type MockOperationStepSpec,
} from '../mock/mock-operation'

export type {
  ImportDirectory,
  ImportItem,
  Operation,
  SkillView,
  SkillsAddBody,
  SkillsImportBody,
  SkillsImportPreview,
  SkillsUpdateBody,
  SkillsView,
} from '../contracts'

/** Поверхность домена: её реализуют HTTP-клиент и режим-заглушка */
export interface SkillsApi {
  /** Список установленных навыков и хранилище на хосте (FR-SKL-01) */
  listSkills(): Promise<SkillsView>
  /** Сухой прогон импорта с компьютера: каталоги агентов и найденные навыки (FR-SKL-03) */
  previewSkillsImport(): Promise<SkillsImportPreview>
  /** Импортировать навыки с компьютера операцией `skills.import` (FR-SKL-03) */
  importSkills(body: SkillsImportBody): Promise<Operation>
  /** Добавить навыки из git-репозитория операцией `skills.add` (FR-SKL-02) */
  addSkills(body: SkillsAddBody): Promise<Operation>
  /** Обновить навыки операцией `skills.update` (FR-SKL-04) */
  updateSkills(body: SkillsUpdateBody): Promise<Operation>
  /** Удалить навык операцией `skills.remove` (FR-SKL-05) */
  removeSkill(name: string): Promise<Operation>
}

export interface SkillsHttpDeps {
  client: Client<paths>
  unwrap: <T>(
    call: () => Promise<{
      data?: unknown
      error?: unknown
      response: Response
    }>,
  ) => Promise<T>
}

/** HTTP-реализация домена: адреса и разбор ошибок — общие из client.ts */
export function createHttpSkillsApi({
  client,
  unwrap,
}: SkillsHttpDeps): SkillsApi {
  return {
    listSkills() {
      return unwrap<SkillsView>(() => client.GET('/api/v1/skills'))
    },

    previewSkillsImport() {
      return unwrap<SkillsImportPreview>(() =>
        client.POST('/api/v1/skills/import/preview'),
      )
    },

    importSkills(body) {
      return unwrap<Operation>(() =>
        client.POST('/api/v1/skills/import', { body }),
      )
    },

    addSkills(body) {
      return unwrap<Operation>(() =>
        client.POST('/api/v1/skills/add', { body }),
      )
    },

    updateSkills(body) {
      return unwrap<Operation>(() =>
        client.POST('/api/v1/skills/update', { body }),
      )
    },

    removeSkill(name) {
      return unwrap<Operation>(() =>
        client.DELETE('/api/v1/skills/{name}', {
          params: { path: { name } },
        }),
      )
    },
  }
}

// ---------------------------------------------------------------------------
// Режим-заглушка без ядра: запись skills-ls.json (навык pdf) и предпросмотр
// импорта; меняющие команды меняют список в памяти
// ---------------------------------------------------------------------------

const MOCK_STORE =
  'C:\\Users\\User\\AppData\\Local\\DockerSandboxes\\sandboxes\\state\\agent-skills'

const MOCK_PREVIEW: SkillsImportPreview = {
  directories: [
    { path: 'C:\\Users\\User\\.agents\\skills', found: true },
    { path: 'C:\\Users\\User\\.claude\\skills', found: false },
    { path: 'C:\\Users\\User\\.config\\opencode\\skills', found: false },
    { path: 'C:\\Users\\User\\.copilot\\skills', found: false },
    { path: 'C:\\Users\\User\\.cursor\\skills', found: false },
    { path: 'C:\\Users\\User\\.factory\\skills', found: false },
  ],
  items: [
    { name: 'example-skill-a', source: 'agents' },
    { name: 'example-skill-b', source: 'agents' },
  ],
  total: 2,
}

/** Доступные навыки демо-репозитория — из перечня ошибки `add` (CH-29). */
const MOCK_REPO_SKILLS = [
  'academy-guide',
  'algorithmic-art',
  'brand-guidelines',
  'canvas-design',
  'claude-api',
  'discernment-nudge',
  'doc-coauthoring',
  'docx',
  'frontend-design',
  'internal-comms',
  'mcp-builder',
  'pdf',
  'pptx',
  'skill-creator',
  'slack-gif-creator',
  'template-skill',
  'theme-factory',
  'web-artifacts-builder',
  'webapp-testing',
  'xlsx',
]

const REPOSITORY_URL_RE = /^https:\/\/[A-Za-z0-9.-]+(?::\d+)?\/[^\s]+$/
const REPOSITORY_SHORT_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/
const SKILL_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/

function noSbxError(): ApiError {
  return new ApiError(503, {
    code: 'system.no_sbx',
    params: {},
    technical: 'sbx client is unavailable',
    details: [],
    hints: [],
    output: '',
  })
}

function apiError(
  status: number,
  code: string,
  params: Record<string, string>,
  technical: string,
  hints: string[] = [],
): ApiError {
  return new ApiError(status, {
    code,
    params,
    technical,
    details: [],
    hints,
    output: '',
  })
}

function errorBody(
  code: string,
  params: Record<string, string>,
  technical: string,
  hints: string[] = [],
): ErrorBody {
  return {
    code,
    params,
    technical,
    details: [],
    hints,
    output: '',
  }
}

function repositoryValid(value: string): boolean {
  const trimmed = value.trim()
  if (trimmed === '') return false
  return REPOSITORY_URL_RE.test(trimmed) || REPOSITORY_SHORT_RE.test(trimmed)
}

function cleanNames(names: string[] | undefined): string[] {
  return (names ?? []).map((name) => name.trim()).filter((name) => name !== '')
}

function clonePreview(preview: SkillsImportPreview): SkillsImportPreview {
  return {
    directories: preview.directories.map((item) => ({ ...item })),
    items: preview.items.map((item) => ({ ...item })),
    total: preview.total,
  }
}

export interface MockSkillsOptions {
  /** Ограниченный режим e2e: sbx не найден — маршруты отвечают 503 */
  noSbx?: boolean
  /** Для единообразия с другими доменами; навыки меняются в памяти и в демо */
  interactive?: boolean
  /** Движок операций заглушки: шаги с задержкой и запись в хранилище */
  runOperation?: MockOperationRunner
}

const ADD_STEPS: MockOperationStepSpec[] = [
  { id: 'add', title: 'step.skills.add' },
  { id: 'verify', title: 'step.skills.verify' },
]
const IMPORT_STEPS: MockOperationStepSpec[] = [
  { id: 'import', title: 'step.skills.import' },
  { id: 'verify', title: 'step.skills.verify' },
]
const UPDATE_STEPS: MockOperationStepSpec[] = [
  { id: 'update', title: 'step.skills.update' },
  { id: 'verify', title: 'step.skills.verify' },
]
const REMOVE_STEPS: MockOperationStepSpec[] = [
  { id: 'remove', title: 'step.skills.remove' },
  { id: 'verify', title: 'step.skills.verify' },
]

/** Домен навыков без ядра: запись skills-ls.json, действия меняют список в памяти */
export function createMockSkillsApi(
  options: MockSkillsOptions = {},
): SkillsApi {
  const noSbx = options.noSbx ?? false
  const runOperation = options.runOperation ?? immediateMockOperation
  const rejectNoSbx = (): Promise<never> => Promise.reject(noSbxError())

  const skills = ['pdf']
  const origins = new Map<string, 'local' | 'repository'>([['pdf', 'local']])

  const view = (): SkillsView => ({
    store: MOCK_STORE,
    skills: skills.map((name) => ({ name })),
    experimental: true,
  })

  return {
    async listSkills() {
      if (noSbx) return rejectNoSbx()
      return view()
    },

    async previewSkillsImport() {
      if (noSbx) return rejectNoSbx()
      return clonePreview(MOCK_PREVIEW)
    },

    async addSkills(body: SkillsAddBody) {
      if (noSbx) return rejectNoSbx()
      const repository = body.repository.trim()
      if (!repositoryValid(repository)) {
        throw apiError(
          409,
          'skills.repository_invalid',
          { repository },
          'mock: invalid skills repository',
        )
      }
      const requested = cleanNames(body.skills)
      const target = requested.length > 0 ? requested : [...MOCK_REPO_SKILLS]
      const missing = target.find((name) => !MOCK_REPO_SKILLS.includes(name))
      const existing = target.filter((name) => skills.includes(name))
      const failure =
        missing !== undefined
          ? errorBody(
              'skills.not_in_repository',
              {
                skill: missing,
                available: MOCK_REPO_SKILLS.join(', '),
              },
              'mock: skill is not in repository',
            )
          : existing.length > 0 && !body.force
            ? errorBody(
                'skills.confirmation_required',
                {},
                'mock: replacing existing skills requires --force',
                ['skills.hint.force'],
              )
            : null
      if (failure === null) {
        for (const name of target) {
          if (!skills.includes(name)) skills.push(name)
          origins.set(name, 'repository')
        }
      }
      return runOperation({
        type: 'skills.add',
        title: { code: 'op.skills.add', params: { repository } },
        object: repository,
        steps: ADD_STEPS,
        ...(failure !== null
          ? { failure: { stepId: 'add', error: failure } }
          : {}),
      })
    },

    async importSkills(body: SkillsImportBody) {
      if (noSbx) return rejectNoSbx()
      const names = MOCK_PREVIEW.items.map((item) => item.name)
      const existing = names.filter((name) => skills.includes(name))
      if (existing.length > 0 && !body.force) {
        return runOperation({
          type: 'skills.import',
          title: { code: 'op.skills.import', params: {} },
          object: null,
          steps: IMPORT_STEPS,
          failure: {
            stepId: 'import',
            error: errorBody(
              'skills.confirmation_required',
              {},
              'mock: replacing existing skills requires --force',
              ['skills.hint.force'],
            ),
          },
        })
      }
      for (const name of names) {
        if (!skills.includes(name)) skills.push(name)
        origins.set(name, 'local')
      }
      return runOperation({
        type: 'skills.import',
        title: { code: 'op.skills.import', params: {} },
        object: null,
        steps: IMPORT_STEPS,
      })
    },

    async updateSkills(body: SkillsUpdateBody) {
      if (noSbx) return rejectNoSbx()
      const requested = cleanNames(body.skills)
      const target = requested.length > 0 ? requested : [...skills]
      const local = target.find((name) => origins.get(name) !== 'repository')
      const failure =
        local !== undefined
          ? errorBody(
              'skills.update_unsupported',
              { skill: local },
              'mock: skill was not installed from a repository',
            )
          : null
      return runOperation({
        type: 'skills.update',
        title:
          requested.length > 0
            ? {
                code: 'op.skills.update',
                params: { names: requested.join(', ') },
              }
            : { code: 'op.skills.update_all', params: {} },
        object: null,
        steps: UPDATE_STEPS,
        ...(failure !== null
          ? { failure: { stepId: 'update', error: failure } }
          : {}),
      })
    },

    async removeSkill(name: string) {
      if (noSbx) return rejectNoSbx()
      if (!SKILL_NAME_RE.test(name) || !skills.includes(name)) {
        throw apiError(
          404,
          'skills.not_found',
          { name },
          'mock: skill is not installed',
        )
      }
      const index = skills.indexOf(name)
      if (index !== -1) skills.splice(index, 1)
      origins.delete(name)
      return runOperation({
        type: 'skills.remove',
        title: { code: 'op.skills.remove', params: { name } },
        object: name,
        steps: REMOVE_STEPS,
      })
    },
  }
}
