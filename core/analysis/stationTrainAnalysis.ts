/** 单站车次方向与直达范围分析；不包含筛选按钮、表格或地图展示状态。 */
import type { MWay, RoutePathItem, TrainRecord, TrainStop } from '../contracts.ts';

export type StationDirectionKey =
  | 'east' | 'north-east' | 'north' | 'north-west'
  | 'west' | 'south-west' | 'south' | 'south-east'
  | 'reversing' | 'unknown';

/** 精确定位本次停站；同一车次重复经过同一站时由到发分钟区分。 */
export interface StationTrainVisit {
  readonly train: Pick<TrainRecord, 'stops' | 'route'>;
  readonly at?: string;
  readonly matchedStationIds?: readonly string[];
  readonly matchedStationIdGroups?: readonly (readonly string[])[];
  readonly leave: number;
  readonly arrive: number;
}

export interface StationTrainDirection {
  key: StationDirectionKey;
  /** 以正东为 0°、逆时针递增；无方向和换向均为 null。 */
  angle: number | null;
}

const STATION_DIRECTION_CLUSTER_TOLERANCE_DEGREES = 5;
const STATION_DIRECTION_KEYS: readonly StationDirectionKey[] = [
  'east', 'north-east', 'north', 'north-west', 'west', 'south-west', 'south', 'south-east',
];

/**
 * 功能：定位一条单站查询结果在列车停站序列中的实际停站下标。
 * 输入：包含匹配车站 ID 与该次停站到发时刻的表格行。
 * 输出：停站下标；无法匹配时返回 -1。
 * 副作用：无。
 * 边界：环线重复经过同一站时优先以到发时刻区分，旧数据缺少 ID 时回退到展示站名。
 */
function findMatchedTrainStopIndex(row: StationTrainVisit): number {
  const stops = row.train?.stops || [];
  const matchedStationIds = new Set(
    row.matchedStationIds?.length
      ? row.matchedStationIds
      : (row.matchedStationIdGroups || []).flat().filter(Boolean),
  );
  const isMatchedStop = (stop: TrainStop): boolean => matchedStationIds.size > 0
    ? matchedStationIds.has(stop.stationId)
    : Boolean(row.at) && stop.station === row.at;
  const exactStopIndex = stops.findIndex((stop) =>
    isMatchedStop(stop) && stop.arrive === row.arrive && stop.leave === row.leave
  );
  return exactStopIndex >= 0 ? exactStopIndex : stops.findIndex(isMatchedStop);
}

/**
 * 功能：按运行方向展开一段合并线路的坐标。
 * 输入：合并线路与路径方向（0 正向、1 反向）。
 * 输出：按列车运行先后排列的二维坐标；无有效几何时返回空数组。
 * 副作用：无。
 */
function resolveDirectedWayCoordinates(
  way: MWay | undefined,
  direction: number,
): Array<[number, number]> {
  if (!way?.ways?.length || (direction !== 0 && direction !== 1)) return [];
  const coordinates: Array<[number, number]> = [];
  way.ways.forEach((segment, segmentIndex) => {
    const nodes = Array.isArray(segment?.nodes) ? segment.nodes : [];
    nodes.forEach((node, nodeIndex) => {
      if (segmentIndex > 0 && nodeIndex === 0) return;
      if (!Array.isArray(node) || node.length < 2) return;
      const x = Number(node[0]);
      const y = Number(node[1]);
      if (Number.isFinite(x) && Number.isFinite(y)) coordinates.push([x, y]);
    });
  });
  return direction === 1 ? coordinates.reverse() : coordinates;
}

/**
 * 功能：从一条有向路径的首个有效线路几何中读取离站后的第一个非零向量角度。
 * 输入：单个停站区间的路径和合并线路字典。
 * 输出：以正东为 0°、逆时针递增的 0–360° 角度；无有效几何时返回 null。
 * 副作用：无。
 */
function resolveFirstDepartureVectorAngle(
  path: readonly RoutePathItem[] | undefined,
  waysMap: ReadonlyMap<number, MWay>,
): number | null {
  for (const [wayId, direction] of path || []) {
    const coordinates = resolveDirectedWayCoordinates(waysMap.get(wayId), direction);

    const start = coordinates[0];
    if (!start) continue;
    for (let index = 1; index < coordinates.length; index++) {
      const end = coordinates[index]!;
      const dx = end[0] - start[0];
      const dy = end[1] - start[1];
      if (Math.hypot(dx, dy) <= Number.EPSILON) continue;
      return (Math.atan2(dy, dx) * 180 / Math.PI + 360) % 360;
    }
  }
  return null;
}

/**
 * 功能：从一条有向路径的最后一个有效线路几何中读取进站前的最后一个非零向量角度。
 * 输入：上一个停站至查询站的路径和合并线路字典。
 * 输出：以正东为 0°、逆时针递增的 0–360° 运行角度；无有效几何时返回 null。
 * 副作用：无。
 */
