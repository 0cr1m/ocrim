/** 时刻表身份、站点资料与下载来源合并；不承载几何或发布流程。 */
import { CURRENT_RAIL_SYSTEM_PROFILE, createStationId, createTrainId, classifyTrainService } from '../../core/rules.ts';
import { isValidTrainScheduleEntryKey } from '../../core/codecs.ts';

import fs from 'node:fs';
import path from 'node:path';

import { getTodayDateStr } from './pipeline-options.ts';

import { readJSON, writeJSON } from './json-io.ts';

type UnknownRecord = Record<string, unknown>;

function isUnknownRecord(value: unknown): value is UnknownRecord {
    return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

/**
 * 函数：buildStationCityNameMap
 * 输入：
 * - stationInfoData: unknown
 * 输出：
 * - 返回值: Record<string, string>
 */
export function buildStationCityNameMap(stationInfoData: unknown): Record<string, string> {
  const stationCityNames: Record<string, string> = {};

  if (Array.isArray(stationInfoData)) {
    for (const item of stationInfoData) {
      if (!isUnknownRecord(item)) continue;
      const name = typeof item.name === 'string' ? item.name.trim() : '';
      const cityName = typeof item.cityName === 'string'
        ? item.cityName.trim()
        : (typeof item.location === 'string' ? item.location.trim() : '');
      if (name && cityName) {
        stationCityNames[name] = cityName;
      }
    }
    return stationCityNames;
  }

  if (!isUnknownRecord(stationInfoData)) {
    return stationCityNames;
  }

  for (const [name, value] of Object.entries(stationInfoData)) {
    if (!isUnknownRecord(value)) continue;
    const cityName = typeof value.cityName === 'string'
      ? value.cityName.trim()
      : (typeof value.location === 'string' ? value.location.trim() : '');
    if (name && cityName) {
      stationCityNames[name] = cityName;
    }
  }

  return stationCityNames;
}

/**
 * 函数：loadMergedStationCityNameMap
 * 输入：
 * - filePaths: string[]
 * 输出：
 * - 返回值: { stationCityNames: Record<string, string>, loadedPaths: string[] }
 */
function loadMergedStationCityNameMap(filePaths: string[]) {
  const stationCityNames: Record<string, string> = {};
  const loadedPaths: string[] = [];

  for (const filePath of filePaths) {
    if (!fs.existsSync(filePath)) continue;
    const nextMap = buildStationCityNameMap(readJSON(filePath));
    loadedPaths.push(filePath);

    for (const [stationName, cityName] of Object.entries(nextMap)) {
      stationCityNames[stationName] = cityName || stationCityNames[stationName] || '';
    }
  }

  return { stationCityNames, loadedPaths };
}

/**
 * 函数：mergeCityNamesIntoSchedule
 * 输入：
 * - trainSchedule: Record<string, { stops?: Array<Record<string, unknown>> }>
 * - stationCityNames: Record<string, string>
 * 边界：调用方负责将时刻表和按展示名索引的车站资料限定在同一数据来源。
 * 输出：
 * - 返回值: { trainSchedule: Record<string, unknown>, mergedCount: number }
 */
export function mergeCityNamesIntoSchedule<T extends UnknownRecord>(
  trainSchedule: T,
  stationCityNames: Record<string, string>
): { trainSchedule: T, mergedCount: number } {
  let mergedCount = 0;
  const updates: UnknownRecord = {};

  for (const [trainId, train] of Object.entries(trainSchedule)) {
    if (!isUnknownRecord(train) || !Array.isArray(train.stops)) {
      continue;
    }

    updates[trainId] = {
      ...train,
      stops: train.stops.map((stop: unknown) => {
        if (!isUnknownRecord(stop)) return stop;
        const stationName = typeof stop.station === 'string' ? stop.station : '';
        const cityName = stationCityNames[stationName] ||
          (typeof stop.cityName === 'string' ? stop.cityName.trim() : '');
        if (!cityName) return stop;
        if (stop.cityName !== cityName) {
          mergedCount += 1;
        }
        return { ...stop, cityName };
      }),
    };
  }

  const nextSchedule = Object.assign({}, trainSchedule, updates);
  return { trainSchedule: nextSchedule, mergedCount };
}

/**
 * 功能：为原始时刻表补充唯一车次 ID，并把原车次号保存为展示名称。
 * 边界：CR 原始数据可由调用方提供默认网络；其它来源必须显式提供 id/name/network。
 * 副作用：无。
 */
export function attachTrainIdentitiesToSchedule(
  trainSchedule: UnknownRecord,
  defaultNetwork?: string,
): UnknownRecord {
  const entries = Object.entries(trainSchedule).map(([sourceKey, train]) => {
    if (sourceKey === 'metadata') return [sourceKey, train];
    if (!isUnknownRecord(train)) throw new Error(`车次 ${sourceKey} 的数据无效`);
    const network = typeof train.network === 'string' && train.network.trim()
      ? train.network.trim()
      : String(defaultNetwork || '').trim();
    const variantSuffix = /#[1-9]\d*$/.exec(sourceKey)?.[0] ?? '';
    const fallbackName = variantSuffix ? sourceKey.slice(0, -variantSuffix.length) : sourceKey;
    const name = typeof train.name === 'string' && train.name.trim()
      ? train.name
      : (defaultNetwork ? fallbackName : '');
    const id = createTrainId(network, name);
    const entryKey = variantSuffix ? `${id}${variantSuffix}` : id;
    if (train.id !== undefined && train.id !== id) {
      throw new Error(`车次 ${sourceKey} 的 id 与 network/name 不一致`);
    }
    if (train.id !== undefined && !isValidTrainScheduleEntryKey(sourceKey, id)) {
      throw new Error(`车次字典 key 与 id 不一致: ${sourceKey}`);
    }
    return [entryKey, { ...train, id, name, network }];
  });
  return Object.fromEntries(entries);
}

/**
 * 功能：为时刻表停靠记录写入唯一站点 ID，并保留 station 作为展示名称。
 * 边界：每个车次必须已包含新的 id/name/network 身份字段。
 * 副作用：无。
 */
export function attachStationIdsToSchedule(trainSchedule: UnknownRecord): UnknownRecord {
  const entries = Object.entries(trainSchedule).map(([trainId, train]) => {
    if (trainId === 'metadata') return [trainId, train];
    if (!isUnknownRecord(train) || !Array.isArray(train.stops)) return [trainId, train];
    if (typeof train.name !== 'string' || typeof train.network !== 'string') {
      throw new Error(`车次 ${trainId} 缺少 name 或 network`);
    }
    const serviceInput = typeof train.type === 'string'
      ? { network: train.network, type: train.type }
      : { network: train.network };
    const service = classifyTrainService(train.name, serviceInput, CURRENT_RAIL_SYSTEM_PROFILE);
    const stops = train.stops.map((stop: unknown) => {
      if (!isUnknownRecord(stop) || typeof stop.station !== 'string' || !stop.station.trim()) return stop;
      return {
        ...stop,
        stationId: createStationId(service.network, stop.station),
      };
    });
    return [trainId, { ...train, stops }];
  });
  return Object.fromEntries(entries);
}

/**
 * 函数：withTrainScheduleMetadata
 * 输入：
 * - trainSchedule: Record<string, unknown>
 * - trainScheduleDate: string
 * 输出：
 * - 返回值: Record<string, unknown>
 */
export function withTrainScheduleMetadata<T extends UnknownRecord>(
  trainSchedule: T,
  trainScheduleDate?: string,
  dataLastModified?: string,
): T & { metadata: Record<string, unknown> } {
  const sourceRecord: UnknownRecord = trainSchedule;
  const metadata: UnknownRecord = sourceRecord.metadata
    && typeof sourceRecord.metadata === 'object'
    && !Array.isArray(sourceRecord.metadata)
    ? { ...sourceRecord.metadata }
    : {};
  const effectiveDate = trainScheduleDate
    ?? (typeof metadata.trainScheduleDate === 'string' ? metadata.trainScheduleDate : getTodayDateStr());
  const effectiveLastModified = dataLastModified?.trim()
    || (typeof metadata.dataLastModified === 'string' && metadata.dataLastModified.trim()
      ? metadata.dataLastModified.trim()
      : undefined);

  return {
    ...trainSchedule,
    metadata: {
      ...metadata,
      dataFetchDate: effectiveDate,
      trainScheduleDate: effectiveDate,
      ...(effectiveLastModified ? { dataLastModified: effectiveLastModified } : {}),
    },
  };
}

/**
 * 功能：读取项目最近选用的车次日期及数据包更新时间，兼容旧版 trains-0 元数据。
 * 输入：明确的项目目录。
 * 输出：既有车次日期与可选 dataLastModified；未记录时对应字段为 undefined。
 * 边界与异常：日期记录结构错误时抛错。
 * 副作用：读取项目文件。
 */
function readStoredTrainMetadata(directory: string): { trainScheduleDate?: string; dataLastModified?: string } {
  const datePath = path.join(directory, 'train-date.json');
  const stored = fs.existsSync(datePath) ? readJSON(datePath) : null;
  if (stored !== null && (!isUnknownRecord(stored) || typeof stored.trainScheduleDate !== 'string')) {
    throw new Error(`${datePath} must contain trainScheduleDate.`);
  }
  if (isUnknownRecord(stored)) {
    const storedLastModified = typeof stored.dataLastModified === 'string' && stored.dataLastModified.trim()
      ? stored.dataLastModified.trim()
      : undefined;
    return {
      trainScheduleDate: String(stored.trainScheduleDate),
      ...(storedLastModified ? { dataLastModified: storedLastModified } : {}),
    };
  }
  const mergedPath = path.join(directory, 'trains-0.json');
  if (!fs.existsSync(mergedPath)) return {};
  const merged = readJSON(mergedPath);
  if (!isUnknownRecord(merged) || !isUnknownRecord(merged.metadata)) return {};
  const mergedDate = typeof merged.metadata.trainScheduleDate === 'string'
    ? merged.metadata.trainScheduleDate : undefined;
  const mergedLastModified = typeof merged.metadata.dataLastModified === 'string' && merged.metadata.dataLastModified.trim()
    ? merged.metadata.dataLastModified.trim() : undefined;
  return {
    ...(mergedDate ? { trainScheduleDate: mergedDate } : {}),
    ...(mergedLastModified ? { dataLastModified: mergedLastModified } : {}),
  };
}

/**
 * 功能：为 CR 来源补充 CR 城市资料，再合并 CR/TR 时刻表并记录最近选用的车次日期。
 * 输入：明确的项目目录、可选车次日期与可选上游数据包 Last-Modified。
 * 输出：无。
 * 边界与异常：同名 TR/THSR 停站保留自己的 cityName，缺失时不借用 CR 资料。
 * 缺少任一来源时仅记录日期；显式日期可覆盖旧日期，来源结构错误时抛错。
 * 副作用：读取来源文件，写出 train-date.json 和 trains-0.json。
 */
export function mergeSchedule(directory: string, trainScheduleDate?: string, dataLastModified?: string): void {
  const datePath = path.join(directory, 'train-date.json');
  const stored = readStoredTrainMetadata(directory);
  const effectiveDate = trainScheduleDate ?? stored.trainScheduleDate ?? getTodayDateStr();
  const effectiveLastModified = dataLastModified?.trim() || stored.dataLastModified;
  const storedDatePayload = {
    trainScheduleDate: effectiveDate,
    ...(effectiveLastModified ? { dataLastModified: effectiveLastModified } : {}),
  };
  const crPath = path.join(directory, 'train_schedule_CR.json');
  if (!fs.existsSync(crPath)) {
    writeJSON(datePath, storedDatePayload);
    return;
  }
  const cr = readJSON(crPath);
  if (!isUnknownRecord(cr)) {
    throw new Error(`${crPath} must contain a train schedule object.`);
  }

  const trPath = path.join(directory, 'train_schedule_TR.json');
  if (!fs.existsSync(trPath)) {
    writeJSON(datePath, storedDatePayload);
    return;
  }
  const tr = readJSON(trPath);
  if (!isUnknownRecord(tr)) {
    throw new Error(`${trPath} must contain a train schedule object.`);
  }

  const crWithIdentity = attachTrainIdentitiesToSchedule(cr, 'CR');
  const trWithIdentity = attachTrainIdentitiesToSchedule(tr);
  const { stationCityNames, loadedPaths } = loadMergedStationCityNameMap([
    path.join(directory, 'station_info.json'),
  ]);
  const { trainSchedule: crWithCityNames, mergedCount } = mergeCityNamesIntoSchedule(crWithIdentity, stationCityNames);
  const trainSchedule = { ...crWithCityNames, ...trWithIdentity };
  const existingPath = path.join(directory, 'trains-0.json');
  const outputSchedule = withTrainScheduleMetadata(
    attachStationIdsToSchedule(trainSchedule), effectiveDate, effectiveLastModified,
  );

  writeJSON(existingPath, outputSchedule);
  writeJSON(datePath, storedDatePayload);

  console.log(`CR ${Object.keys(cr).length}   TR ${Object.keys(tr).length}`);
  if (loadedPaths.length) {
    console.log(`Merged cityName into ${mergedCount} CR train stops from ${loadedPaths.join(', ')}`);
  }
}
