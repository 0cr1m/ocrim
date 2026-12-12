/** 列车发布字典复用完全相同的站间 packed 路径和原始距离；运行时路径保持独立。 */
import { finishSteps } from '../internal/cooperative.ts';
import {
  TRAIN_ROUTE_PATH_ENCODING, decodeTrainRoutePaths, getTrainRouteEncoding, collectTrainRoutePathDirections,
} from './trainRouteEncoding.ts';

import type { TrainRouteEncoding, TrainRoutePathTuple } from './trainRouteEncoding.ts';

export const TRAIN_ROUTE_SEGMENT_ENCODING = 'path-distance-dictionary-v1';
export type PublishedTrainRouteSegment = [number[], number];
export type DecodedTrainRoute = { paths: TrainRoutePathTuple[][]; dists: number[] };
/** 已校验的路径输入；字典以只读引用显式传递，不拥有或修改调用方数据。 */
export interface TrainRouteData {
  readonly pathEncoding: TrainRouteEncoding;
  readonly segments: readonly (readonly [readonly number[], number])[] | null;
}

/** 判断协议对象；输入任意值，输出类型判定，无副作用，数组/null 返回 false。 */
function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** 校验距离；输入未知值及上下文，输出类型收窄，无副作用，非有限/负数抛错。 */
function assertDistance(value: unknown, contextLabel: string): asserts value is number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    throw new Error(`${contextLabel} 距离必须是非负有限数值`);
  }
}