function resolveLastArrivalVectorAngle(
  path: readonly RoutePathItem[] | undefined,
  waysMap: ReadonlyMap<number, MWay>,
): number | null {
  const items = path || [];
  for (let itemIndex = items.length - 1; itemIndex >= 0; itemIndex--) {
    const [wayId, direction] = items[itemIndex]!;
    const coordinates = resolveDirectedWayCoordinates(waysMap.get(wayId), direction);
    const end = coordinates[coordinates.length - 1];
    if (!end) continue;
    for (let index = coordinates.length - 2; index >= 0; index--) {
      const start = coordinates[index]!;
      const dx = end[0] - start[0];
      const dy = end[1] - start[1];
      if (Math.hypot(dx, dy) <= Number.EPSILON) continue;
      return (Math.atan2(dy, dx) * 180 / Math.PI + 360) % 360;
    }
  }
  return null;
}

/**
 * 功能：计算两个圆周角的最短夹角。
 * 输入：任意角度值。
 * 输出：0–180° 的非负夹角。
 * 副作用：无。
 */
function getCircularAngleDistance(left: number, right: number): number {
  const distance = Math.abs(left - right) % 360;
  return Math.min(distance, 360 - distance);
}

/**
 * 功能：计算一组圆周角的平均方向，正确处理 0°/360° 边界。
 * 输入：至少一个角度。
 * 输出：0–360° 的平均角度。
 * 副作用：无。
 */
function getCircularMeanAngle(angles: number[]): number {
  const vector = angles.reduce((sum, angle) => {
    const radians = angle * Math.PI / 180;
    return [sum[0] + Math.cos(radians), sum[1] + Math.sin(radians)] as [number, number];
  }, [0, 0] as [number, number]);
  return (Math.atan2(vector[1], vector[0]) * 180 / Math.PI + 360) % 360;
}

/**
 * 功能：把角度量化为最接近的八方向键。
 * 输入：以正东为 0° 的角度。
 * 输出：八方向稳定键。
 * 副作用：无。
 */
function quantizeStationDirection(angle: number): StationDirectionKey {
  const directionIndex = Math.round(angle / 45) % 8;
  return STATION_DIRECTION_KEYS[directionIndex] || 'east';
}

/** 一次停站的综合、进站和出站方向；始发无进站方向，终到无出站方向。 */
export interface StationTrainMovement {
  direction: StationTrainDirection;
  arrival: StationTrainDirection | null;
  departure: StationTrainDirection | null;
}

/** 读取实际停站两侧的向量；缺失路径为 unknown，始发/终到缺少的一侧为 null。 */
function resolveStationTrainMovement(
  row: StationTrainVisit,
  waysMap: ReadonlyMap<number, MWay>,
): StationTrainMovement {
  const matchedStopIndex = findMatchedTrainStopIndex(row);
  const routePaths = row.train?.route?.paths;
  const arrivalAngle = matchedStopIndex > 0
    ? resolveLastArrivalVectorAngle(routePaths?.[matchedStopIndex - 1], waysMap)
    : null;
  const departureAngle = matchedStopIndex >= 0
    ? resolveFirstDepartureVectorAngle(routePaths?.[matchedStopIndex], waysMap)
    : null;
  const reversing = arrivalAngle !== null && departureAngle !== null
    && getCircularAngleDistance(arrivalAngle, departureAngle)
      > STATION_DIRECTION_CLUSTER_TOLERANCE_DEGREES;
  const angle = reversing ? null : arrivalAngle !== null && departureAngle !== null
    ? getCircularMeanAngle([arrivalAngle, departureAngle])
    : departureAngle ?? arrivalAngle;
  return {
    direction: { key: reversing ? 'reversing' : 'unknown', angle },
    arrival: matchedStopIndex === 0 ? null : { key: 'unknown', angle: arrivalAngle },
    departure: matchedStopIndex >= 0 && matchedStopIndex === row.train.stops.length - 1
      ? null : { key: 'unknown', angle: departureAngle },
  };
}

