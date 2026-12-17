import { withTrainScheduleMetadata } from '../lib/schedule.ts';
import type { TrainRecord, TrainScheduleMap } from '../contracts.ts';
import { readJSON, writeJSON } from '../lib/json-io.ts';
import { parseProjectName } from '../lib/pipeline-options.ts';
import { PROJECTS_DIRECTORY } from '../../config/paths.mts';
/** 阶段 4：阶段算法保留在本文件，通用 I/O、参数和数据契约共用。 */
import type { ShortestPathResult, PublishedOSMData } from '../../core/index.ts';
import type { CoreRuntime } from '../../core/index.ts';
import { type RouteValidator, prepareRoute, createRouteValidator } from '../../core/routing.ts';
import { isValidTrainScheduleEntryKey } from '../../core/codecs.ts';
import { getTrainByReference, replaceTrainsAsync } from '../../core/index.ts';
import { type WorkerResultPayload, type RouteWorkerTaskPayload, type RouteWorkerInitPayload, isRouteWorkerReady, isWorkerResultPayload } from '../workers/protocol.ts';
import { Worker } from 'node:worker_threads';
import { createCoreFromOsmData } from '../../core/index.ts';
import { pathToFileURL } from 'node:url';

// 时刻表元数据与拼音资料

// 预处理输入与 worker 初始化

type PreprocessTrainScheduleInput = NonNullable<Parameters<typeof replaceTrainsAsync>[1]>;

type PlainRecord = Record<string, unknown>;

type PreprocessOsmInput = PublishedOSMData | (PlainRecord & { ways: unknown[] });

interface PreprocessCoreOptions {
  withTrains?: boolean;
}

interface DownloadCoreOptions extends PreprocessCoreOptions {
  osmFile?: string;
  trainsFile?: string;
}

/**
 * 函数：isRecord
 * 输入：
 * - value: unknown
 * 输出：
 * - 返回值: value is PlainRecord
 */
