import { PROJECTS_DIRECTORY } from '../../config/paths.mts';
// https://tdx.transportdata.tw/api-service/swagger/basic/268fc230-2e04-471b-a728-a726167c1cfc
// https://tdx.transportdata.tw/api/basic/v2/Rail/TRA/GeneralTimetable?%24top=1200&%24format=JSON
// https://tdx.transportdata.tw/api/basic/v2/Rail/THSR/GeneralTimetable?%24top=400&%24format=JSON
// 台铁 < 1200
// 高铁 < 400

import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { mergeSchedule } from '../lib/schedule.ts';

import { resolveDownloadOptions } from '../lib/interactive-options.ts';

import { removeDownloadFiles, writeDownloadJsonAtomic } from '../lib/download-cache.ts';

import { fetchUrl } from '../lib/netutils.ts';

import { createStationId, createTrainId } from '../../core/rules.ts';

/** 每次任务显式持有自己的目录和缓存策略，导入模块不读取 CLI。 */
export interface TRCacheOptions {
  directory: string;
  refresh?: boolean;
  request?: (url: string) => Promise<{ data: unknown }>;
}
export interface TRDownloadOptions extends TRCacheOptions {
  trainDate: string;
}

interface TRStopTime {
  StationName: { Zh_tw: string };
  ArrivalTime?: string;
  DepartureTime?: string;
}

interface TRServiceDay {
  Sunday?: number;
  Monday?: number;
  Tuesday?: number;
  Wednesday?: number;
  Thursday?: number;
  Friday?: number;
  Saturday?: number;
}

interface TRGeneralTimetable {
  GeneralTimetable: {
    GeneralTrainInfo: {
      TrainNo: string;
      TrainTypeID?: string;
    };
    StopTimes: TRStopTime[];
    ServiceDay?: TRServiceDay;
  };
}

const SERVICE_WEEKDAY_FIELDS: ReadonlyArray<keyof TRServiceDay> = [
  'Sunday',
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
];

function parseServiceWeekdays(serviceDay: TRServiceDay | undefined): number | undefined {
  if (!serviceDay || typeof serviceDay !== 'object') return undefined;
  let mask = 0;
  let hasAnyField = false;
  for (let dayIndex = 0; dayIndex < SERVICE_WEEKDAY_FIELDS.length; dayIndex += 1) {
    const value = serviceDay[SERVICE_WEEKDAY_FIELDS[dayIndex]!];
    if (value === undefined) continue;
    hasAnyField = true;
    if (value === 1) mask |= 1 << dayIndex;
  }
  return hasAnyField ? mask : undefined;
}

interface TRTrainType {
  TrainTypeID: string;
  TrainTypeName: { Zh_tw: string };
}

interface TRScheduleStop {
  station: string;
  stationId: string;
  arrive: string;
  leave: string;
}

type TRDataGuard<T> = (value: unknown) => value is T;

/**
 * 函数：isRecord
 * 输入：
 * - value: unknown
 * 输出：
 * - 返回值: value is Record<string, unknown>
 */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * 函数：isLocalizedName
 * 输入：
 * - value: unknown
 * 输出：
 * - 返回值: value is { Zh_tw: string }
 */
function isLocalizedName(value: unknown): value is { Zh_tw: string } {
  return isRecord(value) && typeof value.Zh_tw === 'string';
}

/**
 * 函数：isTRStopTime
 * 输入：
 * - value: unknown
 * 输出：
 * - 返回值: value is TRStopTime
 */
function isTRStopTime(value: unknown): value is TRStopTime {
  return isRecord(value)
    && isLocalizedName(value.StationName)
    && (value.ArrivalTime === undefined || typeof value.ArrivalTime === 'string')
    && (value.DepartureTime === undefined || typeof value.DepartureTime === 'string')
    && (typeof value.ArrivalTime === 'string' || typeof value.DepartureTime === 'string');
}

/**
 * 函数：isTRGeneralTimetable
 * 输入：
 * - value: unknown
 * 输出：
 * - 返回值: value is TRGeneralTimetable
 */
function isTRGeneralTimetable(value: unknown): value is TRGeneralTimetable {
  if (!isRecord(value) || !isRecord(value.GeneralTimetable)) return false;

  const { GeneralTrainInfo, StopTimes } = value.GeneralTimetable;
  return isRecord(GeneralTrainInfo)
    && typeof GeneralTrainInfo.TrainNo === 'string'
    && (GeneralTrainInfo.TrainTypeID === undefined || typeof GeneralTrainInfo.TrainTypeID === 'string')
    && Array.isArray(StopTimes)
    && StopTimes.every(isTRStopTime);
}

/**
 * 函数：isTRTrainType
 * 输入：
 * - value: unknown
 * 输出：
 * - 返回值: value is TRTrainType
 */
function isTRTrainType(value: unknown): value is TRTrainType {
  return isRecord(value)
    && typeof value.TrainTypeID === 'string'
    && isLocalizedName(value.TrainTypeName);
}

/**
 * 函数：fetchArrayFromCache
 * 输入：
 * - filename: string
 * - url: string
 * - guard: TRDataGuard<T>
 * - label: string
 * - options: 独立缓存目录、刷新开关与可替换请求。
 * 输出：
 * - 返回值: 经过元素校验的原始数据数组。
 * 副作用：有效缓存直接复用；缓存无效时重新请求并原子替换。
 * 边界与异常：响应必须为数组，写入或替换失败时抛错并清理本次临时文件。
 */
