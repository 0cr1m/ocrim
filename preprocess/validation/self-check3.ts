import type { CoreRuntime } from '../../core/index.ts';
import { pathToFileURL } from 'node:url';
import type { RoutePathItem, TrainRecord } from '../../core/index.ts';
import { loadCoreFromPublished } from '../lib/core-loader.ts';

export type TrainNumberParity = 'all-odd' | 'all-even' | 'mixed' | 'all-slash';

export interface StationPairTrainNumbers {
  fromStationId: string;
  toStationId: string;
  trainNumbers: string[];
}

export interface StationPairParityStat extends StationPairTrainNumbers {
  trainNumbersWithoutSlash: string[];
  parity: TrainNumberParity;
}

type MutableStationPair = Omit<StationPairTrainNumbers, 'trainNumbers'> & {
  trainNumbers: Set<string>;
};

/**
 * 功能：在一个停站区间的路径中查找始发停站后首次经过的不同车站。
 * 输入：区间路径、始发停站 ID，以及 OSM 节点到车站 ID 的反查表。
 * 输出：找到时返回下一车站 ID；路径中没有后续车站时返回 undefined。
 * 边界与异常：忽略线路项、未知车站节点，以及仍属于始发停站的重复节点。
 * 副作用：无。
 */
export function findFirstNextStationId(
  path: readonly RoutePathItem[],
  fromStationId: string,
  stationNodes: ReadonlyMap<number, string>,
): string | undefined {
  for (const [nodeId, itemType] of path) {
    if (itemType < 2) continue;
    const stationId = stationNodes.get(nodeId);
    if (stationId && stationId !== fromStationId) return stationId;
  }
  return undefined;
}

/**
 * 功能：收集所有列车每个停站与其后首次经过车站组成的有向 pair。
 * 输入：列车表，以及 OSM 节点到车站 ID 的反查表。
 * 输出：按始发站、下一站排序的 pair；每项车次号去重并排序。
 * 边界与异常：忽略无路径列车、终到停站和找不到后续车站的区间。
 * 副作用：无。
 */
export function collectStationPairTrainNumbers(
  trainsMap: ReadonlyMap<string, TrainRecord>,
  stationNodes: ReadonlyMap<number, string>,
): StationPairTrainNumbers[] {
  const pairMap = new Map<string, Map<string, MutableStationPair>>();

  for (const train of trainsMap.values()) {
    if (!train.route) continue;
    const segmentCount = Math.min(train.route.paths.length, Math.max(0, train.stops.length - 1));
    for (let stopIndex = 0; stopIndex < segmentCount; stopIndex++) {
      const stop = train.stops[stopIndex];
      const path = train.route.paths[stopIndex];
      if (!stop || !path) continue;
      const nextStationId = findFirstNextStationId(path, stop.stationId, stationNodes);
      if (!nextStationId) continue;

      let pairsFromStation = pairMap.get(stop.stationId);
      if (!pairsFromStation) {
        pairsFromStation = new Map();
        pairMap.set(stop.stationId, pairsFromStation);
      }
      let pair = pairsFromStation.get(nextStationId);
      if (!pair) {
        pair = {
          fromStationId: stop.stationId,
          toStationId: nextStationId,
          trainNumbers: new Set(),
        };
        pairsFromStation.set(nextStationId, pair);
      }
      pair.trainNumbers.add(train.name);
    }
  }

  return [...pairMap.values()]
    .flatMap((pairs) => [...pairs.values()])
    .sort((a, b) => a.fromStationId.localeCompare(b.fromStationId)
      || a.toStationId.localeCompare(b.toStationId))
    .map((pair) => ({
      fromStationId: pair.fromStationId,
      toStationId: pair.toStationId,
      trainNumbers: [...pair.trainNumbers].sort((a, b) => a.localeCompare(b, 'zh-CN', { numeric: true })),
    }));
}

/**
 * 功能：按车次号最后一位数字统计指定 pair 的奇偶组成。
 * 输入：同一 pair 的全部车次号。
 * 输出：不含斜杠的车次号，以及全奇、全偶、奇偶都有或全部带斜杠的分类。
 * 边界与异常：不含斜杠的车次号若没有数字则抛出异常，避免产生错误分类。
 * 副作用：无。
 */
export function classifyStationPairTrainNumbers(
  pair: StationPairTrainNumbers,
): StationPairParityStat {
  const trainNumbersWithoutSlash = pair.trainNumbers.filter((trainNumber) => !trainNumber.includes('/'));
  if (trainNumbersWithoutSlash.length === 0) {
    return { ...pair, trainNumbersWithoutSlash, parity: 'all-slash' };
  }

  let hasOdd = false;
  let hasEven = false;
  for (const trainNumber of trainNumbersWithoutSlash) {
    const lastDigit = trainNumber.match(/\d(?=\D*$)/)?.[0];
    if (lastDigit === undefined) {
      throw new Error(`Train number has no digit for parity check: ${trainNumber}`);
    }
    if (Number(lastDigit) % 2 === 0) hasEven = true;
    else hasOdd = true;
  }

  const parity: TrainNumberParity = hasOdd && hasEven
    ? 'mixed'
    : hasOdd ? 'all-odd' : 'all-even';
  return { ...pair, trainNumbersWithoutSlash, parity };
}

/**
 * 功能：运行停站至后续首个车站 pair 的车次号奇偶自检。
 * 输入：已加载的 Core。
 * 输出：void。
 * 边界与异常：公开数据缺少列车 runtime 或车次号无法判断奇偶时抛出异常。
 * 副作用：接收已加载的 Core 数据，并向控制台输出奇偶混合或全部带斜杠的警告。
 */
export function runSelfCheck3(core: CoreRuntime): void {
  if (!core.trains) {
    throw new Error('self-check3 requires trains runtime');
  }

  const stats = collectStationPairTrainNumbers(core.trains.trainsMap, core.rail.stationNodes)
    .map(classifyStationPairTrainNumbers);
  const parityCounts: Record<TrainNumberParity, number> = {
    'all-odd': 0,
    'all-even': 0,
    mixed: 0,
    'all-slash': 0,
  };
  for (const stat of stats) parityCounts[stat.parity]++;
  console.log('stationPairParityStats:', { total: stats.length, ...parityCounts });

  for (const stat of stats) {
    if (stat.parity !== 'mixed' && stat.parity !== 'all-slash') continue;
    const warning = {
      fromStationId: stat.fromStationId,
      fromStation: core.rail.stationsById.get(stat.fromStationId)?.name || stat.fromStationId,
      toStationId: stat.toStationId,
      toStation: core.rail.stationsById.get(stat.toStationId)?.name || stat.toStationId,
      parity: stat.parity,
      trainNumbers: stat.trainNumbers,
      trainNumbersWithoutSlash: stat.trainNumbersWithoutSlash,
    };
    console.warn('stationPairParityWarning:', JSON.stringify(warning));
  }
}

/**
 * 功能：判断当前文件是否由 Node.js 直接执行。
 * 输入：无。
 * 输出：直接执行时为 true，被其他模块导入时为 false。
 * 边界与异常：缺少入口参数时返回 false。
 * 副作用：无。
 */
function isMainModule(): boolean {
  return process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;
}

if (isMainModule()) {
  runSelfCheck3(await loadCoreFromPublished());
}
