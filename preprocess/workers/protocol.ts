/** 路径 worker 的唯一消息契约；主线程与 worker 共用类型及边界校验。 */
import type { PreparedRouteRuntime } from '../../core/routing.ts';
import type { Coord2D, NodeId, RoutePathItem, ShortestPathResult, TrainStop } from '../../core/index.ts';

export type RouteWorkerInitPayload = PreparedRouteRuntime['rail'] & {
  adjacencyList: PreparedRouteRuntime['route']['adjacencyList'];
  requestReady?: boolean;
};
export interface RouteWorkerTaskPayload {
  trainId: string;
  schedule: TrainStop[];
  stopCoors: NodeId[][];
  trainlevel: 0 | 1 | boolean;
}
export interface RouteWorkerResult {
  err: string | null;
  shortestPaths?: ShortestPathResult | null;
}
export interface WorkerResultPayload {
  trainId: string;
  result: RouteWorkerResult;
}

/** 普通对象守卫；数组与 null 不进入消息记录分支，无副作用。 */
function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
/** 有限数值守卫；NaN 与 Infinity 不进入图或时间字段，无副作用。 */
function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}
/** 二维坐标守卫；仅检查搜索所需的两个坐标，无副作用。 */
function isCoord2D(value: unknown): value is Coord2D {
  return Array.isArray(value) && value.length >= 2 && isFiniteNumber(value[0]) && isFiniteNumber(value[1]);
}
/** 节点组守卫；空组仍由主线程/寻路算法处理，无副作用。 */
function isNodeIdGroup(value: unknown): value is NodeId[] {
  return Array.isArray(value) && value.every(isFiniteNumber);
}
/** 停站守卫；仅接收已标准化的 ID、展示名和分钟数，无副作用。 */
function isTrainStop(value: unknown): value is TrainStop {
  return isRecord(value) && typeof value.station === 'string' && typeof value.stationId === 'string'
    && isFiniteNumber(value.arrive) && isFiniteNumber(value.leave);
}
/** 路径项守卫；每项由有限数值 ID 与方向组成，无副作用。 */
function isRoutePathItem(value: unknown): value is RoutePathItem {
  return Array.isArray(value) && value.length === 2 && value.every(isFiniteNumber);
}
/** 路径结果守卫；异常数值不进入结果表，无副作用。 */
function isShortestPathResult(value: unknown): value is ShortestPathResult {
  return isRecord(value) && Array.isArray(value.paths)
    && value.paths.every((path) => Array.isArray(path) && path.every(isRoutePathItem))
    && Array.isArray(value.dists) && value.dists.every(isFiniteNumber)
    && (value.score === undefined || isFiniteNumber(value.score));
}
/** 初始化消息守卫；结构化克隆保留 Map，拒绝无效坐标，无副作用。 */
export function isRouteWorkerInitPayload(value: unknown): value is RouteWorkerInitPayload {
  return isRecord(value) && Array.isArray(value.nodesArray) && value.nodesArray.every(isCoord2D)
    && value.waysMap instanceof Map && value.stationNodes instanceof Map && value.adjacencyList instanceof Map
    && (value.requestReady === undefined || typeof value.requestReady === 'boolean');
}
/** 任务消息守卫；停站与节点组必须一一对应，无副作用。 */
export function isRouteWorkerTaskPayload(value: unknown): value is RouteWorkerTaskPayload {
  return isRecord(value) && typeof value.trainId === 'string' && Array.isArray(value.schedule)
    && value.schedule.every(isTrainStop) && Array.isArray(value.stopCoors) && value.stopCoors.every(isNodeIdGroup)
    && value.schedule.length === value.stopCoors.length
    && (typeof value.trainlevel === 'boolean' || value.trainlevel === 0 || value.trainlevel === 1);
}
/** ready 消息守卫；用于区分初始化完成与车次结果，无副作用。 */
export function isRouteWorkerReady(value: unknown): value is { type: 'ready' } {
  return isRecord(value) && value.type === 'ready';
}
/** 结果消息守卫；err 为显式字符串或 null，无副作用。 */
export function isWorkerResultPayload(value: unknown): value is WorkerResultPayload {
  if (!isRecord(value) || typeof value.trainId !== 'string' || !isRecord(value.result)) return false;
  const { err, shortestPaths } = value.result;
  return (err === null || typeof err === 'string')
    && (shortestPaths === undefined || shortestPaths === null || isShortestPathResult(shortestPaths));
}
/** 从无效任务中读取可报告的车次 ID；缺失时返回空串，无副作用。 */
export function readWorkerTaskCode(value: unknown): string {
  return isRecord(value) && typeof value.trainId === 'string' ? value.trainId : '';
}
