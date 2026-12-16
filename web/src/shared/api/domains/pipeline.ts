// Домен конвейера сборки образа (T-2.3.2/3/5): подача сборки, отчёт и
// предпроверка. Один интерфейс — две реализации: HTTP поверх типизированного
// клиента ядра и режим-заглушка с готовым демо-отчётом и демо-проверками.

import type { Client } from 'openapi-fetch'

import { ApiError } from '../errors'
import type {
  BuildReport,
  Operation,
  OperationStep,
  PreflightReport,
} from '../contracts'
import type { paths } from '../schema'

export type {
  BuildAsset,
  BuildReport,
  CheckResult,
  PreflightReport,
} from '../contracts'

/** Поверхность домена: её реализуют HTTP-клиент и режим-заглушка */
export interface PipelineApi {
  /** Запустить сборку образа: 202 и операция `image.build` */
  buildImage(imageId: string): Promise<Operation>
  /** Отчёт о последней сборке; файла нет — null */
  imageReport(imageId: string): Promise<BuildReport | null>
  /** Предпроверка перед сборкой: ассеты, кэш, файлы кита и проверка образа */
  preflightImage(imageId: string): Promise<PreflightReport>
}

export interface PipelineHttpDeps {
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
export function createHttpPipelineApi({
  client,
  unwrap,
}: PipelineHttpDeps): PipelineApi {
  return {
    buildImage(imageId) {
      return unwrap<Operation>(() =>
        client.POST('/api/v1/images/{image_id}/build', {
          ...REQUEST_INIT,
          params: { path: { image_id: imageId } },
        }),
      )
    },

    async imageReport(imageId) {
      try {
        return await unwrap<BuildReport>(() =>
          client.GET('/api/v1/images/{image_id}/report', {
            ...REQUEST_INIT,
            params: { path: { image_id: imageId } },
          }),
        )
      } catch (error) {
        if (
          error instanceof ApiError &&
          error.status === 404 &&
          error.body.code === 'pipeline.report_not_found'
        ) {
          return null
        }
        throw error
      }
    },

    preflightImage(imageId) {
      return unwrap<PreflightReport>(() =>
        client.POST('/api/v1/images/{image_id}/preflight', {
          ...REQUEST_INIT,
          params: { path: { image_id: imageId } },
        }),
      )
    },
  }
}

// ---------------------------------------------------------------------------
// Режим-заглушка (VITE_API_MODE=mock): готовый демо-отчёт, проверки и сборка
// ---------------------------------------------------------------------------

/** Строки проверок демо-образа — как у `BuildFake.run_checks` ядра */
export const MOCK_BUILD_CHECKS: ReadonlyArray<{
  id: string
  status: string
  detail: string
}> = [
  {
    id: 'opencode-version',
    status: 'pass',
    detail: 'opencode v2.5.1',
  },
  { id: 'dotnet-version', status: 'pass', detail: '10.0.405' },
  { id: 'python-version', status: 'pass', detail: 'Python 3.12.16' },
  { id: 'node-version', status: 'pass', detail: 'v26.15.0' },
  { id: 'cert.corp-ca', status: 'pass', detail: 'parseable' },
  { id: 'group.github', status: 'skip', detail: 'no probe' },
  { id: 'group.npm', status: 'skip', detail: 'no probe' },
  { id: 'group.nuget', status: 'pass', detail: 'probe ok' },
  { id: 'group.opencode', status: 'pass', detail: 'probe ok' },
  { id: 'group.pypi', status: 'skip', detail: 'no probe' },
  { id: 'network.default-deny', status: 'pass', detail: 'blocked' },
]

const MOCK_PASSED = MOCK_BUILD_CHECKS.filter(
  (item) => item.status === 'pass',
).length
const MOCK_FAILED = MOCK_BUILD_CHECKS.filter(
  (item) => item.status === 'fail',
).length
const MOCK_SKIPPED = MOCK_BUILD_CHECKS.filter(
  (item) => item.status === 'skip',
).length

export interface MockPipelineDeps {
  /** Создать операцию сборки в существующем хранилище операций заглушки */
  createBuildOperation?: (imageId: string) => Operation
  /** Часы заглушки (тесты могут подменить) */
  now?: () => Date
}

function demoBuildStep(
  id: string,
  titleCode: string,
  status: OperationStep['status'],
  detail: OperationStep['detail'],
  startedAt: string,
  startedOffset: number,
  finishedOffset: number | null,
): OperationStep {
  const at = (offset: number) =>
    new Date(new Date(startedAt).getTime() + offset).toISOString()
  return {
    id,
    title: { code: titleCode, params: {} },
    status,
    detail,
    startedAt: at(startedOffset),
    finishedAt: finishedOffset === null ? null : at(finishedOffset),
  }
}

function demoBuildOperation(imageId: string, now: Date): Operation {
  const startedAt = now.toISOString()
  const at = (offset: number) => new Date(now.getTime() + offset).toISOString()
  return {
    id: `op-build-demo-${imageId}`,
    type: 'image.build',
    status: 'succeeded',
    title: { code: 'op.image.build', params: { name: imageId } },
    object: imageId,
    queueClass: 'build',
    createdAt: startedAt,
    startedAt,
    finishedAt: at(6000),
    steps: [
      demoBuildStep(
        'builder',
        'step.builder',
        'skipped',
        { demo: true },
        startedAt,
        0,
        0,
      ),
      demoBuildStep(
        'load',
        'step.render.load',
        'succeeded',
        { groups: 0, certificates: 0 },
        startedAt,
        0,
        100,
      ),
      demoBuildStep(
        'resolve',
        'step.render.resolve',
        'succeeded',
        { metadata: 0 },
        startedAt,
        100,
        200,
      ),
      demoBuildStep(
        'render',
        'step.render.render',
        'succeeded',
        { files: 5, assets: 0 },
        startedAt,
        200,
        400,
      ),
      demoBuildStep(
        'assets',
        'step.render.assets',
        'succeeded',
        { assets: 0, missing: 0 },
        startedAt,
        400,
        500,
      ),
      demoBuildStep(
        'write',
        'step.render.write',
        'succeeded',
        { written: 5, unchanged: 0 },
        startedAt,
        500,
        700,
      ),
      demoBuildStep(
        'verify',
        'step.render.verify',
        'succeeded',
        { unchanged: false },
        startedAt,
        700,
        800,
      ),
      demoBuildStep(
        'build',
        'step.build',
        'succeeded',
        { kitTag: 'kit-demo0000demo', seconds: 0.2 },
        startedAt,
        800,
        3000,
      ),
      demoBuildStep(
        'checks',
        'step.checks',
        'succeeded',
        { passed: MOCK_PASSED, failed: MOCK_FAILED, skipped: MOCK_SKIPPED },
        startedAt,
        3000,
        5000,
      ),
      demoBuildStep(
        'template',
        'step.template',
        'succeeded',
        { template: `docker.io/library/${imageId}:1.0.0` },
        startedAt,
        5000,
        6000,
      ),
    ],
    progress: null,
    cancellable: false,
    logSize: 0,
    logLines: 0,
    error: null,
  }
}

/** Заглушка домена: готовая сборка, отчёт с проверками и предпроверка */
export function createMockPipelineApi(
  deps: MockPipelineDeps = {},
): PipelineApi {
  const now = deps.now ?? (() => new Date())
  const reports = new Map<string, BuildReport>()

  const makeReport = (
    imageId: string,
    operationId = 'op-build-demo',
    builtAt = now(),
  ): BuildReport => ({
    image: imageId,
    version: '1.0.0',
    builtAt: builtAt.toISOString(),
    operationId,
    durationSec: 6.0,
    kitTag: 'kit-demo0000demo',
    template: `docker.io/library/${imageId}:1.0.0`,
    checks: MOCK_BUILD_CHECKS.map((item) => ({ ...item })),
    passed: MOCK_PASSED,
    failed: MOCK_FAILED,
    skipped: MOCK_SKIPPED,
    sandbox: `sbxstudio-build-${imageId.toLowerCase()}-demo00`,
  })

  return {
    async buildImage(imageId) {
      const operation = deps.createBuildOperation
        ? deps.createBuildOperation(imageId)
        : demoBuildOperation(imageId, now())
      reports.set(imageId, makeReport(imageId, operation.id, now()))
      return structuredClone(operation)
    },

    async imageReport(imageId) {
      const report = reports.get(imageId) ?? makeReport(imageId)
      return structuredClone(report)
    },

    async preflightImage(imageId) {
      return structuredClone({
        image: imageId,
        version: '1.0.0',
        rendered: true,
        checksScript: true,
        assets: [],
        downloadCount: 0,
        downloadBytes: 0,
        problems: [],
        ready: true,
      })
    },
  }
}
