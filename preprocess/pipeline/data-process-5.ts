import { withTrainScheduleMetadata } from '../lib/schedule.ts';
import type { StationMap } from '../contracts.ts';
import { readJSON, writeJSON, writeFileAtomic } from '../lib/json-io.ts';
import { DEFAULT_BROTLI_QUALITY, getTodayDateStr, parsePublishOptions, type BrotliQuality } from '../lib/pipeline-options.ts';
import { PROJECTS_DIRECTORY, PUBLISHED_DIRECTORY } from '../../config/paths.mts';
// TEMP_RAILGO_GEOMETRY：临时参考几何的唯一发布接入，见同名文件与文档。
import { withTemporaryRailgoGeometry } from '../lib/temporary-railgo-geometry.ts';
import { withRailgoTrainNumbers } from '../lib/railgo-train-numbers.ts';
/** 阶段 5：阶段算法保留在本文件，通用 I/O、参数和数据契约共用。 */
import {
  decodeTrainRoute,
  prepareTrainRoutes,
  encodeTrainRouteSegmentDictionary,
  getTrainRouteEncoding,
  TRAIN_ROUTE_PATH_ENCODING,
  encodeTrainRoutePaths,
  getOsmWayDefaultsEncoding,
  hasCanonicalOsmWayDefaults,
  encodeOsmWayDefaults,
  decodeOsmWayDefaults,
  OSM_WAY_DEFAULTS_ENCODING,
  encodeTrainServiceCalendar,
  isValidTrainScheduleEntryKey,
  prepareTrainServiceCalendar,
} from '../../core/codecs.ts';

import { createTrainId } from '../../core/rules.ts';

import type { CoreRuntime, TrainsCore, RawTrainScheduleMap, RoutePathItem } from '../../core/index.ts';

import { createCoreFromOsmData, replaceTrainsAsync } from '../../core/index.ts';

import fs from 'node:fs';

import { isDeepStrictEqual } from 'node:util';

import { isVersionedDataAssetPath } from '../../core/codecs.ts';

import { addTraditionalDict, pinyin } from 'pinyin-pro';

import TraditionalDict from '@pinyin-pro/data/traditional.json' with { type: 'json' };
import { encodeOsmHybrid, decodeOsmHybrid } from '../../core/codecs.ts';

import crypto from 'node:crypto';

import zlib from 'node:zlib';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

// 时刻表元数据与拼音资料

type UnknownRecord = Record<string, unknown>;

