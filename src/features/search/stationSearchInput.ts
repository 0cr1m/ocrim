/** 搜索输入分类与站点队列编辑；不依赖 Vue 或地图运行时。 */
import { CURRENT_RAIL_SYSTEM_PROFILE, isValidTrainReference } from '../../../core/rules.ts';


type UnifiedSearchAction =
  | { kind: 'empty' }
  | { kind: 'train', trainReference: string }
  | { kind: 'station', stations: string[][] };
/**
 * 功能：把站点输入按逗号切分为站点分组（支持中英文逗号）。
 * 副作用：无。
 * @param {string} input
 * @returns {string[][]}
 */
export function decodeStationGroupsInput(input: string): string[][] {
  return input.split(/[,，]/).map((s) => [s.trim()]);
}

/**
 * 功能：把车站或城市候选确认为有序查询中的一站，并为下一站保留输入位置。
 * 副作用：无。
 * @param {string} inputValue
 * @returns {string}
 */
export function buildQueuedStationInput(inputValue: string): string {
  const value = String(inputValue || '').trim().replace(/[,，]+\s*$/, '');
  return value ? `${value}，` : '';
}

/**
 * 功能：分离已确认站点与末尾草稿，保留草稿原文。
 * 副作用：无；无逗号时整个输入均视作草稿，不抛出异常。
 * @param {string} input 已确认站点后带中英文逗号的搜索输入。
 * @returns {{ stations: string[], draft: string }} 队列和未确认文本。
 */
function splitStationQueue(input: string): { stations: string[]; draft: string } {
  const separator = Math.max(input.lastIndexOf(','), input.lastIndexOf('，'));
  return {
    stations: input.slice(0, separator + 1).split(/[,，]/).map((value) => value.trim()).filter(Boolean),
    draft: input.slice(separator + 1),
  };
}

/**
 * 功能：移除指定标签并保留其余顺序、末尾草稿和已确认标记。
 * 副作用：无；无效或越界索引返回原输入，不抛出异常。
 * @param {string} input 搜索输入。
 * @param {number} index 要删除的标签索引。
 * @returns {string} 删除后的搜索输入。
 */
export function removeQueuedStation(input: string, index: number): string {
  const { stations, draft } = splitStationQueue(input);
  if (!Number.isInteger(index) || index < 0 || index >= stations.length) return input;
  stations.splice(index, 1);
  return stations.length ? `${stations.join('，')}，${draft}` : draft;
}

/**
 * 功能：将标签插入目标索引，其余标签依次移动，并保留未确认草稿。
 * 副作用：无；相同、无效或越界索引返回原输入，不抛出异常。
 * @param {string} input 搜索输入。
 * @param {number} from 原标签索引。
 * @param {number} to 移动后的标签索引。
 * @returns {string} 重排后的搜索输入。
 */
export function moveQueuedStation(input: string, from: number, to: number): string {
  const { stations, draft } = splitStationQueue(input);
  if (!Number.isInteger(from) || !Number.isInteger(to) || from === to
    || from < 0 || to < 0 || from >= stations.length || to >= stations.length) return input;
  const station = stations.splice(from, 1)[0]!;
  stations.splice(to, 0, station);
  return `${stations.join('，')}，${draft}`;
}

/**
 * 功能：将统一搜索框输入分类为车次查询或站点查询动作。
 * 副作用：无。
 * @param {string} input
 * @returns {UnifiedSearchAction}
 */
export function classifyUnifiedSearchInput(input: string): UnifiedSearchAction {
  const query = input.trim();
  if (!query) return { kind: 'empty' };
  const normalizedQuery = query.toUpperCase();

  if (isValidTrainReferenceInput(normalizedQuery)) {
    return {
      kind: 'train',
      trainReference: normalizedQuery,
    };
  }

  const stations = decodeStationGroupsInput(query)
    .filter((group) => Boolean(group[0]?.trim()));
  return stations.length > 0
    ? { kind: 'station', stations }
    : { kind: 'empty' };
}

/**
 * 功能：校验输入是否符合支持的车次号格式。
 * 副作用：无。
 * @param {string} trainReference
 * @returns {boolean}
 */
export function isValidTrainReferenceInput(trainReference: string): boolean {
  return isValidTrainReference(trainReference, CURRENT_RAIL_SYSTEM_PROFILE);
}
