/** 搜索候选索引与匹配；数据集身份变化时重建，输入变化只进行匹配和排序。 */
import type { StationPinyinAliases, StationRecord, TrainRecord, TrainStop } from '../../../core/index.ts';

import { getTrainDisplayName, getTrainSearchNames } from '../../../core/rules.ts';

type UnifiedSearchSuggestionType = 'train' | 'station' | 'city';
type StationQueryLookupMap = ReadonlyMap<string, Pick<StationRecord, 'id' | 'name'> & Partial<StationRecord>>;
type SearchTrainStop = Partial<TrainStop> & { station: string };
type SearchTrainRecord = Omit<Partial<TrainRecord>, 'stops'> & { stops?: readonly SearchTrainStop[] };
type TrainSuggestionCore = {
  trainsMap?: ReadonlyMap<string, SearchTrainRecord>;
  stationPinyinByName?: ReadonlyMap<string, StationPinyinAliases>;
} | null | undefined;

export interface UnifiedSearchSuggestion {
  type: UnifiedSearchSuggestionType;
  typeLabel: string;
  value: string;
  inputValue: string;
  trainId?: string;
  description?: string;
}

/**
 * 功能：选择 Tab/逗号要确认的车站或城市候选，未高亮时取首个非车次候选。
 * 输入：当前候选、高亮索引与列表可见性。输出：可确认候选，或 null。
 * 副作用与边界：无；列表已被 Escape 隐藏或没有车站/城市候选时不消费输入键。
 */
export function getStationSuggestionForConfirmation(
  suggestions: UnifiedSearchSuggestion[],
  activeIndex: number,
  visible: boolean,
): UnifiedSearchSuggestion | null {
  if (!visible) return null;
  const activeSuggestion = suggestions[activeIndex];
  return activeSuggestion && activeSuggestion.type !== 'train'
    ? activeSuggestion
    : suggestions.find((suggestion) => suggestion.type !== 'train') || null;
}

interface UnifiedSearchSuggestionCandidate extends UnifiedSearchSuggestion {
  rank: number;
  typeOrder: number;
  stationTrainCount?: number;
  stationCount?: number;
}

interface SearchSuggestionCore {
  rail?: { stationsById?: StationQueryLookupMap };
  trains?: TrainSuggestionCore;
}

interface UnifiedSearchSuggestionsParams {
  core?: SearchSuggestionCore | null;
  query?: string;
  limit?: number;
  types?: readonly UnifiedSearchSuggestionType[];
}

const DEFAULT_UNIFIED_SEARCH_SUGGESTION_LIMIT = 100;
// 与原 localeCompare 参数相同；复用比较器，避免大批候选排序逐次初始化 ICU。
const suggestionNameCollator = new Intl.Collator('zh-Hans-CN', {
  numeric: true,
  sensitivity: 'base',
});

interface SearchSuggestionIndex {
  trains: Array<{ trainId: string; value: string; searchNames: string[]; description: string }>;
  stations: Array<{ value: string; trainCount: number; description: string }>;
  cities: Array<{ value: string; stationCount: number }>;
}

interface CachedSearchSuggestionIndex {
  stationsById: StationQueryLookupMap | undefined;
  trainsMap: ReadonlyMap<string, SearchTrainRecord> | undefined;
  stationPinyinByName: ReadonlyMap<string, StationPinyinAliases> | undefined;
  index: SearchSuggestionIndex;
}

// core 的生命周期决定索引的生命周期，卸载应用后不会由缓存保留旧数据集。
const searchSuggestionIndexes = new WeakMap<SearchSuggestionCore, CachedSearchSuggestionIndex>();

/**
 * 功能：标准化搜索提示匹配文本。
 * 副作用：无。
 * @param {unknown} value
 * @returns {string}
 */
function normalizeSuggestionSearchText(value: unknown): string {
  return String(value || '').trim().toUpperCase();
}

/**
 * 功能：解析统一搜索输入中当前正在编辑的 token。
 * 副作用：无。
 * @param {string} input
 * @returns {{ prefix: string, token: string, hasStationPrefix: boolean }}
 */