export async function fetchArrayFromCache<T>(
  filename: string,
  url: string,
  guard: TRDataGuard<T>,
  label: string,
  options: TRCacheOptions,
): Promise<T[]> {
  const filePath = path.join(options.directory, filename);
  const isValid = (value: unknown): value is T[] => Array.isArray(value) && value.every(guard);
  if (!options.refresh && fs.existsSync(filePath)) {
    try {
      const cached: unknown = JSON.parse(fs.readFileSync(filePath, 'utf8'));
      if (isValid(cached)) return cached;
    } catch {
      // 缓存中断或内容无效时，只重新下载这一份。
    }
    console.log(`${filePath} 无效，仅重新下载该文件。`);
    removeDownloadFiles([filePath]);
  }

  const response = await (options.request ?? fetchUrl)(url);
  const data: unknown = response.data;
  if (!isValid(data)) {
    throw new Error(`${filename} must contain a valid ${label} array.`);
  }
  writeDownloadJsonAtomic(filePath, data, true);
  return data;
}

/**
 * 函数：runDownloadTR
 * 功能：
 * - 下载/读取台湾 TRA 与 THSR 时刻表缓存，并写出 `train_schedule_TR.json`。
 * 副作用：
 * - 创建 local/projects 子目录。
 * - 必要时发起 TDX 网络请求。
 * - 写出 TR 时刻表并触发 `mergeSchedule()`。
 * 输入：
 * - options: 明确的任务目录、车次日期与缓存策略。
 * 输出：
 * - 返回值: Promise<void>
 */
export async function runDownloadTR(options: TRDownloadOptions): Promise<void> {
  const folderName = options.directory;
  if (!fs.existsSync(folderName)) {
    fs.mkdirSync(folderName, { recursive: true });
  }
  if (options.refresh) {
    removeDownloadFiles([
      path.join(folderName, 'TRA.tmp.json'),
      path.join(folderName, 'TRA.tmp.json.tmp'),
      path.join(folderName, 'TRA-types.tmp.json'),
      path.join(folderName, 'TRA-types.tmp.json.tmp'),
      path.join(folderName, 'THSR.tmp.json'),
      path.join(folderName, 'THSR.tmp.json.tmp'),
      path.join(folderName, 'train_schedule_TR.json'),
      path.join(folderName, 'train_schedule_TR.json.tmp'),
      path.join(folderName, 'trains-0.json'),
    ]);
  }

  const data_TRA = await fetchArrayFromCache('TRA.tmp.json', 'https://tdx.transportdata.tw/api/basic/v2/Rail/TRA/GeneralTimetable?%24top=1200&%24format=JSON', isTRGeneralTimetable, 'TRA general timetable', options);
  const data_TRA_types = await fetchArrayFromCache('TRA-types.tmp.json', 'https://tdx.transportdata.tw/api/basic/v2/Rail/TRA/TrainType?%24top=100&%24format=JSON', isTRTrainType, 'TRA train type', options);
  const data_THSR = await fetchArrayFromCache('THSR.tmp.json', 'https://tdx.transportdata.tw/api/basic/v2/Rail/THSR/GeneralTimetable?%24top=400&%24format=JSON', isTRGeneralTimetable, 'THSR general timetable', options);

  const trainSchedule = Object.fromEntries(
    data_TRA.map(train => {
      const name = train.GeneralTimetable.GeneralTrainInfo.TrainNo;
      const id = createTrainId('TR', name);
      const serviceWeekdays = parseServiceWeekdays(train.GeneralTimetable.ServiceDay);
      return [id, {
        id,
        name,
        network: 'TR',
        ...(serviceWeekdays !== undefined ? { serviceWeekdays } : {}),
        stops: train.GeneralTimetable.StopTimes.map((station: TRStopTime): TRScheduleStop => ({
          station: station.StationName.Zh_tw,
          stationId: createStationId('TR', station.StationName.Zh_tw),
          arrive: station.ArrivalTime ?? station.DepartureTime ?? '',
          leave: station.DepartureTime ?? station.ArrivalTime ?? '',
        }))
          .map((station: TRScheduleStop): TRScheduleStop => {
            if (station.station === '左營') station.station = '左營(舊城)'; // 左边为台铁时刻表名称，右边为OSM车站名称
            if (station.station === '新城') station.station = '新城(太魯閣)';
            if (station.station === '富貴') station.station = '富貴(南河)';
            station.stationId = createStationId('TR', station.station);
            return station;
          }),
        type: data_TRA_types.find(
          type => type.TrainTypeID === train.GeneralTimetable.GeneralTrainInfo.TrainTypeID,
        )?.TrainTypeName.Zh_tw || '',
      }];
    }).concat(
      data_THSR.map(train => {
        const name = train.GeneralTimetable.GeneralTrainInfo.TrainNo;
        const id = createTrainId('THSR', name);
        const serviceWeekdays = parseServiceWeekdays(train.GeneralTimetable.ServiceDay);
        return [id, {
          id,
          name,
          network: 'THSR',
          ...(serviceWeekdays !== undefined ? { serviceWeekdays } : {}),
          stops: train.GeneralTimetable.StopTimes.map((station: TRStopTime): TRScheduleStop => ({
            station: station.StationName.Zh_tw,
            stationId: createStationId('THSR', station.StationName.Zh_tw),
            arrive: station.ArrivalTime ?? station.DepartureTime ?? '',
            leave: station.DepartureTime ?? station.ArrivalTime ?? '',
          })),
          type: '700T',
        }];
      }),
    ),
  );

  writeDownloadJsonAtomic(path.join(folderName, 'train_schedule_TR.json'), trainSchedule, true);
  mergeSchedule(folderName, options.trainDate);
}

function isMainModule(): boolean {
  return process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;
}

if (isMainModule()) {
  const options = await resolveDownloadOptions('download-TR', process.argv.slice(2), { train: true });
  if (options) await runDownloadTR({ ...options, directory: path.join(PROJECTS_DIRECTORY, options.projectname), trainDate: options.trainDate! });
}
