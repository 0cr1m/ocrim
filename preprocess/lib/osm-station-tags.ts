export type OsmStationTagMap = Record<string, string | number | boolean | undefined>;

/** 包含独立站台几何的下载缓存版本；旧缓存需重新获取或从本地 PBF 重建。 */
export const OSM_PLATFORM_DATA_VERSION = 1;

/**
 * 功能：识别有站台标签的对象，不要求名称或 stop_area 归属。
 * 输入：OSM 标签；缺失时不匹配。
 * 输出：普通铁路站台标签匹配时返回 true。
 * 副作用：无。
 */
export function isIncludedPlatform(tags: OsmStationTagMap | undefined): boolean {
  return (tags?.railway === 'platform' || tags?.public_transport === 'platform')
    && !hasExcludedStationTags(tags);
}

/**
 * 功能：判断 OSM 标签是否属于需要排除的地铁、单轨、缆索或轻轨对象。
 * 输入：OSM 标签；标签缺失时视为不排除。
 * 输出：命中任一排除条件时返回 true。
 * 副作用：无。
 */
export function hasExcludedStationTags(tags: OsmStationTagMap | undefined): boolean {
  return /subway|monorail/.test(String(tags?.station || ''))
    || tags?.subway === 'yes'
    || tags?.monorail === 'yes'
    || tags?.funicular === 'yes'
    || tags?.light_rail === 'yes';
}

/**
 * 功能：判断 OSM relation 是否为未被排除的公共交通 stop_area。
 * 输入：OSM 标签；标签缺失时返回 false。
 * 输出：同时具有 `type=public_transport` 和 `public_transport=stop_area` 且未命中排除条件时返回 true。
 * 副作用：无。
 */
export function isIncludedPublicTransportStopArea(tags: OsmStationTagMap | undefined): boolean {
  return tags?.type === 'public_transport'
    && tags.public_transport === 'stop_area'
    && !hasExcludedStationTags(tags);
}
