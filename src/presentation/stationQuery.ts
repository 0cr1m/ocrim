/** 站点与同城分组解析，供搜索和换乘共同使用。 */
import type { StationRecord } from '../../core/index.ts';

import { resolveStationReference, resolveStationReferences } from '../../core/rules.ts';

import type { StationQueryGroupInfo, StationQueryStationInfo } from './stationTypes.ts';

type StationQueryLookupMap = ReadonlyMap<string, Pick<StationRecord, 'id' | 'name'> & Partial<StationRecord>>;

interface StationQueryGroupsResult {
  stations: string[][];
  name: string;
  stationInfoById: Record<string, StationQueryStationInfo>;
  stationQueryGroups: StationQueryGroupInfo[];
  errorText?: string;
}

interface AddCityStationsToQueryGroupParams {
  stationsById: StationQueryLookupMap;
  cityName: string;
  resolvedGroup: Set<string>;
  stationInfoById: Record<string, StationQueryStationInfo>;
}

/**
 * 功能：规范化用于“同城查询”的 token，识别 `车站名+` / `城市名+` 语法。
 * 副作用：无。
 * @param {string} token
 * @returns {{ raw: string, stationName: string, isCityQuery: boolean }}
 */
function normalizeStationQueryToken(token: string): { raw: string; stationName: string; isCityQuery: boolean } {
  const raw = String(token || '').trim();
  const isCityQuery = /[+＋]$/.test(raw);
  const stationName = isCityQuery ? raw.replace(/[+＋]$/, '').trim() : raw;
  return { raw, stationName, isCityQuery };
}

/**
 * 功能：按城市名收集所有同城站点，并按中文环境稳定排序。
 * 副作用：无。
 * @param {StationQueryLookupMap} stationsById
 * @param {string} cityName
 * @returns {string[]}
 */
function findStationsByCityName(stationsById: StationQueryLookupMap, cityName: string): string[] {
  const normalizedCityName = String(cityName || '').trim();
  if (!normalizedCityName) return [];

  return Array.from(stationsById.entries())
    .filter(([, station]) => String(station?.cityName || '').trim() === normalizedCityName)
    .sort(([, left], [, right]) => left.name.localeCompare(right.name, 'zh-Hans-CN'))
    .map(([id]) => id);
}

/**
 * 功能：把同城查询匹配结果写入当前查询分组。
 * 副作用：更新传入的站点集合与站点信息字典。
 * @param {{
 *   stationsById: StationQueryLookupMap,
 *   cityName: string,
 *   resolvedGroup: Set<string>,
 *   stationInfoById: Record<string, StationQueryStationInfo>,
 * }} params
 * @returns {string[]}
 */
function addCityStationsToQueryGroup(params: AddCityStationsToQueryGroupParams): string[] {
  const {
    stationsById,
    cityName,
    resolvedGroup,
    stationInfoById,
  } = params;
  const matchedStationIds = findStationsByCityName(stationsById, cityName);

  matchedStationIds.forEach((id) => {
    resolvedGroup.add(id);
    const station = stationsById.get(id)!;
    const stationInfo: StationQueryStationInfo = { id, name: station.name };
    if (station?.cityName !== undefined) stationInfo.cityName = station.cityName;
    stationInfoById[id] = stationInfo;
  });

  return matchedStationIds;
}

/**
 * 功能：解析站点查询输入，并在遇到 `车站名+` 或 `城市名+` 时展开为同城所有车站。
 * 副作用：无。
 * @param {string[][]} stations
 * @param {StationQueryLookupMap} stationsById
 * @returns {{
 *   stations: string[][],
 *   name: string,
 *   stationInfoById: Record<string, StationQueryStationInfo>,
 *   stationQueryGroups: StationQueryGroupInfo[],
 *   errorText?: string,
 * }}
 */
export function resolveStationQueryGroups(
  stations: string[][],
  stationsById: StationQueryLookupMap
): StationQueryGroupsResult {
  const resolvedStations: string[][] = [];
  const stationInfoById: Record<string, StationQueryStationInfo> = {};
  const stationQueryGroups: StationQueryGroupInfo[] = [];

  for (const group of stations || []) {
    const resolvedGroup = new Set<string>();
    const labels: string[] = [];
    let groupCityName = '';
    let isCityQueryGroup = false;

    for (const token of group || []) {
      const { raw, stationName, isCityQuery } = normalizeStationQueryToken(token);
      if (!stationName) continue;

      labels.push(raw || stationName);

      if (!isCityQuery) {
        const resolvedStationsForToken = resolveStationReferences(stationsById, stationName);
        if (resolvedStationsForToken.length) {
          labels[labels.length - 1] = resolvedStationsForToken[0]!.station.name;
          for (const resolvedStation of resolvedStationsForToken) {
            resolvedGroup.add(resolvedStation.id);
            const stationInfo: StationQueryStationInfo = {
              id: resolvedStation.id,
              name: resolvedStation.station.name,
            };
            if (resolvedStation.station.cityName !== undefined) {
              stationInfo.cityName = resolvedStation.station.cityName;
            }
            stationInfoById[resolvedStation.id] = stationInfo;
          }
          continue;
        }

        const matchedStations = addCityStationsToQueryGroup({
          stationsById,
          cityName: stationName,
          resolvedGroup,
          stationInfoById,
        });
        if (matchedStations.length) {
          isCityQueryGroup = true;
          groupCityName = stationName;
        } else {
          resolvedGroup.add(stationName);
        }
        continue;
      }

      isCityQueryGroup = true;
      const anchorStation = resolveStationReference(stationsById, stationName)?.station;
      const stationCityName = String(anchorStation?.cityName || '').trim();
      const cityName = stationCityName || stationName;
      const matchedStations = addCityStationsToQueryGroup({
        stationsById,
        cityName,
        resolvedGroup,
        stationInfoById,
      });

      if (!matchedStations.length) {
        return {
          stations: [],
          name: raw,
          stationInfoById: {},
          stationQueryGroups: [],
          errorText: anchorStation
            ? `车站 ${stationName} 缺少可用的城市匹配信息，无法展开同城查询`
            : `未找到车站或城市：${stationName}`,
        };
      }

      groupCityName = cityName;
    }

    const matchedStationIds = Array.from(resolvedGroup).sort((left, right) => {
      const leftName = stationInfoById[left]?.name || left;
      const rightName = stationInfoById[right]?.name || right;
      return leftName.localeCompare(rightName, 'zh-Hans-CN');
    });
    if (!matchedStationIds.length) continue;

    resolvedStations.push(matchedStationIds);
    stationQueryGroups.push({
      label: labels.join(' / '),
      isCityQuery: isCityQueryGroup,
      matchedStationIds,
      ...(groupCityName ? { cityName: groupCityName } : {}),
    });
  }

  return {
    stations: resolvedStations,
    name: stationQueryGroups.map((group) => group.label).join(' - '),
    stationInfoById,
    stationQueryGroups,
  };
}

type StationDisplayValue = string | number | null | undefined | { readonly name: string };

/**
 * 功能：读取数据中的展示名称。
 * 说明：不解析 ID，也不修改名称前缀；发布数据的 name 就是最终展示值。
 * 副作用：无。
 */
export function getStationDisplayName(value: StationDisplayValue): string {
  if (value !== null && typeof value === 'object') {
    return String(value.name ?? '');
  }
  return String(value ?? '');
}