function getUnifiedSearchActiveToken(input: string): { prefix: string; token: string; hasStationPrefix: boolean } {
  const rawInput = String(input || '');
  const separatorIndex = Math.max(rawInput.lastIndexOf(','), rawInput.lastIndexOf('，'));
  if (separatorIndex < 0) {
    return {
      prefix: '',
      token: rawInput.trim(),
      hasStationPrefix: false,
    };
  }
  return {
    prefix: rawInput.slice(0, separatorIndex + 1),
    token: rawInput.slice(separatorIndex + 1).trim(),
    hasStationPrefix: true,
  };
}

/**
 * 功能：计算候选项与当前 token 的匹配等级。
 * 副作用：无。
 * @param {string} value
 * @param {string} token
 * @returns {number}
 */
function getSuggestionMatchRank(value: string, token: string): number {
  const normalizedValue = normalizeSuggestionSearchText(value);
  const normalizedToken = normalizeSuggestionSearchText(token);
  if (!normalizedToken) return -1;
  if (normalizedValue === normalizedToken) return 0;
  if (normalizedValue.startsWith(normalizedToken)) return 1;
  if (normalizedValue.includes(normalizedToken)) return 2;
  return -1;
}

/**
 * 功能：按中文名称优先、拼音和首字母兜底计算车站候选匹配等级。
 * 副作用：无；拼音索引缺失时退化为原有中文名称匹配。
 * @param {string} value
 * @param {string} token
 * @param {ReadonlyMap<string, StationPinyinAliases> | undefined} stationPinyinByName
 * @returns {number}
 */
function getStationSuggestionMatchRank(
  value: string,
  token: string,
  stationPinyinByName?: ReadonlyMap<string, StationPinyinAliases>,
): number {
  const nameRank = getSuggestionMatchRank(value, token);
  if (nameRank >= 0) return nameRank;
  const aliases = stationPinyinByName?.get(value);
  if (!aliases) return -1;
  const aliasRanks = [aliases.full, aliases.initials]
    .filter((alias): alias is string => typeof alias === 'string' && alias.length > 0)
    .map((alias) => getSuggestionMatchRank(alias, token))
    .filter((rank) => rank >= 0);
  return aliasRanks.length > 0 ? Math.min(...aliasRanks) + 3 : -1;
}

/**
 * 功能：生成车次提示中的起终点摘要。
 * 副作用：无。
 * @param {TrainRecord | null | undefined} train
 * @returns {string}
 */
function buildTrainSuggestionDescription(train: SearchTrainRecord | null | undefined): string {
  const stops = Array.isArray(train?.stops) ? train.stops : [];
  const firstStation = stops[0]?.station;
  const lastStation = stops[stops.length - 1]?.station;
  if (!firstStation || !lastStation) return '';
  return `${firstStation} - ${lastStation}`;
}

/**
 * 功能：生成车站提示中的过车数量摘要。
 * 副作用：无。
 * @param {number} trainCount
 * @returns {string}
 */
function buildStationSuggestionDescription(trainCount: number): string {
  return trainCount > 0 ? `${trainCount} 趟列车` : '';
}

function formatTrainSuggestionOriginHint(train: SearchTrainRecord, trainId: string): string {
  const originDates = train.serviceOriginDates;
  const offsets = train.serviceDayOffsets;
  if (!originDates?.length || !offsets?.length) return '';
  const isDisambiguated = Boolean(train.canonicalId && trainId !== train.canonicalId);
  const departsToday = offsets.includes(0);
  if (!isDisambiguated && departsToday) return '';
  return `${originDates[0]!} 始发`;
}

/**
 * 功能：为当前数据集预计算车次别名、停站计数和车站/城市摘要。
 * 输入：已装配的 core；缺少列车或站点时相应索引为空。
 * 输出：不包含查询词的搜索索引。
 * 副作用：无；不会修改原始车次、车站或其 Map。
 */
