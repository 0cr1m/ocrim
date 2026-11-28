/** 读取 GTFS ZIP 中的时刻表；忽略 shapes，不把 GTFS 坐标用于正式 OSM 寻路。 */
import fs from 'node:fs';
import { crc32, inflateRawSync } from 'node:zlib';
import { validateTrainDate } from './pipeline-options.ts';
import type { CrSourceTrain, CrSourceStation } from '../contracts.ts';

const TABLES = ['stops.txt', 'trips.txt', 'stop_times.txt', 'calendar.txt', 'calendar_dates.txt', 'translations.txt'];
const MAX_TABLE_BYTES = 64 * 1024 * 1024;
const invalid = (message: string): never => { throw new Error(`GTFS ${message}`); };

/** 仅在内存读取根目录白名单成员，严格校验目录、长度、CRC 和重复文件。 */
function readTables(file: string): Map<string, string> {
  if (fs.statSync(file).size > 256 * 1024 * 1024) invalid('ZIP 过大。');
  const zip = fs.readFileSync(file);
  let eocd = -1;
  for (let offset = zip.length - 22; offset >= Math.max(0, zip.length - 65557); offset--) {
    if (zip.readUInt32LE(offset) === 0x06054b50 && offset + 22 + zip.readUInt16LE(offset + 20) === zip.length) { eocd = offset; break; }
  }
  if (eocd < 0 || zip.readUInt32LE(eocd + 4) !== 0) invalid('ZIP 目录无效。');
  const count = zip.readUInt16LE(eocd + 10), start = zip.readUInt32LE(eocd + 16);
  if (count === 0xffff || count !== zip.readUInt16LE(eocd + 8) || start + zip.readUInt32LE(eocd + 12) !== eocd) invalid('ZIP 目录无效。');
  const output = new Map<string, string>();
  let position = start;
  for (let i = 0; i < count; i++) {
    if (position + 46 > eocd || zip.readUInt32LE(position) !== 0x02014b50) invalid('ZIP 成员无效。');
    const length = zip.readUInt16LE(position + 28);
    const next = position + 46 + length + zip.readUInt16LE(position + 30) + zip.readUInt16LE(position + 32);
    if (next > eocd) invalid('ZIP 成员越界。');
    const name = zip.subarray(position + 46, position + 46 + length).toString('utf8');
    if (TABLES.includes(name)) {
      const flags = zip.readUInt16LE(position + 8), method = zip.readUInt16LE(position + 10);
      const size = zip.readUInt32LE(position + 24), local = zip.readUInt32LE(position + 42);
      if (output.has(name) || (flags & 1) || ![0, 8].includes(method) || size > MAX_TABLE_BYTES
        || local + 30 > start || zip.readUInt32LE(local) !== 0x04034b50) invalid(`ZIP 成员 ${name} 无效或重复。`);
      const dataStart = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
      const end = dataStart + zip.readUInt32LE(position + 20);
      if (end > start) invalid(`ZIP 成员 ${name} 越界。`);
      const raw = zip.subarray(dataStart, end);
      const bytes = method === 8 ? inflateRawSync(raw, { maxOutputLength: MAX_TABLE_BYTES }) : raw;
      if (bytes.length !== size || crc32(bytes) !== zip.readUInt32LE(position + 16)) invalid(`ZIP 成员 ${name} 长度或 CRC 不一致。`);
      output.set(name, new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    }
    position = next;
  }
  if (position !== eocd) invalid('ZIP 目录长度无效。');
  for (const name of ['stops.txt', 'trips.txt', 'stop_times.txt']) if (!output.has(name)) invalid(`缺少 ${name}。`);
  if (!output.has('calendar.txt') && !output.has('calendar_dates.txt')) invalid('缺少开行日表。');
  return output;
}

/** RFC 4180 字段语义：引号、逗号、换行、双引号转义及 BOM；不按行简单 split。 */
function* csv(text: string, label: string): Generator<Record<string, string>> {
  text = text.replace(/^\uFEFF/, '');
  let field = '', row: string[] = [], header: string[] | undefined, quoted = false, closed = false;
  const emit = (): Record<string, string> | undefined => {
    row.push(field); field = ''; closed = false;
    const values = row; row = [];
    if (values.length === 1 && values[0] === '') return;
    if (!header) {
      header = values.map((s) => s.trim());
      if (header.some((s) => !s) || new Set(header).size !== header.length) invalid(`${label} CSV 表头无效。`);
      return;
    }
    if (values.length !== header.length) invalid(`${label} CSV 列数不一致。`);
    return Object.fromEntries(header.map((key, i) => [key, values[i]!]));
  };
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') { field += '"'; i++; }
      else if (ch === '"') { quoted = false; closed = true; }
      else field += ch;
    } else if (ch === ',' || ch === '\r' || ch === '\n') {
      if (ch === ',') { row.push(field); field = ''; closed = false; }
      else {
        if (ch === '\r' && text[i + 1] === '\n') i++;
        const record = emit(); if (record) yield record;
      }
    } else if (ch === '"' && !field && !closed) quoted = true;
    else {
      if (closed || ch === '"') invalid(`${label} CSV 引号无效。`);
      field += ch;
    }
  }
  if (quoted) invalid(`${label} CSV 引号未闭合。`);
  if (field || row.length || closed) { const record = emit(); if (record) yield record; }
  if (!header) invalid(`${label} CSV 为空。`);
}

