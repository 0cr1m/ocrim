import { loadCoreFromPublished } from '../lib/core-loader.ts';
import { pathToFileURL } from 'node:url';
import { inspect } from 'node:util';
import type { CoreRuntime } from '../../core/index.ts';

type NonStopReversalWarning = [trainId: string, stationName: string | undefined];
type ShortDwellReversalWarning = [trainId: string, stationName: string, duration: string];
type SpeedWarning = [trainId: string, speedKmh: number, stationPair: string];

export interface RouteDiagnostics {
  nonStopReversalWarningList: NonStopReversalWarning[];
  shortDwellReversalWarningList: ShortDwellReversalWarning[];
  speedWarningList: SpeedWarning[];
}

/**
 * 功能：纯函数收集非停站换向、停站时间不超过 10 分钟的换向与区间旅速异常。
 * 输入：已标准化的铁路与车次运行时；输出：换向和速度告警列表。
 * 边界：无 route 的车次忽略，缺少 trains runtime 时抛错；告警本身不终止流水线。
 * 副作用：无；仅排序本次返回的换向列表，不修改路线或时刻表。
 */
export function collectRouteDiagnostics(core: Pick<CoreRuntime, 'rail' | 'trains'>): RouteDiagnostics {
  const nonStopReversalWarningList: NonStopReversalWarning[] = [];
  const shortDwellReversalWarningList: ShortDwellReversalWarning[] = [];
  const speedWarningList: SpeedWarning[] = [];
  if (!core.trains) throw new Error('self-check1 requires trains runtime');

  for (const [trainId, train] of core.trains.trainsMap) {
    const schedule = train.stops;
    const route = train.route;
    if (!route) continue;

    for (const path of route.paths) {
      for (let index = 1; index < path.length - 1; index += 1) {
        const [nodeId, kind] = path[index]!;
        if (kind === 3) {
          const stationId = core.rail.stationNodes.get(nodeId);
          nonStopReversalWarningList.push([trainId, stationId ? core.rail.stationsById.get(stationId)?.name : undefined]);
        }
      }
    }

    for (let index = 1; index < schedule.length; index += 1) {
      const currentStop = schedule[index];
      const previousStop = schedule[index - 1];
      // 停站换向标记在该站出发的区间首项，按停站下标关联以区分重复停靠。
      if (currentStop && index < schedule.length - 1 && route.paths[index]?.[0]?.[1] === 3) {
        // GTFS 的秒数转为分钟后可能有浮点误差，按来源允许的秒精度比较。
        const dwellSeconds = Math.round((currentStop.leave - currentStop.arrive) * 60);
        if (dwellSeconds >= 0 && dwellSeconds <= 10 * 60) {
          const minutes = Number((dwellSeconds / 60).toFixed(2));
          shortDwellReversalWarningList.push([trainId, currentStop.station, `${minutes} min`]);
        }
      }

      const dist = route.dists[index - 1];
      if (dist === undefined || !currentStop || !previousStop) continue;
      const time = currentStop.arrive - previousStop.leave;
      const speedKmh = dist / time * 60;
      const maximumSpeed = train.validationMaxSpeedKmh;
      if (maximumSpeed !== undefined && speedKmh > maximumSpeed) {
        speedWarningList.push([trainId, speedKmh, `${previousStop.station} -> ${currentStop.station}`]);
      }
    }
  }
  for (const warnings of [nonStopReversalWarningList, shortDwellReversalWarningList]) {
    warnings.sort((first, second) => (first[1] ?? '').localeCompare(second[1] ?? ''));
  }
  return { nonStopReversalWarningList, shortDwellReversalWarningList, speedWarningList };
}

/**
 * 功能：生成含总项数、车次数和完整明细的诊断文本。
 * 输入：纯诊断结果；输出：可直接写控制台的字符串。
 * 边界：超过 100 项不截断，Infinity 等异常数值仍保留原样；无副作用。
 */
export function formatRouteDiagnostics(diagnostics: RouteDiagnostics): string {
  const { nonStopReversalWarningList, shortDwellReversalWarningList, speedWarningList } = diagnostics;
  const speedTrainCount = new Set(speedWarningList.map(([trainId]) => trainId)).size;
  const options = { maxArrayLength: null, depth: null };
  return [
    `路线诊断：非停站换向告警 ${nonStopReversalWarningList.length} 项；短停站换向告警 ${shortDwellReversalWarningList.length} 项；速度告警 ${speedWarningList.length} 项，涉及 ${speedTrainCount} 个车次。`,
    `nonStopReversalWarningList: ${inspect(nonStopReversalWarningList, options)}`,
    `shortDwellReversalWarningList: ${inspect(shortDwellReversalWarningList, options)}`,
    `speedWarningList: ${inspect(speedWarningList, options)}`,
  ].join('\n');
}

/** 接收已加载的 Core 并输出完整路线告警；告警非致命，结构错误仍抛出。 */
export function runSelfCheck1(core: CoreRuntime): void {
  console.log(formatRouteDiagnostics(collectRouteDiagnostics(core)));
}

/** 功能：判断是否为命令行入口；输入为当前进程参数，输出布尔值，无副作用。 */
function isMainModule(): boolean {
  return process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;
}

if (isMainModule()) runSelfCheck1(await loadCoreFromPublished());