function buildSearchSuggestionIndex(core: SearchSuggestionCore): SearchSuggestionIndex {
  const trains: SearchSuggestionIndex['trains'] = [];
  const stationTrainCounts = new Map<string, number>();
  core.trains?.trainsMap?.forEach((train, trainId) => {
    const stops = Array.isArray(train?.stops) ? train.stops : [];
    const activeOffsets = train?.serviceDayOffsets;
    const activeStationIds = new Set<string>();
    for (const stop of stops) {
      if (activeOffsets && typeof stop.arrive === 'number' && typeof stop.leave === 'number') {
        const arriveDay = Math.floor(stop.arrive / 1440);
        const leaveDay = Math.floor(stop.leave / 1440);
        if (!activeOffsets.includes(arriveDay) && !activeOffsets.includes(leaveDay)) continue;
      }
      const stationId = String(stop.stationId || '').trim();
      if (stationId) activeStationIds.add(stationId);
    }
    activeStationIds.forEach((stationId) => {
      stationTrainCounts.set(stationId, (stationTrainCounts.get(stationId) || 0) + 1);
    });
    if (!train || typeof train.name !== 'string') return;
    trains.push({
      trainId,
      value: getTrainDisplayName(train.name, train.numberFull),
      searchNames: getTrainSearchNames(train.name, train.numberFull),
      description: [
        train.network,
        buildTrainSuggestionDescription(train),
        formatTrainSuggestionOriginHint(train, trainId),
      ].filter(Boolean).join(' · '),
    });
  });

  const stationsByName = new Map<string, { networkIds: Set<string>; trainCount: number }>();
  const cityCounts = new Map<string, number>();
  core.rail?.stationsById?.forEach((station, stationId) => {
    const current = stationsByName.get(station.name) || { networkIds: new Set<string>(), trainCount: 0 };
    if (station.networkId) current.networkIds.add(station.networkId);
    current.trainCount += stationTrainCounts.get(stationId) || 0;
    stationsByName.set(station.name, current);
    const cityName = String(station.cityName || '').trim();
    if (cityName) cityCounts.set(cityName, (cityCounts.get(cityName) || 0) + 1);
  });
  return {
    trains,
    stations: Array.from(stationsByName, ([value, { networkIds, trainCount }]) => ({
      value,
      trainCount,
      description: [Array.from(networkIds).sort().join(' / '), buildStationSuggestionDescription(trainCount)]
        .filter(Boolean).join(' · '),
    })),
    cities: Array.from(cityCounts, ([value, stationCount]) => ({ value, stationCount })),
  };
}

/**
 * 功能：复用同一 core 的索引，在启动装配或替换数据集合后重建。
 * 输入：core 身份及其站点、列车和拼音 Map 身份；这些集合装配后视作只读。
 * 输出：当前数据集的搜索索引。
 * 副作用：更新弱引用缓存；普通输入编辑不重新扫描全部停站。
 */
function getSearchSuggestionIndex(core: SearchSuggestionCore): SearchSuggestionIndex {
  const stationsById = core.rail?.stationsById;
  const trainsMap = core.trains?.trainsMap;
  const stationPinyinByName = core.trains?.stationPinyinByName;
  const cached = searchSuggestionIndexes.get(core);
  if (cached && cached.stationsById === stationsById && cached.trainsMap === trainsMap
    && cached.stationPinyinByName === stationPinyinByName) return cached.index;
  const index = buildSearchSuggestionIndex(core);
  searchSuggestionIndexes.set(core, { stationsById, trainsMap, stationPinyinByName, index });
  return index;
}

/**
 * 功能：判断当前 token 是否更像车次查询。
 * 副作用：无。
 * @param {string} token
 * @returns {boolean}
 */
function isTrainLikeSuggestionToken(token: string): boolean {
  const normalizedToken = normalizeSuggestionSearchText(token);
  return /^[A-Z]*\d/.test(normalizedToken) || /^[A-Z]+$/.test(normalizedToken);
}

/**
 * 功能：计算提示类型排序权重。
 * 副作用：无。
 * @param {UnifiedSearchSuggestionType} type
 * @param {boolean} isTrainLikeToken
 * @returns {number}
 */
function getSuggestionTypeOrder(type: UnifiedSearchSuggestionType, isTrainLikeToken: boolean): number {
  if (type === 'city') return 0;
  if (type === 'train') return isTrainLikeToken ? 1 : 2;
  return isTrainLikeToken ? 2 : 1;
}

/**
 * 功能：比较同类型提示项的排序优先级。
 * 副作用：无。
 * @param {{ type: UnifiedSearchSuggestionType, rank: number, value: string, stationTrainCount?: number, stationCount?: number }} left
 * @param {{ type: UnifiedSearchSuggestionType, rank: number, value: string, stationTrainCount?: number, stationCount?: number }} right
 * @returns {number}
 */