function required(row: Record<string, string>, key: string, label: string): string {
  const value = row[key]?.trim();
  if (!value) invalid(`${label} 缺少 ${key}。`);
  return value!;
}

function date(value: string): string {
  if (!/^\d{8}$/.test(value)) invalid(`开行日无效：${value}`);
  validateTrainDate(`${value.slice(0, 4)}-${value.slice(4, 6)}-${value.slice(6)}`);
  return value;
}

function time(value: string, label: string): number {
  const match = /^(\d+):(\d{2}):(\d{2})$/.exec(value);
  if (!match || Number(match[2]) > 59 || Number(match[3]) > 59) invalid(`${label} 时间无效：${value}`);
  const seconds = Number(match![1]) * 3600 + Number(match![2]) * 60 + Number(match![3]);
  if (!Number.isSafeInteger(seconds)) invalid(`${label} 时间溢出。`);
  return seconds / 60;
}

export interface GtfsResult {
  schedule: Record<string, CrSourceTrain>;
  stations: Record<string, CrSourceStation>;
  totalTrainCount: number;
  skippedTrains: Array<{ code: string; number: string; reason: string }>;
  correctedArrivals: Array<{ code: string; number: string; station: string; original: number; corrected: number }>;
}

/** GTFS 决定所有车次及开行日；仅修复前后时刻能共同验证的跨午夜到达日期。 */
export function readGtfsArchive(file: string, trainDate: string): GtfsResult {
  const selectedDate = validateTrainDate(trainDate).replaceAll('-', '');
  const tables = readTables(file);
  const rows = (name: string): Generator<Record<string, string>> => csv(tables.get(name)!, name);
  const services = new Map<string, Set<string>>();
  const service = (id: string): Set<string> => {
    if (!services.has(id)) services.set(id, new Set());
    return services.get(id)!;
  };
  if (tables.has('calendar.txt')) for (const row of rows('calendar.txt')) {
    const id = required(row, 'service_id', 'calendar.txt');
    if (services.has(id)) invalid(`重复 service_id：${id}`);
    const start = date(required(row, 'start_date', id)), end = date(required(row, 'end_date', id));
    if (start > end) invalid(`${id} 日期区间倒序。`);
    const weekdays = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
    for (const key of weekdays) if (!['0', '1'].includes(row[key]!)) invalid(`${id}.${key} 无效。`);
    const days = service(id);
    const endTime = Date.parse(`${end.slice(0, 4)}-${end.slice(4, 6)}-${end.slice(6)}T00:00:00Z`);
    for (let day = new Date(`${start.slice(0, 4)}-${start.slice(4, 6)}-${start.slice(6)}T00:00:00Z`);
      day.getTime() <= endTime; day.setUTCDate(day.getUTCDate() + 1)) {
      if (row[weekdays[day.getUTCDay()]!] === '1') days.add(day.toISOString().slice(0, 10).replaceAll('-', ''));
    }
  }
  const exceptions = new Set<string>();
  if (tables.has('calendar_dates.txt')) for (const row of rows('calendar_dates.txt')) {
    const id = required(row, 'service_id', 'calendar_dates.txt'), day = date(required(row, 'date', id));
    const key = `${id}:${day}`;
    if (exceptions.has(key)) invalid(`重复开行日例外：${key}`);
    exceptions.add(key);
    if (row.exception_type === '1') service(id).add(day);
    else if (row.exception_type === '2') service(id).delete(day);
    else invalid(`${id} exception_type 无效。`);
  }
  const stopNames = new Map<string, string>();
  for (const row of rows('stops.txt')) {
    const id = required(row, 'stop_id', 'stops.txt');
    if (stopNames.has(id)) invalid(`重复 stop_id：${id}`);
    stopNames.set(id, required(row, 'stop_name', id).replace(/\s+/g, ''));
  }
  const pinyin = new Map<string, string>();
  if (tables.has('translations.txt')) for (const row of rows('translations.txt')) {
    if (row.table_name === 'stops' && row.field_name === 'stop_name' && row.language === 'zh-Latn-pinyin'
      && row.record_id && row.translation) pinyin.set(row.record_id, row.translation.trim());
  }
  const trips = new Map<string, { name: string; days: string[] }>();
  for (const row of rows('trips.txt')) {
    const id = required(row, 'trip_id', 'trips.txt'), serviceId = required(row, 'service_id', id);
    if (trips.has(id) || !services.has(serviceId)) invalid(`重复 trip_id 或未知 service_id：${id}`);
    trips.set(id, { name: required(row, 'trip_short_name', id), days: [...services.get(serviceId)!].sort() });
  }
  const stopRows = new Map<string, Array<{ sequence: number; stopId: string; arrive: number; leave: number }>>();
  for (const row of rows('stop_times.txt')) {
    const id = required(row, 'trip_id', 'stop_times.txt'), stopId = required(row, 'stop_id', id);
    if (!trips.has(id) || !stopNames.has(stopId)) invalid(`${id} 引用了未知车次或停站。`);
    if (!trips.get(id)!.days.includes(selectedDate)) continue;
    const sequence = Number(required(row, 'stop_sequence', id));
    if (!Number.isSafeInteger(sequence) || sequence < 0) invalid(`${id} stop_sequence 无效。`);
    const list = stopRows.get(id) ?? [];
    list.push({ sequence, stopId, arrive: time(required(row, 'arrival_time', id), id), leave: time(required(row, 'departure_time', id), id) });
    stopRows.set(id, list);
  }
  const result: GtfsResult = { schedule: Object.create(null), stations: Object.create(null), totalTrainCount: trips.size, skippedTrains: [], correctedArrivals: [] };
  for (const [code, trip] of trips) {
    if (!trip.days.includes(selectedDate)) continue;
    const list = (stopRows.get(code) ?? []).sort((a, b) => a.sequence - b.sequence);
    if (new Set(list.map((s) => s.sequence)).size !== list.length) invalid(`${code} 停站顺序重复。`);
    if (list.length < 2) { result.skippedTrains.push({ code, number: trip.name, reason: '不足两个停站' }); continue; }
    if (Object.hasOwn(result.schedule, trip.name)) invalid(`${selectedDate} 有重复车次名：${trip.name}`);
    let previous = -1;
    const stops = list.map((stop, index) => {
      let { arrive, leave } = stop;
      if (index === list.length - 1) leave = arrive;
      else if (index > 0 && leave < arrive && Math.floor(arrive / 1440) === Math.floor(leave / 1440)
        && previous <= arrive - 1440 && arrive - 1440 <= leave) {
        result.correctedArrivals.push({ code, number: trip.name, station: stopNames.get(stop.stopId)!, original: arrive, corrected: arrive - 1440 });
        arrive -= 1440;
      }
      if (arrive < previous || leave < arrive) invalid(`${trip.name} 在 ${stopNames.get(stop.stopId)} 的时刻倒序。`);
      previous = leave;
      const name = stopNames.get(stop.stopId)!;
      // 同名异码只保留首条资料；停站记录仍保留各自原始电报码。
      result.stations[name] ??= { telecode: stop.stopId, pinyin: pinyin.get(stop.stopId) ?? '', pinyin_short: '', cityName: '' };
      return { station: name, stationTelecode: stop.stopId, arrive, leave };
    });
    result.schedule[trip.name] = { railgoCode: code, rundays: trip.days, stops };
  }
  if (!Object.keys(result.schedule).length) invalid(`数据包中没有 ${trainDate} 开行的有效车次。`);
  return result;
}
