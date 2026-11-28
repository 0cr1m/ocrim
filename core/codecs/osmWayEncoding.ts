import type { WayTagMap } from '../types.ts';

/** 发布时省略线路的空邻边、双向标记和空名称；运行时按此版本恢复。 */
export const OSM_WAY_DEFAULTS_ENCODING = 'omit-empty-v1';
export type OsmWayDefaultsEncoding = 'legacy' | typeof OSM_WAY_DEFAULTS_ENCODING;

interface WayDefaultFields extends Record<string, unknown> {
  tags?: WayTagMap;
  neighbour?: number[];
  oneway?: number;
}

interface DecodedWayDefaults {
  tags: WayTagMap;
  neighbour: number[];
  oneway: number;
}

/** 判断协议对象；数组、null 和原始值均不是对象记录，无副作用。 */
function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * 功能：读取 OSM 根对象的默认字段编码标记。
 * 输入：含可选 metadata.wayDefaultsEncoding 的对象；输出：legacy 或 omit-empty-v1。
 * 副作用：无；缺省标记兼容旧格式，根节点、metadata 或未知标记无效时抛错。
 */
export function getOsmWayDefaultsEncoding(dataRoot: unknown): OsmWayDefaultsEncoding {
  if (!isRecord(dataRoot)) throw new Error('OSM 数据根节点必须是对象');
  const metadata = dataRoot.metadata;
  if (metadata === undefined) return 'legacy';
  if (!isRecord(metadata)) throw new Error('OSM 数据 metadata 必须是对象');
  const encoding = metadata.wayDefaultsEncoding;
  if (encoding === undefined) return 'legacy';
  if (encoding === OSM_WAY_DEFAULTS_ENCODING) return encoding;
  throw new Error(`未知 OSM 默认字段编码: ${String(encoding)}`);
}

/**
 * 功能：检查协议涉及的显式字段，保留其他标签、几何和拓扑字段。
 * 输入：未知线路、错误定位和是否允许 tags 缺省；输出：原线路的收窄引用。
 * 副作用：无；显式名称须为字符串、邻边须为非负安全 ID 数组、方向须为有限数值。
 * 边界：只有 legacy 发布检查允许缺少 tags；已编码线路必须包含 tags 对象。
 */
function validateWayDefaultFields(way: unknown, contextLabel: string, allowMissingTags: boolean): WayDefaultFields {
  if (!isRecord(way)) throw new Error(`${contextLabel} 必须是对象`);
  if (!isRecord(way.tags)) {
    if (!allowMissingTags || Object.hasOwn(way, 'tags')) {
      throw new Error(`${contextLabel} 的 tags 必须是对象`);
    }
  } else if (Object.hasOwn(way.tags, 'name') && typeof way.tags.name !== 'string') {
    throw new Error(`${contextLabel} 的 tags.name 必须是字符串`);
  }
  if (Object.hasOwn(way, 'neighbour')) {
    if (!Array.isArray(way.neighbour)) throw new Error(`${contextLabel} 的 neighbour 必须是数组`);
    for (const id of way.neighbour) {
      if (!Number.isSafeInteger(id) || id < 0) {
        throw new Error(`${contextLabel} 的 neighbour 必须包含非负安全 ID`);
      }
    }
  }
  if (Object.hasOwn(way, 'oneway') && (typeof way.oneway !== 'number' || !Number.isFinite(way.oneway))) {
    throw new Error(`${contextLabel} 的 oneway 必须是有限数值`);
  }
  return way as WayDefaultFields;
}

/**
 * 功能：判断旧格式线路是否显式包含全部默认字段，供整份数据决定是否编码。
 * 输入：未知线路及可选错误定位；输出：是否含 neighbour、oneway 和 tags.name。
 * 副作用：无；缺省字段返回 false，畸形显式字段抛错，避免用压缩回退掩盖坏数据。
 */
export function hasCanonicalOsmWayDefaults(way: unknown, contextLabel = 'OSM 线路'): boolean {
  const record = validateWayDefaultFields(way, contextLabel, true);
  return record.tags !== undefined && Object.hasOwn(record.tags, 'name')
    && Object.hasOwn(record, 'neighbour') && Object.hasOwn(record, 'oneway');
}

/**
 * 功能：从完整旧格式线路创建仅省略三类默认值的新发布对象。
 * 输入：显式含全部默认字段的线路；输出：独立线路和标签对象，其余只读字段保持原引用。
 * 副作用：无；缺省或畸形字段抛错，非空邻边、非零方向和非空名称原样保留。
 */
export function encodeOsmWayDefaults(way: unknown, contextLabel = 'OSM 线路'): Record<string, unknown> {
  if (!hasCanonicalOsmWayDefaults(way, contextLabel)) {
    throw new Error(`${contextLabel} 缺少完整默认字段，不能编码`);
  }
  const record = way as WayDefaultFields;
  const tags = { ...record.tags };
  const output: Record<string, unknown> = { ...record, tags };
  if (record.neighbour!.length === 0) delete output.neighbour;
  if (Object.is(record.oneway, 0)) delete output.oneway;
  if (tags.name === '') delete tags.name;
  return output;
}

/**
 * 功能：恢复新版发布线路中允许省略的默认字段。
 * 输入：omit-empty-v1 线路及可选错误定位；输出：独立标签、邻边数组和方向数值。
 * 副作用：无；省略值准确恢复为 name: ''、neighbour: [] 和 oneway: 0。
 * 边界：只由已验证新版标记的消费者调用；畸形显式字段抛错，不改变旧格式缺省语义。
 */
export function decodeOsmWayDefaults(way: unknown, contextLabel = 'OSM 线路'): DecodedWayDefaults {
  const record = validateWayDefaultFields(way, contextLabel, false);
  return {
    tags: { name: '', ...record.tags },
    neighbour: record.neighbour ? [...record.neighbour] : [],
    oneway: record.oneway ?? 0,
  };
}