function compareSameTypeSuggestions(
  left: UnifiedSearchSuggestionCandidate,
  right: UnifiedSearchSuggestionCandidate
): number {
  if (left.type === 'station' && right.type === 'station') {
    const countDiff = (right.stationTrainCount || 0) - (left.stationTrainCount || 0);
    if (countDiff !== 0) return countDiff;
  }

  if (left.rank !== right.rank) return left.rank - right.rank;

  if (left.type === 'city' && right.type === 'city') {
    const stationCountDiff = (right.stationCount || 0) - (left.stationCount || 0);
    if (stationCountDiff !== 0) return stationCountDiff;
  }

  return suggestionNameCollator.compare(left.value, right.value);
}

/**
 * 功能：构建搜索、路径与中转输入的候选，按调用方支持的类型匹配。
 * 副作用：首次查询或数据集合替换时缓存搜索索引；不修改 core。
 * @param {{
 *   core?: {
 *     rail?: { stationsById?: ReadonlyMap<string, StationRecord> },
 *     trains?: { trainsMap?: ReadonlyMap<string, SearchTrainRecord> } | null,
 *   } | null,
 *   query?: string,
 *   limit?: number,
 *   types?: readonly UnifiedSearchSuggestionType[],
 * }} params
 * @returns {UnifiedSearchSuggestion[]}
 */
export function buildUnifiedSearchSuggestions(
  params: UnifiedSearchSuggestionsParams = {}
): UnifiedSearchSuggestion[] {
  const {
    core = null,
    query = '',
    limit = DEFAULT_UNIFIED_SEARCH_SUGGESTION_LIMIT,
    types = ['train', 'station', 'city'],
  } = params;
  const suggestionLimit = Number.isFinite(limit) && limit > 0
    ? Math.floor(limit)
    : DEFAULT_UNIFIED_SEARCH_SUGGESTION_LIMIT;
  const { prefix, token, hasStationPrefix } = getUnifiedSearchActiveToken(query);
  if (!core || !token || suggestionLimit <= 0) return [];
  const selectedStationTokens = new Set(
    prefix
      .split(/[,，]/)
      .map((item) => item.trim().replace(/[+＋]$/, ''))
      .filter(Boolean),
  );

  const candidates: UnifiedSearchSuggestionCandidate[] = [];
  const isTrainLikeToken = isTrainLikeSuggestionToken(token);
  const index = getSearchSuggestionIndex(core);

  if (types.includes('train') && !hasStationPrefix) {
    index.trains.forEach(({ trainId, value, searchNames, description }) => {
      const ranks = searchNames
        .map((searchName) => getSuggestionMatchRank(searchName, token))
        .filter((item) => item >= 0);
      const rank = ranks.length > 0 ? Math.min(...ranks) : -1;
      if (rank < 0) return;
      candidates.push({
        type: 'train',
        typeLabel: '车次',
        value,
        inputValue: value,
        trainId,
        description,
        rank,
        typeOrder: getSuggestionTypeOrder('train', isTrainLikeToken),
      });
    });
  }

  index.stations.forEach(({ value, trainCount, description }) => {
    if (!types.includes('station')) return;
    if (selectedStationTokens.has(value)) return;
    const rank = getStationSuggestionMatchRank(value, token, core.trains?.stationPinyinByName);
    if (rank < 0) return;
    candidates.push({
      type: 'station',
      typeLabel: '车站',
      value,
      inputValue: `${prefix}${value}`,
      description,
      rank,
      stationTrainCount: trainCount,
      typeOrder: getSuggestionTypeOrder('station', isTrainLikeToken),
    });
  });

  index.cities.forEach(({ value, stationCount }) => {
    if (!types.includes('city')) return;
    if (selectedStationTokens.has(value)) return;
    const rank = getStationSuggestionMatchRank(value, token, core.trains?.stationPinyinByName);
    if (rank < 0) return;
    candidates.push({
      type: 'city',
      typeLabel: '城市',
      value,
      inputValue: `${prefix}${value}+`,
      description: `${stationCount} 个车站`,
      rank,
      stationCount,
      typeOrder: getSuggestionTypeOrder('city', isTrainLikeToken),
    });
  });

  return candidates
    .sort((left, right) => {
      if (left.typeOrder !== right.typeOrder) return left.typeOrder - right.typeOrder;
      return compareSameTypeSuggestions(left, right);
    })
    .slice(0, suggestionLimit)
    .map(({ type, typeLabel, value, inputValue, trainId, description }) => ({
      type,
      typeLabel,
      value,
      inputValue,
      ...(trainId ? { trainId } : {}),
      ...(description ? { description } : {}),
    }));
}