/** 校验 packed 项；输入未知值及上下文，输出类型收窄，无副作用，非安全整数/负数抛错。 */
function isPackedItem(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function assertPackedItem(value: unknown, contextLabel: string): asserts value is number {
  if (!isPackedItem(value)) {
    throw new Error(`${contextLabel} packed 路径条目必须是非负安全整数`);
  }
}

/**
 * 功能：读取并一次校验站间字典，保留原 packed 数组供标量扫描和最终元组直接构造。
 * 输入：数据根对象与路径编码；输出：缺省时 null，否则原字典数组。
 * 副作用：无；未知标记、未声明字典、编码组合冲突或任一表项无效时抛错。
 */
function* readSegmentDictionarySteps(dataRoot: Record<string, unknown>, pathEncoding: string): Generator<void, PublishedTrainRouteSegment[] | null> {
  let processed = 0;
  const metadata = dataRoot.metadata as Record<string, unknown> | undefined;
  const encoding = metadata?.routeSegmentEncoding;
  if (encoding === undefined) {
    if (Object.hasOwn(dataRoot, 'routeSegments')) throw new Error('列车站间字典必须声明 routeSegmentEncoding');
    return null;
  }
  if (encoding !== TRAIN_ROUTE_SEGMENT_ENCODING) throw new Error(`未知列车站间路径编码: ${String(encoding)}`);
  if (pathEncoding !== TRAIN_ROUTE_PATH_ENCODING) throw new Error('列车站间字典必须使用 id-kind-v1 路径编码');
  const segments = dataRoot.routeSegments;
  if (!Array.isArray(segments)) throw new Error('列车站间字典 routeSegments 必须是数组');
  for (let index = 0; index < segments.length; index++) {
    const segment = segments[index];
    const contextLabel = `列车站间字典第 ${index + 1} 项`;
    if (!Array.isArray(segment) || segment.length !== 2 || !Array.isArray(segment[0])) {
      throw new Error(`${contextLabel} 必须是 [packed 路径, 距离]`);
    }
    const path = segment[0];
    for (let itemIndex = 0; itemIndex < path.length; itemIndex++) {
      // 有效条目不构造错误上下文；大型字典的校验规则和失败消息保持一致。
      if (!isPackedItem(path[itemIndex])) assertPackedItem(path[itemIndex], `${contextLabel} 第 ${itemIndex + 1} 个`);
      if (++processed % 2048 === 0) yield;
    }
    assertDistance(segment[1], contextLabel);
  }
  return segments as PublishedTrainRouteSegment[];
}

/** 校验 route 对象；输入未知值/上下文，输出对象记录，无副作用，无效形状抛错。 */
function readRoute(route: unknown, contextLabel: string): Record<string, unknown> {
  if (!isRecord(route)) throw new Error(`${contextLabel} route 必须是对象`);
  return route;
}

/**
 * 功能：校验字典路线的引用列表，保留原列表且不创建路径副本。
 * 输入：route、字典大小及错误上下文；输出：引用数组。
 * 副作用：无；显式 dists、稀疏数组、负数/非安全整数或越界引用抛错。
 */
function readReferences(route: Record<string, unknown>, segmentCount: number, contextLabel: string): number[] {
  if (Object.hasOwn(route, 'dists')) throw new Error(`${contextLabel} 字典路线不能包含 dists`);
  const references = route.paths;
  if (!Array.isArray(references)) throw new Error(`${contextLabel} 字典路线 paths 必须是引用数组`);
  for (let index = 0; index < references.length; index++) {
    const reference = references[index];
    if (typeof reference !== 'number' || !Number.isSafeInteger(reference) || reference < 0 || reference >= segmentCount) {
      throw new Error(`${contextLabel} 第 ${index + 1} 个站间引用必须是字典内的非负安全整数`);
    }
  }
  return references as number[];
}

/** 一次校验数据编码与站间字典，返回无方法的只读描述；不复制整张字典。 */
export function prepareTrainRoutes(dataRoot: unknown): TrainRouteData {
  return finishSteps(prepareTrainRoutesSteps(dataRoot));
}

/** 内部协作式字典校验；同步和异步规范化共用规则。 */
export function* prepareTrainRoutesSteps(dataRoot: unknown): Generator<void, TrainRouteData> {
  const pathEncoding = getTrainRouteEncoding(dataRoot);
  const segments = yield* readSegmentDictionarySteps(dataRoot as Record<string, unknown>, pathEncoding);
  return Object.freeze({ pathEncoding, segments });
}

/** 显式读取 route 与已校验数据，生成独立路径和距离；不修改输入。 */
export function decodeTrainRoute<Route extends object>(
  route: Route, data: TrainRouteData, contextLabel = '列车路径',
): Omit<Route, 'paths' | 'dists'> & DecodedTrainRoute {
  const { pathEncoding, segments } = data;
  const rawRoute = readRoute(route, contextLabel);
  if (!segments) {
    const paths = decodeTrainRoutePaths(rawRoute.paths, pathEncoding, contextLabel);
    if (!Array.isArray(rawRoute.dists)) throw new Error(`${contextLabel} dists 必须是数组`);
    const dists = new Array<number>(rawRoute.dists.length);
    for (let index = 0; index < dists.length; index++) {
      const distance = rawRoute.dists[index];
      assertDistance(distance, `${contextLabel} 第 ${index + 1} 项`);
      dists[index] = distance;
    }
    return { ...rawRoute, paths, dists } as Omit<Route, 'paths' | 'dists'> & DecodedTrainRoute;
  }
  const references = readReferences(rawRoute, segments.length, contextLabel);
  const paths = new Array<TrainRoutePathTuple[]>(references.length);
  const dists = new Array<number>(references.length);
  for (let index = 0; index < references.length; index++) {
    const [packedPath, distance] = segments[references[index]!]!;
    const path = new Array<TrainRoutePathTuple>(packedPath.length);
    for (let itemIndex = 0; itemIndex < packedPath.length; itemIndex++) {
      const item = packedPath[itemIndex]!;
      path[itemIndex] = [Math.floor(item / 4), item % 4];
    }
    paths[index] = path;
    dists[index] = distance;
  }
  // 恢复发布路线的 paths/dists 相邻顺序，避免现有规范化结果的对象字段顺序发生变化。
  const { paths: _references, ...otherFields } = rawRoute;
  return { paths, dists, ...otherFields } as Omit<Route, 'paths' | 'dists'> & DecodedTrainRoute;
}

/** 直接读取 route 与字典，返回独立的去重线路方向集合；无回调或输入修改。 */
export function collectTrainRouteDirections(
  route: unknown, data: TrainRouteData, wayCount: number, contextLabel = '列车路径',
): Set<number> {
  const { pathEncoding, segments } = data;
  const rawRoute = readRoute(route, contextLabel);
  if (!segments) {
    const label = pathEncoding === TRAIN_ROUTE_PATH_ENCODING ? `${contextLabel} 的 packed 路径` : contextLabel;
    return collectTrainRoutePathDirections(rawRoute.paths, pathEncoding, wayCount, label);
  }
  const references = readReferences(rawRoute, segments.length, contextLabel);
  const directions = new Set<number>();
  for (const reference of references) {
    for (const item of segments[reference]![0]) {
      const id = Math.floor(item / 4);
      const kind = item % 4;
      if (id < wayCount && kind < 2) directions.add(id * 2 + kind);
    }
  }
  return directions;
}

/**
 * 功能：把 packed 发布时刻表转换为共享 [路径, 原始距离] 的站间字典。
 * 输入：id-kind-v1 根对象；输出：新根对象/metadata/车次 route/字典数组，其他字段保持原值。
 * 副作用：无；按车次/站间首次出现顺序分配引用，空路径与不同距离分别保留。
 * 边界与异常：已含字典、非法 packed 项、无效距离或 paths/dists 数量不等时抛错，不修改输入。
 */
export function encodeTrainRouteSegmentDictionary(packedRoot: unknown): Record<string, unknown> {
  const encoding = getTrainRouteEncoding(packedRoot);
  if (encoding !== TRAIN_ROUTE_PATH_ENCODING) throw new Error('列车站间字典编码输入必须使用 id-kind-v1');
  const root = packedRoot as Record<string, unknown>;
  const metadata = root.metadata as Record<string, unknown>;
  if (metadata.routeSegmentEncoding !== undefined || Object.hasOwn(root, 'routeSegments')) {
    throw new Error('列车站间字典编码输入不能已包含站间字典');
  }
  const segments: PublishedTrainRouteSegment[] = [];
  const referenceByKey = new Map<string, number>();
  const output: Record<string, unknown> = {
    ...root,
    metadata: { ...metadata, routeSegmentEncoding: TRAIN_ROUTE_SEGMENT_ENCODING },
    routeSegments: segments,
  };
  for (const [trainId, train] of Object.entries(root)) {
    if (trainId === 'metadata' || trainId === 'stationPinyinByName' || trainId === 'serviceCalendar') continue;
    if (!isRecord(train) || !Object.hasOwn(train, 'route') || train.route === null || train.route === undefined) continue;
    const route = readRoute(train.route, `车次 ${trainId}`);
    const paths = route.paths;
    const dists = route.dists;
    if (!Array.isArray(paths) || !Array.isArray(dists) || paths.length !== dists.length) {
      throw new Error(`车次 ${trainId} 的 paths/dists 必须是长度相同的数组`);
    }
    const references = new Array<number>(paths.length);
    for (let index = 0; index < paths.length; index++) {
      const path = paths[index];
      if (!Array.isArray(path)) throw new Error(`车次 ${trainId} 第 ${index + 1} 个 packed 路径必须是数组`);
      for (let itemIndex = 0; itemIndex < path.length; itemIndex++) {
        assertPackedItem(path[itemIndex], `车次 ${trainId} 第 ${index + 1} 个路径第 ${itemIndex + 1} 项`);
      }
      const distance = dists[index];
      assertDistance(distance, `车次 ${trainId} 第 ${index + 1} 项`);
      const key = `${JSON.stringify(path)}:${Object.is(distance, -0) ? '-0' : String(distance)}`;
      let reference = referenceByKey.get(key);
      if (reference === undefined) {
        reference = segments.length;
        referenceByKey.set(key, reference);
        segments.push([[...path] as number[], distance]);
      }
      references[index] = reference;
    }
    const { dists: _dists, ...otherRouteFields } = route;
    output[trainId] = { ...train, route: { ...otherRouteFields, paths: references } };
  }
  return output;
}