function isUnknownRecord(value: unknown): value is UnknownRecord {
    return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

export interface PublishedStationPinyinAliases {
  full?: string;
  initials?: string;
}

/**
 * 功能：规范化车站拼音搜索键。
 * 输入：任意来源字段值。
 * 输出：小写且不含常见分隔符的拼音；非字符串或空值返回空字符串。
 * 副作用：无。
 */
function normalizeStationPinyinValue(value: unknown): string {
  if (typeof value !== 'string') return '';
  return value.trim().toLowerCase().replace(/[\s'’_-]+/g, '');
}

/**
 * 功能：从单条车站信息中提取全拼与首字母。
 * 输入：车站信息对象，兼容现有多种字段名。
 * 输出：至少包含一种拼音的搜索键；都缺失时返回 null。
 * 副作用：无。
 */
function buildStationPinyinAliases(value: UnknownRecord): PublishedStationPinyinAliases | null {
  const full = normalizeStationPinyinValue(value.pinyin ?? value.fullPinyin);
  const initials = normalizeStationPinyinValue(
    value.pinyin_short ?? value.pinyinShort ?? value.shortPinyin ?? value.initials,
  );
  if (!full && !initials) return null;
  return {
    ...(full ? { full } : {}),
    ...(initials ? { initials } : {}),
  };
}

/**
 * 功能：从对象或数组格式的车站资料构建按名称索引的拼音搜索表。
 * 输入：下载器生成的车站信息对象或车站条目数组。
 * 输出：车站名到可用拼音搜索键的字典。
 * 边界：没有拼音的车站会被跳过，不影响中文名称搜索。
 * 副作用：无。
 */
export function buildStationPinyinMap(
  stationInfoData: unknown,
): Record<string, PublishedStationPinyinAliases> {
  const stationPinyinByName: Record<string, PublishedStationPinyinAliases> = {};

  if (Array.isArray(stationInfoData)) {
    for (const item of stationInfoData) {
      if (!isUnknownRecord(item)) continue;
      const name = typeof item.name === 'string' ? item.name.trim() : '';
      const aliases = buildStationPinyinAliases(item);
      if (name && aliases) stationPinyinByName[name] = aliases;
    }
    return stationPinyinByName;
  }

  if (!isUnknownRecord(stationInfoData)) return stationPinyinByName;
  for (const [name, value] of Object.entries(stationInfoData)) {
    if (!name || !isUnknownRecord(value)) continue;
    const aliases = buildStationPinyinAliases(value);
    if (aliases) stationPinyinByName[name] = aliases;
  }
  return stationPinyinByName;
}

/**
 * 功能：合并多个车站资料文件中的拼音搜索表。
 * 输入：按优先级排列的车站资料文件路径。
 * 输出：合并后的拼音字典及实际读取的路径。
 * 边界：靠前文件优先，后续文件只补齐缺失字段；不存在的文件会被跳过。
 * 副作用：读取文件。
 */
export function loadMergedStationPinyinMap(
  filePaths: string[],
): { stationPinyinByName: Record<string, PublishedStationPinyinAliases>; loadedPaths: string[] } {
  const stationPinyinByName: Record<string, PublishedStationPinyinAliases> = {};
  const loadedPaths: string[] = [];

  for (const filePath of filePaths) {
    if (!fs.existsSync(filePath)) continue;
    const nextMap = buildStationPinyinMap(readJSON(filePath));
    loadedPaths.push(filePath);
    for (const [stationName, aliases] of Object.entries(nextMap)) {
      const current = stationPinyinByName[stationName] || {};
      stationPinyinByName[stationName] = {
        ...(current.full || aliases.full ? { full: current.full || aliases.full } : {}),
        ...(current.initials || aliases.initials
          ? { initials: current.initials || aliases.initials }
          : {}),
      };
    }
  }

  return { stationPinyinByName, loadedPaths };
}

// Brotli 压缩与原子发布

export interface VersionedBrotliAsset { path: string; hash: string; size: number }

export interface PreparedBrotliAsset { assetName: string; asset: VersionedBrotliAsset; compressedData: Uint8Array }

/**
 * 函数：escapeRegExp
 * 输入：
 * - value: string
 * 输出：
 * - 返回值: string
 */
function escapeRegExp(value: string): string {
    return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * 函数：buildVersionedBrotliFileName
 * 输入：
 * - assetName: string
 * - hash: string
 * 输出：
 * - 返回值: string
 */
function buildVersionedBrotliFileName(assetName: string, hash: string, format: 'json' | 'bin'): string {
    const baseName = assetName.endsWith('.json')
        ? assetName.slice(0, -'.json'.length)
        : assetName;
    return `${baseName}.${hash}.${format}.br`;
}

/**
 * 函数：cleanupOldVersionedBrotliFiles
 * 输入：
 * - baseDir: string
 * - assetName: string
 * - keepFileName: string
 * 输出：
 * - 返回值: void
 */
function cleanupOldVersionedBrotliFiles(baseDir: string, assetName: string, keepFileName: string): void {
    if (!fs.existsSync(baseDir)) return;

    const baseName = assetName.endsWith('.json')
        ? assetName.slice(0, -'.json'.length)
        : assetName;
    const versionedPattern = new RegExp(`^${escapeRegExp(baseName)}\\.[0-9a-f]{12}\\.(?:json|bin)\\.br$`);

    for (const fileName of fs.readdirSync(baseDir)) {
        if (fileName === keepFileName || !versionedPattern.test(fileName)) continue;
        fs.unlinkSync(path.join(baseDir, fileName));
    }
}

/**
 * 函数：cleanupLegacyBrotliFile
 * 输入：
 * - baseDir: string
 * - assetName: string
 * 输出：
 * - 返回值: void
 */
function cleanupLegacyBrotliFile(baseDir: string, assetName: string): void {
    const legacyFilePath = path.join(baseDir, `${assetName}.br`);
    if (fs.existsSync(legacyFilePath)) {
        fs.unlinkSync(legacyFilePath);
    }
}

/**
 * 功能：将已校验数据压缩为版本资源，尚不写盘。
 * 输入：逻辑资源名、JSON 数据和 Brotli 级别。
 * 输出：文件名、hash、大小与待写入的压缩内容。
 * 边界与异常：序列化或压缩失败直接抛错，既有发布文件保持原样。
 * 副作用：无。
 */
export function prepareVersionedBrotli(
    assetName: string,
    data: unknown,
    quality: BrotliQuality = DEFAULT_BROTLI_QUALITY,
): PreparedBrotliAsset {
    const jsonData = JSON.stringify(data);
    if (jsonData === undefined) throw new Error(`Cannot serialize Brotli asset ${assetName}`);
    return prepareVersionedBrotliBytes(assetName, Buffer.from(jsonData), 'json', quality);
}

/**
 * 功能：把已校验的发布字节压缩一次，并计算内容寻址文件名；尚不写盘。
 * 输入：逻辑 JSON 名、原始字节、json/bin 格式及压缩级别；输出：待提交的资源。
 * 副作用：无；bin 只用于 OSM，非法文件名或格式、压缩失败时抛错，保留旧发布。
 */
export function prepareVersionedBrotliBytes(
    assetName: string,
    bytes: Uint8Array,
    format: 'json' | 'bin',
    quality: BrotliQuality = DEFAULT_BROTLI_QUALITY,
): PreparedBrotliAsset {
    if (!/^[A-Za-z0-9_-]+\.json$/.test(assetName)
        || (format !== 'json' && format !== 'bin')
        || (format === 'bin' && assetName !== 'OSM.json')) {
        throw new Error(`Invalid Brotli asset format: ${assetName} (${format})`);
    }
    const compressedData = zlib.brotliCompressSync(bytes, {
        params: {
            [zlib.constants.BROTLI_PARAM_QUALITY]: quality,
        },
    });
    const hash = crypto.createHash('sha256').update(compressedData).digest('hex').slice(0, 12);
    const fileName = buildVersionedBrotliFileName(assetName, hash, format);
    return {
        assetName,
        asset: { path: fileName, hash, size: compressedData.length },
        compressedData,
    };
}

/**
 * 功能：先写齐本次版本资源，再原子切换清单，最后清理旧版本。
 * 输入：发布目录、已准备好的资源与完整清单。
 * 输出：无。
 * 边界与异常：资源或清单写入失败时旧清单和旧资源均保留；未被清单引用的新文件可供重试复用。
 * 副作用：写入发布文件，成功切换清单后删除同类旧版本与旧式非版本化文件。
 */
export function publishVersionedBrotliAssets(
    baseDir: string,
    assets: PreparedBrotliAsset[],
    manifest: unknown,
): void {
    fs.mkdirSync(baseDir, { recursive: true });
    for (const { asset, compressedData } of assets) {
        const filePath = path.join(baseDir, asset.path);
        writeFileAtomic(filePath, compressedData);
        console.log(`Writing ${filePath} File size: ${(asset.size / 1e6).toFixed(2)} MB`);
    }
    writeJSON(path.join(baseDir, 'data-manifest.json'), manifest);
    for (const { assetName, asset } of assets) {
        cleanupOldVersionedBrotliFiles(baseDir, assetName, asset.path);
        cleanupLegacyBrotliFile(baseDir, assetName);
    }
}

// 缺失车站拼音补全

type PinyinSourceRecord = Record<string, unknown>;

export interface SupplementedStationPinyinMap {
  stationPinyinByName: Record<string, PublishedStationPinyinAliases>;
  generatedStationCount: number;
}

addTraditionalDict(TraditionalDict);

/**
 * 功能：判断输入是否为普通对象。
 * 输入：未知值。
 * 输出：普通对象类型保护结果。
 * 副作用：无。
 */
function isPinyinSourceRecord(value: unknown): value is PinyinSourceRecord {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

/**
 * 功能：使用外部字典为一个中文车站名生成无声调全拼和首字母。
 * 输入：车站展示名，可包含简体或繁体汉字。
 * 输出：至少生成一个搜索键时返回拼音别名，否则返回 null。
 * 边界：非汉字会被忽略；繁体字使用 @pinyin-pro/data 官方映射表辅助识别。
 * 副作用：无。
 */
export function generateStationPinyinAliases(
  stationName: string,
): PublishedStationPinyinAliases | null {
  const name = stationName.trim();
  if (!name) return null;
  const commonOptions = {
    toneType: 'none' as const,
    separator: '',
    nonZh: 'removed' as const,
    traditional: true,
    v: true,
  };
  const full = pinyin(name, commonOptions).toLowerCase();
  const initials = pinyin(name, {
    ...commonOptions,
    pattern: 'first',
  }).toLowerCase();
  if (!full && !initials) return null;
  return {
    ...(full ? { full } : {}),
    ...(initials ? { initials } : {}),
  };
}

/**
 * 功能：收集实际发布车次停靠的全部车站展示名。
 * 输入：trains-1.json 对象。
 * 输出：去重后的非空车站名集合。
 * 边界：忽略 metadata、拼音索引和结构不完整的车次或停靠记录。
 * 副作用：无。
 */
function collectTrainStationNames(trainSchedule: PinyinSourceRecord): Set<string> {
  const stationNames = new Set<string>();
  for (const [trainId, train] of Object.entries(trainSchedule)) {
    if (trainId === 'metadata' || trainId === 'stationPinyinByName') continue;
    if (!isPinyinSourceRecord(train) || !Array.isArray(train.stops)) continue;
    for (const stop of train.stops) {
      if (!isPinyinSourceRecord(stop) || typeof stop.station !== 'string') continue;
      const stationName = stop.station.trim();
      if (stationName) stationNames.add(stationName);
    }
  }
  return stationNames;
}

/**
 * 功能：为数据源没有提供拼音的实际停靠车站补全搜索键。
 * 输入：发布车次对象，以及从 station_info 等文件读取的高优先级拼音表。
 * 输出：补全后的拼音表和至少补过一个字段的车站数量。
 * 边界：已有字段始终优先，外部库只补缺失字段；无法识别的名称保持缺失。
 * 副作用：无，不修改输入对象。
 */
export function supplementStationPinyinMap(
  trainSchedule: PinyinSourceRecord,
  sourceMap: Record<string, PublishedStationPinyinAliases>,
): SupplementedStationPinyinMap {
  const stationPinyinByName = Object.fromEntries(
    Object.entries(sourceMap).map(([stationName, aliases]) => [stationName, { ...aliases }]),
  );
  let generatedStationCount = 0;

  for (const stationName of collectTrainStationNames(trainSchedule)) {
    const current = stationPinyinByName[stationName] || {};
    if (current.full && current.initials) continue;
    const generated = generateStationPinyinAliases(stationName);
    if (!generated) continue;
    const full = current.full || generated.full;
    const initials = current.initials || generated.initials;
    if (!full && !initials) continue;
    stationPinyinByName[stationName] = {
      ...(full ? { full } : {}),
      ...(initials ? { initials } : {}),
    };
    generatedStationCount += 1;
  }

  return { stationPinyinByName, generatedStationCount };
}

// 本阶段处理与命令行入口

type ProcessWayRecord = Record<string, unknown>;

type PlainRecord = Record<string, unknown>;

const STATION_PINYIN_FIELD = 'stationPinyinByName';

interface ProcessData5 {
  ways: ProcessWayRecord[];
  stations?: StationMap;
  metadata?: PlainRecord;
  [k: string]: unknown;
}

interface DataManifestAsset extends Record<string, unknown> {
  metadata: PlainRecord;
}

interface DataManifestOutput {
  version: number;
  assets: Record<string, DataManifestAsset>;
}

/**
 * 功能：校验发布站点字典以唯一 id 为键，name 只作为可重复展示字段。
 * 边界：不接受缺少新字段的旧数据格式。
 * 副作用：无。
 */
export function validatePublishedStationMap(value: unknown, label: string): void {
  if (!isRecord(value)) throw new Error(`${label} 必须是站点字典`);
  const ids = new Set<string>();
  for (const [key, station] of Object.entries(value)) {
    if (!isRecord(station) || typeof station.id !== 'string' || !station.id.trim()) {
      throw new Error(`${label}.${key} 缺少非空 id`);
    }
    if (typeof station.name !== 'string') {
      throw new Error(`${label}.${key} 缺少 name`);
    }
    if (key !== station.id) {
      throw new Error(`${label}.${key} 的字典 key 与 id 不一致`);
    }
    if (ids.has(station.id)) throw new Error(`${label} 存在重复 id: ${station.id}`);
    ids.add(station.id);
  }
}

/**
 * 功能：校验发布时刻表以唯一车次 id 为键，并保留可重复的展示名 name。
 * 边界：metadata 不作为车次处理；不补全旧车次或停靠格式。
 * 副作用：无。
 */
export function validatePublishedTrainSchedule(value: unknown): void {
  if (!isRecord(value)) throw new Error('trains.json 必须是车次字典');
  const stationPinyinByName = value[STATION_PINYIN_FIELD];
  if (stationPinyinByName !== undefined) {
    if (!isRecord(stationPinyinByName)) {
      throw new Error(`${STATION_PINYIN_FIELD} 必须是车站拼音字典`);
    }
    for (const [stationName, aliases] of Object.entries(stationPinyinByName)) {
      if (!stationName.trim() || !isRecord(aliases)) {
        throw new Error(`${STATION_PINYIN_FIELD} 包含无效车站条目`);
      }
      const full = aliases.full;
      const initials = aliases.initials;
      if ((full !== undefined && typeof full !== 'string')
        || (initials !== undefined && typeof initials !== 'string')
        || (!String(full || '').trim() && !String(initials || '').trim())) {
        throw new Error(`${STATION_PINYIN_FIELD}.${stationName} 缺少有效拼音`);
      }
    }
  }
  const ids = new Set<string>();
  const serviceCalendar = prepareTrainServiceCalendar(value);
  for (const [trainId, train] of Object.entries(value)) {
    if (trainId === 'metadata' || trainId === STATION_PINYIN_FIELD || trainId === 'routeSegments' || trainId === 'serviceCalendar') continue;
    if (!isRecord(train) || !Array.isArray(train.stops)) {
      throw new Error(`车次 ${trainId} 缺少 stops`);
    }
    if (typeof train.id !== 'string' || !train.id.trim()) {
      throw new Error(`车次 ${trainId} 缺少非空 id`);
    }
    if (typeof train.name !== 'string') {
      throw new Error(`车次 ${trainId} 缺少 name`);
    }
    if (typeof train.network !== 'string' || !train.network.trim()) {
      throw new Error(`车次 ${trainId} 缺少非空 network`);
    }
    const allowsVariants = serviceCalendar !== null || train.rundays !== undefined || train.serviceDays !== undefined;
    if (allowsVariants ? !isValidTrainScheduleEntryKey(trainId, train.id) : trainId !== train.id) {
      throw new Error(`车次 ${trainId} 的字典 key 与 id 不一致`);
    }
    if (createTrainId(train.network, train.name) !== train.id) {
      throw new Error(`车次 ${trainId} 的 id 与 network/name 不一致`);
    }
    if (!allowsVariants) {
      if (ids.has(train.id)) throw new Error(`trains.json 存在重复 id: ${train.id}`);
      ids.add(train.id);
    }
    train.stops.forEach((stop, index) => {
      if (!isRecord(stop) || typeof stop.stationId !== 'string' || !stop.stationId.trim()) {
        throw new Error(`车次 ${trainId} 第 ${index + 1} 个停靠点缺少 stationId`);
      }
      if (typeof stop.station !== 'string') {
        throw new Error(`车次 ${trainId} 第 ${index + 1} 个停靠点缺少 station 展示名`);
      }
    });
  }
}

function splitValidationLayers(trainsData: PlainRecord): Array<{
  layerInput: PlainRecord;
  entryKeyByTrainId: Map<string, string>;
}> {
  const baseMetadata = getPlainMetadata(trainsData);
  delete baseMetadata.serviceCalendarEncoding;
  const sharedFields: PlainRecord = {
    ...(Object.keys(baseMetadata).length > 0 ? { metadata: baseMetadata } : {}),
    ...(Object.hasOwn(trainsData, 'routeSegments') ? { routeSegments: trainsData.routeSegments } : {}),
    ...(Object.hasOwn(trainsData, STATION_PINYIN_FIELD) ? { [STATION_PINYIN_FIELD]: trainsData[STATION_PINYIN_FIELD] } : {}),
  };
  const layers: Array<{ layerInput: PlainRecord; entryKeyByTrainId: Map<string, string> }> = [];
  for (const [entryKey, train] of Object.entries(trainsData)) {
    if (entryKey === 'metadata' || entryKey === STATION_PINYIN_FIELD || entryKey === 'routeSegments' || entryKey === 'serviceCalendar') continue;
    if (!isRecord(train) || !Array.isArray(train.stops) || typeof train.id !== 'string') continue;
    let target = layers.find((layer) => !layer.entryKeyByTrainId.has(train.id as string));
    if (!target) {
      target = { layerInput: { ...sharedFields }, entryKeyByTrainId: new Map() };
      layers.push(target);
    }
    target.layerInput[train.id] = train;
    target.entryKeyByTrainId.set(train.id, entryKey);
  }
  if (layers.length === 0) {
    return [{ layerInput: { ...sharedFields }, entryKeyByTrainId: new Map() }];
  }
  return layers;
}

/**
 * 功能：在发布提交前校验原始路径形状、共同运行时、时刻、引用与必要运行几何。
 * 输入：已完成身份校验的铁路与车次发布对象。
 * 输出：本次校验使用的铁路与全量分层车次运行时，供编码后的再次校验复用铁路数据。
 * 边界与异常：异常按车次定位并抛错；不同站且不同坐标区间要求正运行几何，
 * 同站/同坐标允许退化路径；空车次表允许发布，不执行完整路径拓扑审计。
 * 副作用：规范化生成临时运行时，复用运行时时替换其 trains；不修改发布输入或写入文件。
 */
export async function validatePublishedDataBundle(
  osmData: ProcessData5,
  trainsData: PlainRecord,
  existingCore?: CoreRuntime,
): Promise<{ core: CoreRuntime; trainsByEntryKey: Map<string, ReturnType<TrainsCore['trainsMap']['get']> & object> }> {
  const reader = prepareTrainRoutes(trainsData);
  const serviceCalendar = prepareTrainServiceCalendar(trainsData);
  // 先检查原始路径形状，避免规范化复制时仅给出缺少 map/迭代器的 TypeError。
  for (const [trainId, train] of Object.entries(trainsData)) {
    if (!isRecord(train) || !Array.isArray(train.stops)) continue;
    const route = train.route;
    const segmentCount = Math.max(0, train.stops.length - 1);
    if (!isRecord(route)) {
      throw new Error(`车次 ${trainId} 的路径区间与停站不一致`);
    }
    const decoded = decodeTrainRoute(route, reader, `车次 ${trainId} 的路径`);
    if (decoded.paths.length !== segmentCount || decoded.dists.length !== segmentCount) {
      throw new Error(`车次 ${trainId} 的路径区间与停站不一致`);
    }
  }
  const core = existingCore || createCoreFromOsmData(osmData);
  const positiveRunGeometryByWay = new Map<number, boolean>();
  /** 按运行时展开规则检查线路是否有正几何长度；结果只复用于本次发布校验。 */
  const hasPositiveRunGeometry = (wayId: number): boolean => {
    const cached = positiveRunGeometryByWay.get(wayId);
    if (cached !== undefined) return cached;
    const way = core.rail.waysMap.get(wayId);
    let length = 0;
    let previous: readonly [number, number] | undefined;
    if (way && way.len > 0) {
      for (let segmentIndex = 0; segmentIndex < way.ways.length; segmentIndex++) {
        const nodes = way.ways[segmentIndex]!.nodes;
        for (let nodeIndex = segmentIndex === 0 ? 0 : 1; nodeIndex < nodes.length; nodeIndex++) {
          const coordinate = nodes[nodeIndex]!;
          if (previous) length += Math.hypot(coordinate[0] - previous[0], coordinate[1] - previous[1]);
          previous = coordinate;
        }
      }
    }
    const result = Number.isFinite(length) && length > 0;
    positiveRunGeometryByWay.set(wayId, result);
    return result;
  };
  for (const [id, way] of core.rail.waysMap) {
    if (!Number.isFinite(way.len) || way.len < 0) throw new Error(`线路 ${id} 的长度无效`);
  }
  const trainsByEntryKey = new Map<string, NonNullable<ReturnType<TrainsCore['trainsMap']['get']>>>();
  for (const { layerInput, entryKeyByTrainId } of splitValidationLayers(trainsData)) {
    const trains = await replaceTrainsAsync(core, layerInput as RawTrainScheduleMap);
    for (const [canonicalId, train] of trains.trainsMap) {
      const entryKey = entryKeyByTrainId.get(canonicalId) ?? canonicalId;
      trainsByEntryKey.set(entryKey, train);
      for (const stop of train.stops) {
        const station = core.rail.stationsById.get(stop.stationId);
        if (!station || !Array.isArray(station.pos) || !station.pos.every(Number.isFinite)) {
          throw new Error(`车次 ${train.id} 的停站 ${stop.stationId} 不在有效铁路图中`);
        }
        if (!Number.isFinite(stop.arrive) || !Number.isFinite(stop.leave)) {
          throw new Error(`车次 ${train.id} 的停站 ${stop.stationId} 时间无效`);
        }
      }
      const route = train.route;
      // 形状与区间数已在复制前校验；规范化仅复制路径，运行时阶段只验证实际引用。
      if (!route) throw new Error(`车次 ${train.id} 的路径区间与停站不一致`);
      for (const [index, path] of route.paths.entries()) {
        if (!path.every(([id, kind]) => kind < 2 ? core.rail.waysMap.has(id) : core.rail.nodesArray[id] !== undefined)) {
          throw new Error(`车次 ${train.id} 的路径包含无效线路或节点引用`);
        }
        const fromStop = train.stops[index]!;
        const toStop = train.stops[index + 1]!;
        const fromPosition = core.rail.stationsById.get(fromStop.stationId)!.pos;
        const toPosition = core.rail.stationsById.get(toStop.stationId)!.pos;
        if (fromStop.stationId !== toStop.stationId
          && (fromPosition[0] !== toPosition[0] || fromPosition[1] !== toPosition[1])
          && !path.some(([id, kind]) => kind < 2 && hasPositiveRunGeometry(id))) {
          throw new Error(`车次 ${train.id} 第 ${index + 1} 个区间缺少可运行的正长度线路: ${fromStop.stationId} -> ${toStop.stationId}`);
        }
      }
    }
  }
  if (serviceCalendar) {
    await replaceTrainsAsync(core, trainsData as RawTrainScheduleMap);
  }
  return { core, trainsByEntryKey };
}

/**
 * 功能：将已校验的元组路线转换为体积更小的发布整数路线。
 * 输入：含完整身份、路线、日期和可选拼音的车次字典。
 * 输出：新根节点、元数据、车次和 route 对象，路径项编码为 id * 4 + kind。
 * 副作用：无，不修改下载中间产物或来源路线；其他只读字段保持原引用。
 * 边界与异常：只接受未编码路线；非法路径或不安全整数由共享协议抛错。
 */
export function buildPackedPublishedTrainSchedule(trainData: PlainRecord): PlainRecord {
  if (getTrainRouteEncoding(trainData) !== 'tuple') {
    throw new Error('发布编码的输入必须是未编码的车次路线');
  }
  const output: PlainRecord = {
    ...trainData,
    metadata: { ...getPlainMetadata(trainData), routePathEncoding: TRAIN_ROUTE_PATH_ENCODING },
  };
  for (const [trainId, train] of Object.entries(trainData)) {
    if (!isRecord(train) || !Array.isArray(train.stops)) continue;
    if (!isRecord(train.route) || !Array.isArray(train.route.paths)) {
      throw new Error(`车次 ${trainId} 缺少可编码的路径`);
    }
    output[trainId] = {
      ...train,
      route: {
        ...train.route,
        paths: encodeTrainRoutePaths(train.route.paths as RoutePathItem[][]),
      },
    };
  }
  return output;
}

/**
 * 功能：检查正式 core 解码后的路径逐项等于编码前路线。
 * 输入：编码前和编码后分别创建的车次运行时；输出：无。
 * 副作用：无；车次缺失、区间或路径项变化时按车次定位并抛错。
 */
function validateRouteEncodingRoundtrip(
  reference: Map<string, NonNullable<ReturnType<TrainsCore['trainsMap']['get']>>>,
  decoded: Map<string, NonNullable<ReturnType<TrainsCore['trainsMap']['get']>>>,
): void {
  for (const [trainId, train] of reference) {
    const sourcePaths = train.route?.paths;
    const decodedRoute = decoded.get(trainId)?.route;
    const decodedPaths = decodedRoute?.paths;
    if (!sourcePaths || !decodedPaths || sourcePaths.length !== decodedPaths.length
      || train.route?.dists.length !== decodedRoute?.dists.length
      || !train.route?.dists.every((distance, index) => distance === decodedRoute?.dists[index])
      || !sourcePaths.every((path, segment) => {
        const decodedPath = decodedPaths[segment];
        return decodedPath && path.length === decodedPath.length && path.every(([id, kind], index) => (
          id === decodedPath[index]?.[0] && kind === decodedPath[index]?.[1]
        ));
      })) {
      throw new Error(`车次 ${trainId} 的发布路径编码往返校验失败`);
    }
  }
}

/**
 * 功能：校验元组来源，再校验编码后正式 core 的引用、几何和路径往返结果。
 * 输入：铁路发布对象与已完成身份检查的原始车次对象；输出：独立的路径、距离与开行日历字典发布对象。
 * 副作用：只创建临时运行时，不写文件或修改来源；返回后不再保留两次规范化的路径。
 * 边界与异常：任意校验失败直接抛错，压缩和发布提交尚未开始。
 */
export async function buildValidatedPackedTrainSchedule(osmData: ProcessData5, trainsData: PlainRecord): Promise<PlainRecord> {
  const original = await validatePublishedDataBundle(osmData, trainsData);
  const withCalendar = encodeTrainServiceCalendar(trainsData);
  const output = encodeTrainRouteSegmentDictionary(buildPackedPublishedTrainSchedule(withCalendar));
  const roundtrip = await validatePublishedDataBundle(osmData, output, original.core);
  validateRouteEncodingRoundtrip(original.trainsByEntryKey, roundtrip.trainsByEntryKey);
  return output;
}

/**
 * 函数：getPlainMetadata
 * 输入：
 * - data: unknown
 * 输出：
 * - 返回值: Record<string, unknown>
 */
function getPlainMetadata(data: unknown): PlainRecord {
  const metadata = isRecord(data) && isRecord(data.metadata)
    ? data.metadata
    : {};
  return { ...metadata };
}

/**
 * 函数：isRecord
 * 输入：
 * - value: unknown
 * 输出：
 * - 返回值: value is PlainRecord
 */
function isRecord(value: unknown): value is PlainRecord {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * 函数：isProcessData5
 * 输入：
 * - value: unknown
 * 输出：
 * - 返回值: value is ProcessData5
 */
function isProcessData5(value: unknown): value is ProcessData5 {
  return isRecord(value)
    && Array.isArray(value.ways)
    && value.ways.every(isRecord)
    && (value.stations === undefined || isRecord(value.stations))
    && (value.metadata === undefined || isRecord(value.metadata));
}

/**
 * 函数：readProcessData5
 * 输入：
 * - filePath: string
 * 输出：
 * - 返回值: ProcessData5
 */
function readProcessData5(filePath: string): ProcessData5 {
  const data = readJSON(filePath);
  if (!isProcessData5(data)) {
    throw new Error(`${filePath} must contain an object with a ways array.`);
  }
  return data;
}

/**
 * 函数：readPlainRecordJSON
 * 输入：
 * - filePath: string
 * 输出：
 * - 返回值: PlainRecord
 */
function readPlainRecordJSON(filePath: string): PlainRecord {
  const data = readJSON(filePath);
  if (!isRecord(data)) {
    throw new Error(`${filePath} must contain a JSON object.`);
  }
  return data;
}

/**
 * 函数：buildDataProcess5Output
 * 输入：
 * - currentData: ProcessData5
 * 输出：
 * - 返回值: ProcessData5
 */
export function buildDataProcess5Output(
  currentData: ProcessData5,
  fallbackDate: string,
): ProcessData5 {
  const ways = currentData.ways.map((way) => {
    const nextWay = { ...way };
    delete nextWay.id;
    return nextWay;
  });
  const metadata = currentData.metadata
    && typeof currentData.metadata === 'object'
    && !Array.isArray(currentData.metadata)
    ? { ...currentData.metadata }
    : {};

  return {
    ...currentData,
    metadata: {
      ...metadata,
      dataFetchDate: metadata.dataFetchDate || fallbackDate,
    },
    ways,
  };
}

/**
 * 功能：仅在整份线路均含显式默认字段时，生成省略默认值的 OSM 发布对象。
 * 输入：已删除临时 ID 的旧格式 OSM；输出：新根节点、元数据、线路及标签对象。
 * 副作用：无；逐线路用共享解码器确认三个字段深度等价，几何与其他字段原样保留。
 * 边界：任一线路缺省字段或根 metadata 缺省时保留整份 legacy；重复编码、未知标记和畸形字段抛错。
 */
export function buildCompactPublishedOsmData(currentData: ProcessData5): ProcessData5 {
  if (getOsmWayDefaultsEncoding(currentData) !== 'legacy') {
    throw new Error('OSM 发布编码的输入必须是未编码的线路');
  }
  let canonical = true;
  for (const [index, way] of currentData.ways.entries()) {
    if (!hasCanonicalOsmWayDefaults(way, `OSM 线路 ${index}`)) canonical = false;
  }
  if (!canonical || currentData.metadata === undefined) return { ...currentData };
  const ways = currentData.ways.map((way, index) => {
    const label = `OSM 线路 ${index}`;
    const encoded = encodeOsmWayDefaults(way, label);
    const restored = decodeOsmWayDefaults(encoded, label);
    if (!isDeepStrictEqual(restored, { tags: way.tags, neighbour: way.neighbour, oneway: way.oneway })) {
      throw new Error(`${label} 的发布默认字段编码往返校验失败`);
    }
    return encoded;
  });
  return {
    ...currentData,
    metadata: { ...getPlainMetadata(currentData), wayDefaultsEncoding: OSM_WAY_DEFAULTS_ENCODING },
    ways,
  };
}

/**
 * 函数：buildDataManifest
 * 输入：
 * - osmAsset: Record<string, unknown>
 * - osmData: Record<string, unknown>
 * - trainsAsset: Record<string, unknown>
 * - trainData: Record<string, unknown>
 * 输出：
 * - 返回值: Record<string, unknown>
 */
export function buildDataManifest(
  osmAsset: PlainRecord,
  osmData: unknown,
  trainsAsset: PlainRecord,
  trainData: unknown
): DataManifestOutput {
  return {
    version: 1,
    assets: {
      'OSM.json': {
        ...osmAsset,
        metadata: getPlainMetadata(osmData),
      },
      'trains.json': {
        ...trainsAsset,
        metadata: getPlainMetadata(trainData),
      },
    },
  };
}

/**
 * 功能：生成最终车次发布对象，并在可用时附加去重后的车站拼音索引。
 * 输入：已完成路径计算的车次字典与可选拼音字典。
 * 输出：可校验、压缩和发布的车次数据对象。
 * 边界：拼音索引为空时不写该字段，旧数据与无拼音数据仍可正常加载。
 * 副作用：无。
 */
export function buildPublishedTrainSchedule(
  trainData: PlainRecord,
  trainScheduleDate?: string,
  stationPinyinByName: PlainRecord = {},
): PlainRecord {
  return {
    ...withTrainScheduleMetadata(trainData, trainScheduleDate),
    ...(Object.keys(stationPinyinByName).length > 0 ? { stationPinyinByName } : {}),
  };
}

/**
 * 功能：把生成目录内的文件名转换为 Web 应用使用的 data/ 相对 URL。
 * 输入：版本化 Brotli 资源描述及逻辑 JSON 文件名。
 * 输出：path 带 `data/` 前缀的新资源描述。
 * 边界：路径和 hash 必须符合共享发布契约，否则抛错；副作用为无。
 */
function withPublicDataPath(asset: PlainRecord, logicalName: string): PlainRecord {
  const result = {
    ...asset,
    path: `data/${String(asset.path)}`,
  };
  if (!isVersionedDataAssetPath(logicalName, result.path, asset.hash)) {
    throw new Error(`发布数据路径不符合版本资源格式: ${logicalName} -> ${result.path}`);
  }
  return result;
}

/**
 * 功能：联合校验铁路与时刻表后，发布指定压缩级别的数据版本。
 * 输入：项目目录名、Brotli 级别、可选目录与 RailGo 参考轨迹开关；CLI 单独负责选项解析。
 * 输出：无返回值，更新中间调试产物、两份压缩资源及完整清单。
 * 边界与异常：输入校验、压缩或提交失败时抛错；清单切换前保留既有发布版本。
 * 副作用：读取中间产物，原子写入发布资源和清单，提交成功后清理旧资源。
 */
export async function runDataProcess5(
  projectname: string,
  quality: BrotliQuality,
  {
    download = PROJECTS_DIRECTORY,
    published = PUBLISHED_DIRECTORY,
    railgoComparison = false,
  }: { download?: string; published?: string; railgoComparison?: boolean } = {},
): Promise<void> {
  console.log('\n\n>>> data-process-5.ts');
  console.log(`Input project: ${projectname}`);
  console.log(`Brotli quality: ${quality}`);

  const projectDirectory = `${download}/${projectname}`;
  const data = readProcessData5(`${projectDirectory}/data-process-4.json`);
  const outputData = buildDataProcess5Output(data, getTodayDateStr());
  validatePublishedStationMap(outputData.stations, 'OSM.stations');
  if ('nonPassengerRailwayPoints' in outputData) {
    validatePublishedStationMap(outputData.nonPassengerRailwayPoints, 'OSM.nonPassengerRailwayPoints');
  }

  const trainInput = readPlainRecordJSON(`${projectDirectory}/trains-1.json`);
  const hasRailgoTrains = Object.values(trainInput).some((train) =>
    isRecord(train) && train.network === 'CR' && typeof train.railgoCode === 'string');
  const railgoDatabase = `${projectDirectory}/railgo/railgo.sqlite`;
  let traindata = hasRailgoTrains ? withRailgoTrainNumbers(trainInput, railgoDatabase) : trainInput;
  if (railgoComparison && hasRailgoTrains) {
    traindata = withTemporaryRailgoGeometry(traindata, railgoDatabase);
  } else if (!railgoComparison) {
    // 兼容已有参考轨迹的旧中间产物。只处理本次读入的发布副本。
    for (const train of Object.values(traindata)) {
      if (isRecord(train)) delete train.__temporaryRailgoGeometry;
    }
  }
  const { stationPinyinByName: sourceStationPinyinByName, loadedPaths } = loadMergedStationPinyinMap([
    `${projectDirectory}/station_info.json`,
  ]);
  const { stationPinyinByName, generatedStationCount } = supplementStationPinyinMap(
    traindata,
    sourceStationPinyinByName,
  );
  const trainSourceData = buildPublishedTrainSchedule(traindata, undefined, stationPinyinByName);
  validatePublishedTrainSchedule(trainSourceData);
  const osmOutputData = buildCompactPublishedOsmData(outputData);
  const osmBytes = encodeOsmHybrid(osmOutputData);
  const restoredOsm = decodeOsmHybrid(osmBytes);
  if (!isProcessData5(restoredOsm) || !isDeepStrictEqual(osmOutputData, restoredOsm)) {
    throw new Error('OSM 混合编码往返校验失败');
  }
  const trainOutputData = await buildValidatedPackedTrainSchedule(restoredOsm, trainSourceData);
  writeJSON(`${projectDirectory}/data-process-5.json`, osmOutputData);
  const osmAsset = prepareVersionedBrotliBytes('OSM.json', osmBytes, 'bin', quality);
  const trainsAsset = prepareVersionedBrotli('trains.json', trainOutputData, quality);
  console.log(
    `Published pinyin search keys for ${Object.keys(stationPinyinByName).length} stations; `
      + `${generatedStationCount} stations supplemented by pinyin-pro`
      + (loadedPaths.length > 0 ? `; source files: ${loadedPaths.join(', ')}` : ''),
  );

  publishVersionedBrotliAssets(published, [osmAsset, trainsAsset], buildDataManifest(
    withPublicDataPath({ ...osmAsset.asset }, 'OSM.json'),
    osmOutputData,
    withPublicDataPath({ ...trainsAsset.asset }, 'trains.json'),
    trainOutputData
  ));

  console.log('Processing complete.');
}

function isMainModule(): boolean {
  if (!process.argv[1]) return false;
  return import.meta.url === pathToFileURL(process.argv[1]).href;
}

if (isMainModule()) {
  const { projectname, quality, railgoComparison } = parsePublishOptions();
  runDataProcess5(projectname, quality, { railgoComparison }).catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
