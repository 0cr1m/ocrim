/** 发布路径把线路/节点 ID 和 0..3 标记合并为 id * 4 + kind。 */
export const TRAIN_ROUTE_PATH_ENCODING = 'id-kind-v1';

export type TrainRouteEncoding = 'tuple' | typeof TRAIN_ROUTE_PATH_ENCODING;
export type TrainRoutePathTuple = [number, number];
export type PublishedTrainRoutePaths = Array<Array<TrainRoutePathTuple | number>>;

/** 判断协议对象；数组、null 和原始值均不是对象记录，无副作用。 */
function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * 功能：校验单个未编码路径元组，供编码和解码复用。
 * 输入：未知路径项及错误定位上下文；输出：收窄后的非负安全 ID 和 0..3 标记。
 * 副作用：无；形状、ID 或标记无效时抛错，不修改输入。
 */
function assertRoutePathTuple(
  item: unknown,
  contextLabel: string,
  pathIndex: number,
  itemIndex: number,
): asserts item is TrainRoutePathTuple {
  if (!Array.isArray(item) || item.length !== 2
    || !Number.isSafeInteger(item[0]) || item[0] < 0
    || !Number.isInteger(item[1]) || item[1] < 0 || item[1] > 3) {
    throw new Error(`${contextLabel} 第 ${pathIndex + 1} 个路径第 ${itemIndex + 1} 项必须是非负安全 ID 和 0..3 标记的元组`);
  }
}

/**
 * 功能：读取发布列车根对象的路径编码标记。
 * 输入：包含可选 metadata.routePathEncoding 的数据根对象；输出：tuple 或 id-kind-v1。
 * 副作用：无；未编码数据使用元组，根节点/metadata 无效或未知标记时抛错。
 */
export function getTrainRouteEncoding(dataRoot: unknown): TrainRouteEncoding {
  if (!isRecord(dataRoot)) throw new Error('列车数据根节点必须是对象');
  const metadata = dataRoot.metadata;
  if (metadata === undefined) return 'tuple';
  if (!isRecord(metadata)) throw new Error('列车数据 metadata 必须是对象');
  const encoding = metadata.routePathEncoding;
  if (encoding === undefined) return 'tuple';
  if (encoding === TRAIN_ROUTE_PATH_ENCODING) return encoding;
  throw new Error(`未知列车路径编码: ${String(encoding)}`);
}

/**
 * 功能：将独立路径元组编码为扁平整数项，路径分组保持原顺序。
 * 输入：只读 [id, kind] 路径；输出：新建的整数路径数组，空路径保持为空。
 * 副作用：无；元组无效或 id * 4 + kind 超过安全整数范围时抛错。
 */
export function encodeTrainRoutePaths(
  paths: ReadonlyArray<ReadonlyArray<readonly [number, number]>>,
): number[][] {
  if (!Array.isArray(paths)) throw new Error('列车路径必须是数组');
  const output = new Array<number[]>(paths.length);
  for (let pathIndex = 0; pathIndex < paths.length; pathIndex++) {
    const path = paths[pathIndex];
    if (!Array.isArray(path)) throw new Error(`列车路径第 ${pathIndex + 1} 个路径必须是数组`);
    const encodedPath = new Array<number>(path.length);
    for (let itemIndex = 0; itemIndex < path.length; itemIndex++) {
      const item = path[itemIndex];
      assertRoutePathTuple(item, '列车路径', pathIndex, itemIndex);
      const encoded = item[0] * 4 + item[1];
      if (!Number.isSafeInteger(encoded)) {
        throw new Error(`列车路径第 ${pathIndex + 1} 个路径第 ${itemIndex + 1} 项编码超过安全整数范围`);
      }
      encodedPath[itemIndex] = encoded;
    }
    output[pathIndex] = encodedPath;
  }
  return output;
}

