/** 从 RailGo 官方离线快照按开行日读取 CR 时刻表。 */
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import { PROJECTS_DIRECTORY } from '../../config/paths.mts';
import type { CrSourceStation, CrSourceTrain } from '../contracts.ts';
import { crSourceTransport, prepareCrSource, type CrSourceTransport } from '../lib/cr-sources.ts';
import { writeDownloadJsonAtomic } from '../lib/download-cache.ts';
import { resolveDownloadOptions } from '../lib/interactive-options.ts';
import { validateTrainDate } from '../lib/pipeline-options.ts';
import { mergeSchedule } from '../lib/schedule.ts';

export interface RailgoDownloadOptions {
  directory: string;
  trainDate: string;
  refresh?: boolean;
  transport?: CrSourceTransport;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readText(value: unknown, label: string, required = false): string {
  if (!required && (value === null || value === undefined)) return '';
  if (typeof value !== 'string' || (required && !value.trim())) throw new Error(`RailGo ${label} 必须为${required ? '非空' : ''}字符串。`);
  return value.trim();
}

function readArray(value: unknown, label: string): unknown[] {
  const parsed: unknown = JSON.parse(readText(value, label, true));
  if (!Array.isArray(parsed)) throw new Error(`RailGo ${label} 必须为 JSON 数组。`);
  return parsed;
}

function clockMinutes(value: unknown, label: string): number {
  const text = readText(value, label, true);
  const match = /^(\d{1,2}):(\d{2})$/.exec(text);
  if (!match || Number(match[1]) > 23 || Number(match[2]) > 59) throw new Error(`RailGo ${label} 时间无效：${text}`);
  return Number(match[1]) * 60 + Number(match[2]);
}

/** 保留 day 的多日信息；跨午夜停站的 day 可能指发车日，用 runTime 核对到达日。 */
function readStops(value: unknown, train: string): CrSourceTrain['stops'] {
  let previousLeave = -1;
  const stops = readArray(value, `${train}.timetable`);
  const first = stops[0];
  const origin = isRecord(first) ? clockMinutes(first.depart, `${train}.depart`) : 0;
  return stops.map((stop, index) => {
    if (!isRecord(stop) || !Number.isSafeInteger(stop.day) || typeof stop.day !== 'number' || stop.day < 0) {
      throw new Error(`RailGo ${train} 第 ${index + 1} 站缺少有效 day。`);
    }
    const arrivalClock = clockMinutes(stop.arrive, `${train}.arrive`);
    const departureClock = clockMinutes(stop.depart, `${train}.depart`);
    let arrive = arrivalClock + stop.day * 1440;
    if (departureClock < arrivalClock && typeof stop.runTime === 'number' && Number.isSafeInteger(stop.runTime) && stop.runTime >= 0) {
      const elapsed = origin + stop.runTime;
      const candidate = arrivalClock + Math.round((elapsed - arrivalClock) / 1440) * 1440;
      if (candidate >= 0 && Math.abs(candidate - arrive) === 1440 && Math.abs(candidate - elapsed) <= 60) arrive = candidate;
    }
    // 终到站没有后续发车；上游偶有终到 depart 早于 arrive，不能据此增加一天。
    const leave = index === stops.length - 1 ? arrive
      : departureClock + (Math.floor(arrive / 1440) + (departureClock < arrivalClock ? 1 : 0)) * 1440;
    if (!Number.isSafeInteger(leave) || arrive < previousLeave) throw new Error(`RailGo ${train} 停站时刻顺序无效。`);
    previousLeave = leave;
    return {
      station: readText(stop.station, `${train}.station`, true).replace(/\s+/g, ''),
      stationTelecode: readText(stop.stationTelecode, `${train}.stationTelecode`, true), arrive, leave,
    };
  });
}

/** 只读已生成快照，校验开行日与时刻，重复车次警告并保留首条；GCJ-02 route 留在原始 SQLite。 */
export function readRailgoDatabase(databasePath: string, trainDate: string): {
  schedule: Record<string, CrSourceTrain>;
  stations: Record<string, CrSourceStation>;
  totalTrainCount: number;
  skippedTrains: Array<{ code: string; number: string; reason: string }>;
  missingStationInfo: string[];
} {
  const compactDate = validateTrainDate(trainDate).replaceAll('-', '');
  const database = new DatabaseSync(databasePath, { readOnly: true });
  try {
    if (database.prepare('PRAGMA quick_check').get()?.quick_check !== 'ok') throw new Error('RailGo SQLite 完整性检查失败。');
    const schedule: Record<string, CrSourceTrain> = Object.create(null);
    const stations: Record<string, CrSourceStation> = Object.create(null);
    let totalTrainCount = 0;
    const skippedTrains: Array<{ code: string; number: string; reason: string }> = [];
    // Node 22 较早版本的 SQLite 迭代器在 GC 后可能失效，使用同步 all() 兼容项目支持的版本。
    const trainQuery = database.prepare('SELECT code, number, numberFull, type, car, carOwner, runner, bureauName, timetable, rundays FROM trains ORDER BY code');
    for (const row of trainQuery.all()) {
      totalTrainCount += 1;
      const number = readText(row.number, 'number', true);
      const rundays = readArray(row.rundays, `${number}.rundays`).map((day) => {
        if (typeof day !== 'string' || !/^\d{8}$/.test(day)) throw new Error(`RailGo ${number}.rundays 日期无效。`);
        validateTrainDate(`${day.slice(0, 4)}-${day.slice(4, 6)}-${day.slice(6)}`);
        return day;
      });
      if (!rundays.includes(compactDate)) continue;
      const stops = readStops(row.timetable, number);
      if (stops.length < 2) {
        skippedTrains.push({ code: readText(row.code, `${number}.code`, true), number, reason: '不足两个停站' });
        continue;
      }
      const names = readArray(row.numberFull, `${number}.numberFull`).map((name) => readText(name, `${number}.numberFull`, true));
      if (names.length === 0 || new Set(names).size !== names.length) throw new Error(`RailGo ${number}.numberFull 为空或重复。`);
      const name = names.join('/');
      if (Object.hasOwn(schedule, name)) {
        console.warn(`RailGo 警告：${trainDate} 有重复车次：${name}，保留首条记录，跳过后续记录。`);
        continue;
      }
      const car = readText(row.car, `${name}.car`);
      schedule[name] = { stops, railgoCode: readText(row.code, `${name}.code`, true), numberFull: names, rundays };
      if (car) { schedule[name].type = car; schedule[name].car = car; }
      for (const [source, destination] of [['carOwner', 'carOwner'], ['runner', 'runner'], ['bureauName', 'bureauName'], ['type', 'serviceType']] as const) {
        const text = readText(row[source], `${name}.${source}`);
        if (text) schedule[name][destination] = text;
      }
    }
    if (Object.keys(schedule).length === 0) throw new Error(`RailGo 数据库中没有 ${trainDate} 开行的有效车次。`);
    const usedStationCodes = new Map<string, Set<string>>();
    for (const train of Object.values(schedule)) {
      for (const stop of train.stops) {
        const codes = usedStationCodes.get(stop.station) ?? new Set<string>();
        codes.add(stop.stationTelecode);
        usedStationCodes.set(stop.station, codes);
      }
    }
    const stationQuery = database.prepare('SELECT name, telecode, pinyin, pinyinTriple, city FROM stations ORDER BY telecode');
    for (const row of stationQuery.all()) {
      const name = readText(row.name, 'station.name', true).replace(/\s+/g, '');
      const next = {
        telecode: readText(row.telecode, `${name}.telecode`, true),
        pinyin: readText(row.pinyin, `${name}.pinyin`), pinyin_short: readText(row.pinyinTriple, `${name}.pinyinTriple`),
        cityName: readText(row.city, `${name}.city`),
      };
      // 同名货运／客运站以实际停站电报码为准；未使用的同名站保留排序中的首项。
      if (Object.hasOwn(stations, name) && !usedStationCodes.get(name)?.has(next.telecode)) continue;
      stations[name] = next;
    }
    const missingStationInfo: string[] = [];
    for (const [name, codes] of usedStationCodes) {
      if (stations[name]) continue;
      // 离线站表偶有遗漏，停站名称与电报码仍来自列车记录，城市／拼音留空。
      missingStationInfo.push(name);
      stations[name] = { telecode: [...codes][0]!, pinyin: '', pinyin_short: '', cityName: '' };
    }
    return { schedule, stations, totalTrainCount, skippedTrains, missingStationInfo };
  } finally { database.close(); }
}

/** 转换成功后再提交新快照及项目时刻表。 */
export async function runDownloadCRRailgo(options: RailgoDownloadOptions): Promise<void> {
  const trainDate = validateTrainDate(options.trainDate);
  const directory = path.resolve(options.directory);
  const source = await prepareCrSource(directory, 'railgo', options.refresh ?? false, options.transport ?? crSourceTransport);
  try {
    const { schedule, stations, ...diagnostics } = readRailgoDatabase(source.file, trainDate);
    const metadata = {
      ...source.metadata, ...diagnostics, convertedAt: new Date().toISOString(),
      trainScheduleDate: trainDate, selectedTrainCount: Object.keys(schedule).length,
    };
    source.commit();
    writeDownloadJsonAtomic(path.join(directory, 'railgo', `${trainDate}.json`), { metadata, trains: schedule }, true);
    writeDownloadJsonAtomic(path.join(directory, 'station_info.json'), stations, true);
    writeDownloadJsonAtomic(path.join(directory, 'train_schedule_CR.json'), schedule, true);
    mergeSchedule(directory, trainDate);
    console.log(`RailGo：${trainDate} 共 ${metadata.selectedTrainCount} 个车次，跳过 ${metadata.skippedTrains.length} 个停站不足的车次。`);
    console.log(`来源、跳过车次与缺少资料的停站见 railgo/${trainDate}.json。`);
  } finally { source.cleanup(); }
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  if (args.includes('--help')) {
    console.log('Usage: npm run download-CR:railgo -- --projectname=<项目> [--train-date=YYYY-MM-DD] [--refresh]');
  } else {
    const options = await resolveDownloadOptions('download-CR:railgo', args, { train: true });
    if (options) await runDownloadCRRailgo({
      directory: path.join(PROJECTS_DIRECTORY, options.projectname), trainDate: options.trainDate!, refresh: options.refresh,
    });
  }
}
