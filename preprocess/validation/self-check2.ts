import type { CoreRuntime } from '../../core/index.ts';
import { loadCoreFromPublished } from '../lib/core-loader.ts';

import { pathToFileURL } from 'node:url';

import { isUnnamedRailway } from '../../core/rules.ts';

type TrainLevelMap = Record<string, string[]>;
type StationTrainLevelMap = Record<string, TrainLevelMap>;

function ensureLevelList(
  levelsByStation: StationTrainLevelMap,
  stationId: string,
  level: string
): string[] {
  levelsByStation[stationId] = levelsByStation[stationId] || {};
  levelsByStation[stationId][level] = levelsByStation[stationId][level] || [];
  return levelsByStation[stationId][level];
}

function formatTrainLevel(level: string): string {
  return ['普速', '高铁'][Number(level)] || level;
}

/**
 * 函数：runSelfCheck2
 * 功能：
 * - 检查同一车站停靠列车等级与经由列车等级是否存在不一致。
 * 副作用：
 * - 接收已加载的 Core 数据。
 * - 向控制台输出不一致车站及等级。
 * 输入：
 * - 已加载的 Core。
 * 输出：
 * - 返回值: void
 */
export function runSelfCheck2(core: CoreRuntime): void {

  const stationWayNamesById: Record<string, Set<string>> = {};

  for (const [, way] of core.rail.waysMap) {
    const wayName = way.tags.name ? String(way.tags.name) : '';
    if (!isUnnamedRailway(way.tags)) {
      const startEndpos = way.endpos[0];
      const endEndpos = way.endpos[1];
      if (!startEndpos || !endEndpos) continue;
      let stationId = core.rail.stationNodes.get(startEndpos[0]);
      if (stationId && !stationWayNamesById[stationId]) {
        stationWayNamesById[stationId] = new Set();
      }
      if (stationId) stationWayNamesById[stationId]!.add(wayName);

      stationId = core.rail.stationNodes.get(endEndpos[0]);
      if (stationId && !stationWayNamesById[stationId]) {
        stationWayNamesById[stationId] = new Set();
      }
      if (stationId) stationWayNamesById[stationId]!.add(wayName);
    }
  }

  // 自检车站是否包含了没有站台的线路

  const stopTrainLevels: StationTrainLevelMap = {};
  const passTrainLevels: StationTrainLevelMap = {};

  if (!core.trains) {
    throw new Error('self-check2 requires trains runtime');
  }

  for (const [trainId, train] of core.trains.trainsMap) {
    const level = String(train.highSpeed);
    const route = train.route;
    if (!route) continue;

    for (let i = 0; i < route.paths.length; i++) {
      const path = route.paths[i];
      if (!path) continue;
      for (let j = 0; j < path.length; j++) {
        if (i !== 0 && j === 0) continue;
        const [id, t] = path[j]!;
        if (t >= 2) {
          const stationId = core.rail.stationNodes.get(id);
          if (!stationId) continue;

          if (j === 0 || j === path.length - 1) {
            ensureLevelList(stopTrainLevels, stationId, level).push(trainId);
          } else {
            ensureLevelList(passTrainLevels, stationId, level).push(trainId);
          }
        }
      }
    }
  }

  for (const stationId of Object.keys(stopTrainLevels)) {
    if ((stationWayNamesById[stationId]?.size || 0) <= 1) continue;

    const stopLevelMap = stopTrainLevels[stationId] || {};
    const passLevelMap = passTrainLevels[stationId] || {};
    const stopLevels = new Set(Object.keys(stopLevelMap));
    const passLevels = Object.keys(passLevelMap);
    const hasDiscrepancy = passLevels.some(level => !stopLevels.has(level));
    if (hasDiscrepancy) {
      const stationName = core.rail.stationsById.get(stationId)?.name || stationId;
      console.log(`Discrepancy at station: ${stationName}`);
      console.log(`  Stop levels: ${Object.keys(stopLevelMap).map(formatTrainLevel).join(', ')}`);
      console.log(`  Pass levels: ${Object.keys(passLevelMap).map(formatTrainLevel).join(', ')}`);
    }
  }
}

function isMainModule(): boolean {
  return process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;
}

if (isMainModule()) {
  runSelfCheck2(await loadCoreFromPublished());
}