/** 按 5° 圆周误差聚类并统一量化成八方向；输出与输入不共享方向对象。 */
function clusterStationDirections(input: readonly StationTrainDirection[]): StationTrainDirection[] {
  const directions = input.map((direction) => ({ ...direction }));
  const rawDirections = directions.flatMap(({ angle }, rowIndex) =>
    angle === null ? [] : [{ rowIndex, angle }]
  );
  const parents = rawDirections.map((_item, index) => index);
  const findRoot = (index: number): number => {
    let root = index;
    while (parents[root] !== root) root = parents[root]!;
    while (parents[index] !== index) {
      const parent = parents[index]!;
      parents[index] = root;
      index = parent;
    }
    return root;
  };
  const union = (left: number, right: number): void => {
    const leftRoot = findRoot(left);
    const rightRoot = findRoot(right);
    if (leftRoot !== rightRoot) parents[rightRoot] = leftRoot;
  };

  for (let left = 0; left < rawDirections.length; left++) {
    for (let right = left + 1; right < rawDirections.length; right++) {
      if (getCircularAngleDistance(rawDirections[left]!.angle, rawDirections[right]!.angle)
        <= STATION_DIRECTION_CLUSTER_TOLERANCE_DEGREES) {
        union(left, right);
      }
    }
  }

  const clusters = new Map<number, Array<{ rowIndex: number; angle: number }>>();
  rawDirections.forEach((direction, index) => {
    const root = findRoot(index);
    const cluster = clusters.get(root) || [];
    cluster.push(direction);
    clusters.set(root, cluster);
  });
  clusters.forEach((cluster) => {
    const representativeAngle = getCircularMeanAngle(cluster.map((item) => item.angle));
    const directionKey = quantizeStationDirection(representativeAngle);
    cluster.forEach(({ rowIndex }) => {
      directions[rowIndex] = { key: directionKey, angle: representativeAngle };
    });
  });

  return directions;
}

/**
 * 功能：为单站查询计算综合运行方向，先以 5° 圆周误差聚类，再统一量化成八方向。
 * 输入：查询匹配停站和运行时合并线路字典；输出顺序与输入一致，不修改输入。
 * 边界：始发车取出站向量，终到车取进站向量；经停车两侧超过 5° 时归入 reversing。
 */
export function analyzeStationTrainDirections(
  rows: readonly StationTrainVisit[],
  waysMap: ReadonlyMap<number, MWay>,
): StationTrainDirection[] {
  return clusterStationDirections(rows.map((row) => resolveStationTrainMovement(row, waysMap).direction));
}

/**
 * 功能：分别分析每次停站的综合、进站和出站运行方向，各组独立聚类。
 * 输入：匹配停站与线路字典；输出顺序与输入一致，不修改或保留输入。
 * 边界：始发进站侧、终到出站侧为 null；几何缺失或停站无法匹配为 unknown。
 */
export function analyzeStationTrainMovements(
  rows: readonly StationTrainVisit[],
  waysMap: ReadonlyMap<number, MWay>,
): StationTrainMovement[] {
  const movements = rows.map((row) => resolveStationTrainMovement(row, waysMap));
  const unknown: StationTrainDirection = { key: 'unknown', angle: null };
  const directions = clusterStationDirections(movements.map((movement) => movement.direction));
  const arrivals = clusterStationDirections(movements.map((movement) => movement.arrival ?? unknown));
  const departures = clusterStationDirections(movements.map((movement) => movement.departure ?? unknown));
  return movements.map((movement, index) => ({
    direction: directions[index]!,
    arrival: movement.arrival === null ? null : arrivals[index]!,
    departure: movement.departure === null ? null : departures[index]!,
  }));
}

/**
 * 功能：收集单站查询结果中每趟列车从匹配停站之后可直接到达的全部车站。
 * 输入：已经应用车种、站点筛选的车次表格行。
 * 输出：按当前车次顺序和停站顺序去重后的稳定车站 ID。
 * 副作用：无。
 * 边界：无法定位查询停站或查询站为终点时，该行不贡献可达站点。
 */
export function collectTrainArrivalRangeStationIds(rows: readonly StationTrainVisit[]): string[] {
  const reachableStationIds = new Set<string>();

  (rows || []).forEach((row) => {
    const stops = row.train?.stops || [];
    const matchedStopIndex = findMatchedTrainStopIndex(row);
    if (matchedStopIndex < 0) return;

    stops.slice(matchedStopIndex + 1).forEach((stop) => {
      if (stop.stationId) reachableStationIds.add(stop.stationId);
    });
  });

  return [...reachableStationIds];
}

/**
 * 功能：收集单站查询结果中每趟列车从匹配停站出发后覆盖的线路段。
 * 输入：已经应用车种、站点筛选的车次表格行。
 * 输出：按车次与路径顺序去重后的线路 way ID。
 * 副作用：无。
 * 边界：没有预计算路径或无法定位查询停站的车次不会贡献线路段。
 */
export function collectTrainArrivalRangeWayIds(rows: readonly StationTrainVisit[]): number[] {
  const reachableWayIds = new Set<number>();

  (rows || []).forEach((row) => {
    const matchedStopIndex = findMatchedTrainStopIndex(row);
    const routePaths = row.train?.route?.paths;
    if (matchedStopIndex < 0 || !routePaths) return;

    routePaths.slice(matchedStopIndex).forEach((path) => {
      path.forEach(([wayId, direction]) => {
        if (direction < 2) reachableWayIds.add(wayId);
      });
    });
  });

  return [...reachableWayIds];
}