/**
 * 功能：按声明的发布编码创建独立的运行时 [id, kind] 路径。
 * 输入：未知路径数组、根对象编码和可选车次错误上下文；输出：独立元组数组。
 * 副作用：无；缺省格式仅接受元组，id-kind-v1 仅接受非负安全整数。
 * 边界与异常：保留空路径和 0..3 标记；未知编码或任意无效项抛错，不修改输入。
 */
export function decodeTrainRoutePaths(
  paths: unknown,
  encoding: TrainRouteEncoding,
  contextLabel = '列车路径',
): TrainRoutePathTuple[][] {
  if (encoding !== 'tuple' && encoding !== TRAIN_ROUTE_PATH_ENCODING) {
    throw new Error(`未知列车路径编码: ${String(encoding)}`);
  }
  if (!Array.isArray(paths)) throw new Error(`${contextLabel} 路径必须是数组`);
  const output = new Array<TrainRoutePathTuple[]>(paths.length);
  for (let pathIndex = 0; pathIndex < paths.length; pathIndex++) {
    const path = paths[pathIndex];
    if (!Array.isArray(path)) throw new Error(`${contextLabel} 第 ${pathIndex + 1} 个路径必须是数组`);
    const decodedPath = new Array<TrainRoutePathTuple>(path.length);
    for (let itemIndex = 0; itemIndex < path.length; itemIndex++) {
      const item = path[itemIndex];
      if (encoding === 'tuple') {
        assertRoutePathTuple(item, contextLabel, pathIndex, itemIndex);
        decodedPath[itemIndex] = [item[0], item[1]];
      } else {
        if (typeof item !== 'number' || !Number.isSafeInteger(item) || item < 0) {
          throw new Error(`${contextLabel} 第 ${pathIndex + 1} 个路径第 ${itemIndex + 1} 项必须是非负安全整数`);
        }
        decodedPath[itemIndex] = [Math.floor(item / 4), item % 4];
      }
    }
    output[pathIndex] = decodedPath;
  }
  return output;
}

/**
 * 功能：直接读取元组或 packed 路径，返回去重的线路方向键（wayId * 2 + kind）。
 * 输入：路径、编码、线路数量和错误上下文；输出：本次调用独立的 Set。
 * 副作用：无；跳过 kind 2/3 的站点和超出线路范围的 ID，不展开路径数组。
 * 边界与异常：非法路径、条目或编码抛错，空路径返回空集合。
 */
export function collectTrainRoutePathDirections(
  paths: unknown,
  encoding: TrainRouteEncoding,
  wayCount: number,
  contextLabel = '列车路径',
): Set<number> {
  if (encoding !== 'tuple' && encoding !== TRAIN_ROUTE_PATH_ENCODING) {
    throw new Error(`未知列车路径编码: ${String(encoding)}`);
  }
  if (!Array.isArray(paths)) throw new Error(`${contextLabel} 路径必须是数组`);
  const directions = new Set<number>();
  for (let pathIndex = 0; pathIndex < paths.length; pathIndex++) {
    const path = paths[pathIndex];
    if (!Array.isArray(path)) throw new Error(`${contextLabel} 第 ${pathIndex + 1} 个路径必须是数组`);
    for (let itemIndex = 0; itemIndex < path.length; itemIndex++) {
      const item = path[itemIndex];
      if (encoding === 'tuple') {
        assertRoutePathTuple(item, contextLabel, pathIndex, itemIndex);
        if (item[0] < wayCount && item[1] < 2) directions.add(item[0] * 2 + item[1]);
      } else {
        if (typeof item !== 'number' || !Number.isSafeInteger(item) || item < 0) {
          throw new Error(`${contextLabel} 第 ${pathIndex + 1} 个路径第 ${itemIndex + 1} 项必须是非负安全整数`);
        }
        const id = Math.floor(item / 4);
        const kind = item % 4;
        if (id < wayCount && kind < 2) directions.add(id * 2 + kind);
      }
    }
  }
  return directions;
}