function isCoreInputRecord(value: unknown): value is PlainRecord {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * 函数：isPreprocessOsmInput
 * 输入：
 * - value: unknown
 * 输出：
 * - 返回值: value is PreprocessOsmInput
 */
function isPreprocessOsmInput(value: unknown): value is PreprocessOsmInput {
  return isCoreInputRecord(value) && Array.isArray(value.ways);
}

/**
 * 功能：校验车次根容器，允许新版专用 routeSegments 数组，其他条目仍须为对象或 null。
 * 输入：未知发布对象；输出：类型判定，无副作用。
 * 边界：字典协议和内部路径由正式 replaceTrainsAsync 的共享 reader 验证；不放宽车次形状。
 */
function isPreprocessTrainScheduleInput(value: unknown): value is PreprocessTrainScheduleInput {
  return isCoreInputRecord(value)
    && Object.entries(value).every(([key, train]) => key === 'routeSegments'
      ? Array.isArray(train) : train === null || isCoreInputRecord(train));
}

/**
 * 函数：readPreprocessOsmInput
 * 输入：
 * - filePath: string
 * 输出：
 * - 返回值: PreprocessOsmInput
 */
function readPreprocessOsmInput(filePath: string): PreprocessOsmInput {
  const data = readJSON(filePath);
  if (!isPreprocessOsmInput(data)) {
    throw new Error(`${filePath} must contain an object with a ways array.`);
  }
  return data;
}

/**
 * 函数：readPreprocessTrainScheduleInput
 * 输入：
 * - filePath: string
 * 输出：
 * - 返回值: PreprocessTrainScheduleInput
 */
function readPreprocessTrainScheduleInput(filePath: string): PreprocessTrainScheduleInput {
  const data = readJSON(filePath);
  if (!isPreprocessTrainScheduleInput(data)) {
    throw new Error(`${filePath} must contain a train schedule object.`);
  }
  return data;
}

/**
 * 功能：根据内存中的 OSM 与车次数据创建 preprocess 使用的 core runtime。
 * 副作用：创建独立运行时并按需加载时刻表；路由图由查询自动构建，不修改发布输入。
 * @param {PreprocessOsmInput} osmData
 * @param {PreprocessTrainScheduleInput | null} trainsData
 * @param {{ withTrains?: boolean }} [options]
 * @returns {Promise<CoreRuntime>}
 */
async function createPreprocessCore(
  osmData: PreprocessOsmInput,
  trainsData: PreprocessTrainScheduleInput | null = null,
  options: PreprocessCoreOptions = {}
): Promise<CoreRuntime> {
  const withTrains = options.withTrains !== false && Boolean(trainsData);
  const core = createCoreFromOsmData(osmData);

  if (withTrains && trainsData) {
    await replaceTrainsAsync(core, trainsData);
  }
  return core;
}

/**
 * 功能：从 local/projects/<projectname> 读取 preprocess 中间产物并创建 core runtime。
 * 副作用：读取本地 JSON 文件并标准化数据。
 * @param {string} projectName
 * @param {{ osmFile?: string, trainsFile?: string, withTrains?: boolean }} [options]
 * @returns {Promise<CoreRuntime>}
 */
export async function loadCoreFromDownloads(projectName: string, options: DownloadCoreOptions = {}) {
  const osmFile = options.osmFile || 'data-process-4.json';
  const trainsFile = options.trainsFile || 'trains-0.json';
  const withTrains = options.withTrains !== false;
  const osmData = readPreprocessOsmInput(`${PROJECTS_DIRECTORY}/${projectName}/${osmFile}`);
  const trainsData = withTrains ? readPreprocessTrainScheduleInput(`${PROJECTS_DIRECTORY}/${projectName}/${trainsFile}`) : null;
  return await createPreprocessCore(osmData, trainsData, options);
}

/**
 * 功能：创建 worker 搜索所需的初始化数据；线路只保留回溯使用的 len。
 * 输入：完整 core runtime。
 * 输出：坐标、边长 Map、车站节点和已构建的邻接表，不包含线路几何或标签。
 * 边界：空图返回空索引；邻接表仍按完整线路规则构建。
 * 副作用：可能首次构建内部路由图；不会修改线路数据。
 * @param {CoreRuntime} core
 * @returns {{ nodesArray: unknown[], waysMap: Map<number, unknown>, stationNodes: Map<number, string>, adjacencyList: Map<number, unknown[]> }}
 */
export function createRouteWorkerInitPayload(core: CoreRuntime): RouteWorkerInitPayload {
  const prepared = prepareRoute(core);
  return { ...prepared.rail, adjacencyList: prepared.route.adjacencyList };
}

export interface WorkerRuntimeState {
  activeWorkers: number;
  taskId: number;
  taskQueue: string[];
  result: Record<string, ShortestPathResult | null | undefined>;
  failed: Record<string, string>;
  processing: string[];
}

export interface WorkerRuntimeRef {
  current: WorkerRuntimeState;
}

// 本阶段处理与命令行入口

interface TrainTaskMeta {
  trainId: string;
  during: number;
}

interface TaskQueueBuildResult {
  taskQueue: string[];
  failed: Record<string, string>;
}

type DispatchAction =
  | { type: 'terminate' }
  | { type: 'dispatch'; trainId: string };

interface DispatchDecision {
  runtime: WorkerRuntimeState;
  action: DispatchAction;
}

type RouteResultMap = Record<string, ShortestPathResult | null | undefined>;

const WORKER_COUNT = 6;

const ROUTE_TASK_TIMEOUT_MS = 30_000;

const PROCESSING_FIELD_WIDTH = 12;

/**
 * 函数：isTrainScheduleStop
 * 输入：
 * - value: unknown
 * 输出：
 * - 返回值: boolean
 */
function isTrainScheduleStop(value: unknown): boolean {
  return isRecord(value)
    && typeof value.station === 'string'
    && typeof value.stationId === 'string'
    && (typeof value.arrive === 'string' || typeof value.arrive === 'number')
    && (typeof value.leave === 'string' || typeof value.leave === 'number')
    && (value.cityName === undefined || typeof value.cityName === 'string');
}

/**
 * 函数：isTrainScheduleRecord
 * 输入：
 * - value: unknown
 * 输出：
 * - 返回值: value is TrainRecord
 */
function isTrainScheduleRecord(value: unknown): value is TrainRecord {
  return isRecord(value)
    && typeof value.id === 'string'
    && typeof value.name === 'string'
    && typeof value.network === 'string'
    && Array.isArray(value.stops)
    && value.stops.every(isTrainScheduleStop)
    && (value.highSpeed === undefined || typeof value.highSpeed === 'boolean' || typeof value.highSpeed === 'number');
}

/**
 * 函数：isTrainScheduleMap
 * 输入：
 * - value: unknown
 * 输出：
 * - 返回值: boolean
 */
function isTrainScheduleMap(value: unknown): boolean {
  return isRecord(value)
    && (value.metadata === undefined || isRecord(value.metadata))
    && Object.entries(value).every(([key, train]) => key === 'metadata' || isTrainScheduleRecord(train));
}

/**
 * 函数：readTrainScheduleMap
 * 输入：
 * - filePath: string
 * 输出：
 * - 返回值: TrainScheduleMap
 */
function readTrainScheduleMap(filePath: string): {
  trains: TrainScheduleMap;
  trainScheduleDate?: string;
  dataLastModified?: string;
} {
  const data = readJSON(filePath);
  if (!isTrainScheduleMap(data) || !isRecord(data)) {
    throw new Error(`${filePath} must contain a valid train schedule object.`);
  }

  const trainSchedule: TrainScheduleMap = {};
  for (const [trainId, train] of Object.entries(data)) {
    if (trainId === 'metadata') continue;
    if (!isTrainScheduleRecord(train)) {
      throw new Error(`${filePath} contains an invalid train record: ${trainId}.`);
    }
    if (!isValidTrainScheduleEntryKey(trainId, train.id)) {
      throw new Error(`${filePath} contains a train whose key does not match id: ${trainId}.`);
    }
    trainSchedule[trainId] = train;
  }
  const metadata = isRecord(data.metadata) ? data.metadata : {};
  const dataLastModified = typeof metadata.dataLastModified === 'string' && metadata.dataLastModified.trim()
    ? metadata.dataLastModified.trim()
    : undefined;
  return {
    trains: trainSchedule,
    ...(typeof metadata.trainScheduleDate === 'string' ? { trainScheduleDate: metadata.trainScheduleDate } : {}),
    ...(dataLastModified ? { dataLastModified } : {}),
  };
}

/**
 * 函数：createTaskMeta
 * 输入：
 * - trainId: string
 * - core: CoreRuntime
 * - validateRoute: 本次路线图按车型复用的连通性预检函数
 * 输出：
 * - 返回值: TrainTaskMeta
 * - 异常：停站不足、缺少图节点或相邻停站无共同弱连通分量时抛出错误。
 */
function createTaskMeta(trainId: string, core: CoreRuntime, validateRoute: RouteValidator): TrainTaskMeta {
  const train = getTrainByReference(core, trainId);
  const schedule = train?.stops;
  if (!schedule || schedule.length < 2) {
    throw new Error(`Train ${trainId} has fewer than two valid stops.`);
  }

  for (const stop of schedule) {
    if (!core.rail.stationsById.get(stop.stationId)?.nodes?.length) {
      throw new Error(`Train ${trainId} cannot be routed: station ${stop.station} (${stop.stationId}) has no rail graph nodes.`);
    }
  }

  const stopNodes = schedule.map((stop) => core.rail.stationsById.get(stop.stationId)!.nodes!);
  const disconnectedLeg = validateRoute(stopNodes, train?.highSpeed ?? false);
  if (disconnectedLeg !== null) {
    const first = schedule[disconnectedLeg]!;
    const second = schedule[disconnectedLeg + 1]!;
    throw new Error(`Train ${trainId} cannot be routed: ${first.station} (${first.stationId}) -> ${second.station} (${second.stationId}) have no shared ${train?.highSpeed ? 'high-speed' : 'local'} rail component.`);
  }

  const during = schedule[schedule.length - 1]!.arrive - schedule[0]!.leave;
  return { trainId, during };
}

/**
 * 函数：buildTaskQueue
 * 输入：
 * - core: CoreRuntime
 * 输出：
 * - 返回值: 可寻路车次队列及不能入队的车次原因。
 * - 异常：缺少全局 trains runtime 时中断；单车停站问题仅记录为失败。
 * 边界：只提前排除按车型禁行后无共同弱连通分量的区间；通过预检仍交由 A*。
 */
export function buildTaskQueue(core: CoreRuntime): TaskQueueBuildResult {
  const trains = core.trains;
  if (!trains) {
    throw new Error('data-process-4 requires trains runtime');
  }
  const validateRoute = createRouteValidator(core);
  const tasks: TrainTaskMeta[] = [];
  const failed: Record<string, string> = {};
  for (const trainId of trains.trainsMap.keys()) {
    try {
      tasks.push(createTaskMeta(trainId, core, validateRoute));
    } catch (error) {
      failed[trainId] = error instanceof Error ? error.message : String(error);
    }
  }
  return {
    taskQueue: tasks.sort((a, b) => b.during - a.during).map((item) => item.trainId),
    failed,
  };
}

/**
 * 函数：createRuntimeState
 * 输入：
 * - taskQueue: string[]
 * - workerCount: number
 * 输出：
 * - 返回值: WorkerRuntimeState
 */
function createRuntimeState(
  taskQueue: string[],
  workerCount: number,
  failed: Record<string, string> = {},
): WorkerRuntimeState {
  return {
    activeWorkers: workerCount,
    taskId: 0,
    taskQueue,
    result: {},
    failed,
    processing: new Array(workerCount).fill(''),
  };
}

/**
 * 函数：setProcessingWorkerCode
 * 输入：
 * - runtime: WorkerRuntimeState
 * - slotIndex: number
 * - code: string
 * 输出：
 * - 返回值: WorkerRuntimeState
 */
function setProcessingWorkerCode(
  runtime: WorkerRuntimeState,
  slotIndex: number,
  code: string
): WorkerRuntimeState {
  const processing = [...runtime.processing];
  processing[slotIndex] = code;
  return {
    ...runtime,
    processing,
  };
}

/**
 * 函数：decideNextDispatch
 * 输入：
 * - runtime: WorkerRuntimeState
 * - slotIndex: number
 * 输出：
 * - 返回值: DispatchDecision
 */
function decideNextDispatch(runtime: WorkerRuntimeState, slotIndex: number): DispatchDecision {
  if (runtime.taskId >= runtime.taskQueue.length) {
    const nextRuntime = setProcessingWorkerCode({
      ...runtime,
      activeWorkers: runtime.activeWorkers - 1,
    }, slotIndex, '-');
    return {
      runtime: nextRuntime,
      action: { type: 'terminate' },
    };
  }

  const trainId = runtime.taskQueue[runtime.taskId];
  if (!trainId) {
    return {
      runtime,
      action: { type: 'terminate' },
    };
  }
  const nextRuntime = setProcessingWorkerCode({
    ...runtime,
    taskId: runtime.taskId + 1,
  }, slotIndex, trainId);
  return {
    runtime: nextRuntime,
    action: { type: 'dispatch', trainId },
  };
}

/**
 * 功能：把一条成功的 worker 结果累积到当前运行状态。
 * 输入：运行状态和已验证的 worker 消息。
 * 输出：原运行状态。
 * 边界：调用方负责把失败车次记入 failed，不为其写入 route。
 * 副作用：就地更新本次运行私有的 result。
 */
function applyWorkerResult(
  runtime: WorkerRuntimeState,
  param: WorkerResultPayload
): WorkerRuntimeState {
  runtime.result[param.trainId] = param.result.shortestPaths;
  return runtime;
}

/**
 * 函数：buildRouteWorkerTaskPayload
 * 输入：
 * - trainId: string
 * - core: CoreRuntime
 * 输出：
 * - 返回值: RouteWorkerTaskPayload
 */
function buildRouteWorkerTaskPayload(trainId: string, core: CoreRuntime): RouteWorkerTaskPayload {
  const train = getTrainByReference(core, trainId);
  if (!train) {
    throw new Error(`Train not found: ${trainId}`);
  }
  const schedule = train.stops;
  const stopCoors = schedule.map((station) => core.rail.stationsById.get(station.stationId)?.nodes || []);
  return {
    trainId,
    schedule: schedule.map((stop) => ({ ...stop })),
    stopCoors: stopCoors.map((nodes) => [...nodes]),
    trainlevel: train.highSpeed ?? false,
  };
}

/**
 * 函数：isRecord
 * 输入：
 * - value: unknown
 * 输出：
 * - 返回值: value is Record<string, unknown>
 */
function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * 函数：formatProcessingLine
 * 输入：
 * - processing: string[]
 * 输出：
 * - 返回值: string
 */
export function formatProcessingLine(processing: string[]): string {
  return processing
    .map((code) => (code ? (code.split('/')[0] || '').padEnd(PROCESSING_FIELD_WIDTH) : ' '.repeat(PROCESSING_FIELD_WIDTH)))
    .join('');
}

/**
 * 功能：创建本次 worker 运行独立的进度输出器，避免每个车次都刷新终端或日志。
 * 输入：无；读取 stdout 是否为终端。
 * 输出：接收运行状态的输出函数；终端最多每 250ms 刷新，重定向最多每 5s 输出。
 * 边界：第一次与全部完成时始终输出；重定向只写纯文本，不使用光标控制序列。
 * 副作用：返回函数写 stdout；节流状态仅保留在本次运行闭包中。
 */
function createProgressRenderer(): (runtime: WorkerRuntimeState) => void {
  const isTerminal = process.stdout.isTTY === true;
  const intervalMs = isTerminal ? 250 : 5000;
  let lastRenderedAt = -Infinity;
  return (runtime) => {
    const now = performance.now();
    if (runtime.activeWorkers > 0 && now - lastRenderedAt < intervalMs) return;
    lastRenderedAt = now;
    const doneCount = Math.max(runtime.taskId - runtime.activeWorkers, 0);
    const percent = runtime.taskQueue.length === 0
      ? '100.00'
      : ((doneCount / runtime.taskQueue.length) * 100).toFixed(2);
    const progressLine = `Progress: ${percent}% (${doneCount}/${runtime.taskQueue.length})`;
    process.stdout.write(isTerminal
      ? `\x1b[2A\x1b[2K\r${progressLine}\n\x1b[2K\r${formatProcessingLine(runtime.processing)}\n`
      : `${progressLine}\n`);
  };
}

/**
 * 函数：startWorkers
 * 功能：
 * - 启动固定数量 worker，逐车分配任务并等待全部完成。
 * 副作用：
 * - 创建 `Worker` 线程实例。
 * - 为每条任务设置超时；单车失败时记录并继续，超时或崩溃时替换该 worker。
 * - 输出终端进度。
 * 输入：
 * - workerCount: number
 * - routeInitPayload: ReturnType<typeof createRouteWorkerInitPayload>
 * - runtimeRef: WorkerRuntimeRef
 * - core: CoreRuntime
 * - timeoutMs: number
 * - workerFactory: () => Worker
 * 输出：
 * - 返回值: Promise<void>
 * - 异常：worker 初始化失败、协议错误或无法创建 worker 时拒绝。
 */
export function startWorkers(
  workerCount: number,
  routeInitPayload: ReturnType<typeof createRouteWorkerInitPayload>,
  runtimeRef: WorkerRuntimeRef,
  core: CoreRuntime,
  timeoutMs: number = ROUTE_TASK_TIMEOUT_MS,
  workerFactory: () => Worker = () => new Worker(new URL('../workers/worker-entry.mjs', import.meta.url)),
): Promise<void> {
  if (!Number.isInteger(workerCount) || workerCount < 1) {
    return Promise.reject(new Error('workerCount must be a positive integer.'));
  }
  if (runtimeRef.current.taskQueue.length === 0) {
    runtimeRef.current.activeWorkers = 0;
    return Promise.resolve();
  }
  return new Promise((resolve, reject) => {
    const renderProgress = createProgressRenderer();
    const workers = new Set<Worker>();
    const timeouts: Array<ReturnType<typeof setTimeout> | undefined> = new Array(workerCount);
    let settled = false;

    const clearSlotTimeout = (slotIndex: number): void => {
      clearTimeout(timeouts[slotIndex]);
      timeouts[slotIndex] = undefined;
    };

    const fail = (error: Error): void => {
      if (settled) return;
      settled = true;
      for (const timeout of timeouts) clearTimeout(timeout);
      for (const worker of workers) void worker.terminate();
      reject(error);
    };

    const skipTrain = (trainId: string, reason: string): void => {
      runtimeRef.current.failed[trainId] = reason;
      delete runtimeRef.current.result[trainId];
    };

    function spawnWorker(slotIndex: number): void {
      if (settled) return;
      let worker: Worker;
      try {
        worker = workerFactory();
      } catch (error) {
        fail(error instanceof Error ? error : new Error(String(error)));
        return;
      }
      workers.add(worker);
      let retired = false;
      let ready = false;

      function retire(): void {
        retired = true;
        clearSlotTimeout(slotIndex);
        workers.delete(worker);
        void worker.terminate();
      }

      function recover(reason: string): void {
        if (settled || retired) return;
        const trainId = runtimeRef.current.processing[slotIndex];
        if (!ready || !trainId || trainId === '-') {
          fail(new Error(`Worker ${slotIndex} failed outside a train task: ${reason}`));
          return;
        }
        skipTrain(trainId, reason);
        retire();
        spawnWorker(slotIndex);
      }

      function dispatch(): void {
        if (settled || retired) return;
        try {
          while (true) {
            const decision = decideNextDispatch(runtimeRef.current, slotIndex);
            runtimeRef.current = decision.runtime;
            if (decision.action.type === 'terminate') {
              retire();
              renderProgress(runtimeRef.current);
              if (runtimeRef.current.activeWorkers === 0) {
                settled = true;
                resolve();
              }
              return;
            }
            const trainId = decision.action.trainId;
            let task: RouteWorkerTaskPayload;
            try {
              task = buildRouteWorkerTaskPayload(trainId, core);
            } catch (error) {
              skipTrain(trainId, error instanceof Error ? error.message : String(error));
              continue;
            }
            worker.postMessage(task);
            timeouts[slotIndex] = setTimeout(() => {
              recover(`Route calculation timed out after ${timeoutMs} ms for train ${trainId} (worker ${slotIndex}).`);
            }, timeoutMs);
            renderProgress(runtimeRef.current);
            return;
          }
        } catch (error) {
          fail(error instanceof Error ? error : new Error(String(error)));
        }
      }

      worker.on('message', (param: unknown) => {
        if (settled || retired) return;
        if (!ready) {
          if (!isRouteWorkerReady(param)) {
            fail(new Error(`Worker ${slotIndex} returned an invalid initialization response.`));
            return;
          }
          ready = true;
          clearSlotTimeout(slotIndex);
          dispatch();
          return;
        }
        clearSlotTimeout(slotIndex);
        const trainId = runtimeRef.current.processing[slotIndex];
        if (!isWorkerResultPayload(param) || param.trainId !== trainId) {
          fail(new Error(`Worker ${slotIndex} returned an invalid result for train ${trainId}.`));
          return;
        }
        if (param.result.err || !param.result.shortestPaths) {
          skipTrain(trainId, String(param.result.err ?? 'missing route result'));
        } else {
          runtimeRef.current = applyWorkerResult(runtimeRef.current, param);
        }
        dispatch();
      });
      worker.on('error', (error) => recover(`Worker ${slotIndex} failed: ${error.message}`));
      worker.on('exit', (code) => recover(`Worker ${slotIndex} exited unexpectedly with code ${code}.`));
      timeouts[slotIndex] = setTimeout(() => {
        fail(new Error(`Worker ${slotIndex} initialization timed out after ${timeoutMs} ms.`));
      }, timeoutMs);
      try {
        worker.postMessage({ ...routeInitPayload, requestReady: true });
      } catch (error) {
        fail(error instanceof Error ? error : new Error(String(error)));
      }
    }

    if (process.stdout.isTTY) process.stdout.write('\n\n');
    for (let i = 0; i < workerCount && !settled; i++) {
      spawnWorker(i);
    }
  });
}

/**
 * 功能：合并全部车次的路线结果。
 * 输入：原始车次表、按车次 ID 保存的路线结果。
 * 输出：仅保留有有效路线的车次的新时刻表。
 * 边界：缺少路线的车次会从输出中省略，原始输入不变。
 * 副作用：无，不修改输入时刻表或路线对象。
 */
export function buildRoutedTrainSchedule(
  trainsData: TrainScheduleMap,
  routeResult: RouteResultMap,
): TrainScheduleMap {
  const nextData: TrainScheduleMap = {};
  for (const [trainId, train] of Object.entries(trainsData)) {
    const route = routeResult[trainId];
    if (!route) continue;
    nextData[trainId] = { ...train, route };
  }
  return nextData;
}

export interface ScheduleRoutingLayer {
  trainsData: TrainScheduleMap;
  entryKeyByCanonicalId: Map<string, string>;
}

/**
 * 功能：将含多日变体键（如 `CR:G13#2`）的时刻表拆分为若干规范 ID 无冲突的分层，便于复用单日核心寻路流程。
 * 输入：原始车次表。
 * 输出：每一层内字典键与 `train.id` 一致的分层列表，附带 canonicalId -> 原始 entryKey 映射。
 */
export function splitScheduleIntoRoutingLayers(trainsData: TrainScheduleMap): ScheduleRoutingLayer[] {
  const layers: ScheduleRoutingLayer[] = [];
  for (const [entryKey, train] of Object.entries(trainsData)) {
    const canonicalId = train.id;
    let targetLayer = layers.find((layer) => !layer.entryKeyByCanonicalId.has(canonicalId));
    if (!targetLayer) {
      targetLayer = {
        trainsData: {},
        entryKeyByCanonicalId: new Map(),
      };
      layers.push(targetLayer);
    }
    targetLayer.trainsData[canonicalId] = train;
    targetLayer.entryKeyByCanonicalId.set(canonicalId, entryKey);
  }
  return layers;
}

/**
 * 函数：runDataProcess4
 * 功能：
 * - 为所有车次（含跨日期的不同停站变体）并发计算 route，并写出补充 route 后的 `trains-1.json`。
 * 副作用：
 * - 读取 local/projects 下的 `data-process-4.json` 与 `trains-0.json`。
 * - 创建 worker_threads 子线程并持续输出进度。
 * - 写出 `${PROJECTS_DIRECTORY}/<projectname>/trains-1.json`。
 * 输入：
 * - projectName: string
 * 输出：
 * - 返回值: Promise<void>
 */
async function runDataProcess4(projectName: string): Promise<void> {
  console.log('\n\n>>> data-process-4.ts');
  const { trains: trainsData, trainScheduleDate, dataLastModified } = readTrainScheduleMap(`${PROJECTS_DIRECTORY}/${projectName}/trains-0.json`);
  const core = await loadCoreFromDownloads(projectName, {
    osmFile: 'data-process-4.json',
    withTrains: false,
  });
  const routeInitPayload = createRouteWorkerInitPayload(core);
  const layers = splitScheduleIntoRoutingLayers(trainsData);
  const allResults: RouteResultMap = {};
  const allFailed: Record<string, string> = {};

  for (let layerIndex = 0; layerIndex < layers.length; layerIndex++) {
    const layer = layers[layerIndex]!;
    if (layers.length > 1) {
      console.log(`开始寻路分层 ${layerIndex + 1}/${layers.length}（${Object.keys(layer.trainsData).length} 个车次方案）...`);
    }
    const layerSchedule = trainScheduleDate
      ? withTrainScheduleMetadata(layer.trainsData, trainScheduleDate)
      : layer.trainsData;
    await replaceTrainsAsync(core, layerSchedule);

    const { taskQueue, failed } = buildTaskQueue(core);
    const runtimeRef = {
      current: createRuntimeState(taskQueue, WORKER_COUNT, failed),
    };

    if (taskQueue.length > 0) {
      await startWorkers(WORKER_COUNT, routeInitPayload, runtimeRef, core);
    }

    for (const [canonicalId, entryKey] of layer.entryKeyByCanonicalId.entries()) {
      if (runtimeRef.current.result[canonicalId]) {
        allResults[entryKey] = runtimeRef.current.result[canonicalId];
      } else if (runtimeRef.current.failed[canonicalId]) {
        allFailed[entryKey] = runtimeRef.current.failed[canonicalId];
      } else {
        allFailed[entryKey] = '车次未进入可寻路任务或未获得有效路径';
      }
    }
  }

  console.log('Route calculation completed.');

  const failedTrains = Object.entries(allFailed);
  if (failedTrains.length > 0) {
    console.warn(`已跳过 ${failedTrains.length} 个寻路失败的车次：`);
    for (const [trainId, reason] of failedTrains) console.warn(`  - ${trainId}: ${reason}`);
  }
  const routedTrains = buildRoutedTrainSchedule(trainsData, allResults);
  const outputData = withTrainScheduleMetadata(routedTrains, trainScheduleDate, dataLastModified);
  writeJSON(`${PROJECTS_DIRECTORY}/${projectName}/trains-1.json`, outputData);
  console.log(`车次路径结果：成功 ${Object.keys(routedTrains).length}，跳过 ${failedTrains.length}。`);
}

function isMainModule(): boolean {
  return process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;
}

if (isMainModule()) {
  await runDataProcess4(parseProjectName());
}
