/** 路路通离线数据包的站名索引、时刻、开行规则和交路解析。 */
import { validateTrainDate } from './pipeline-options.ts';
import { readZipMembers } from './zip-members.ts';

const MS_PER_DAY = 24 * 60 * 60 * 1000;
const LLTSKB_WINDOW_DAYS_BEFORE = 15;
const LLTSKB_WINDOW_DAYS_AFTER = 60;

interface LltskbStop { station: string; arrive: string; leave: string }
interface LltskbTrain { name?: string; stops: LltskbStop[]; type?: string; rundays: string[] }
interface RunRule { period: number; mask: number }
interface ParsedLltskbRecord { sourceName: string; stops: LltskbStop[]; activeOrdinals: number[] }
interface JlbRecord { startDate: number; endDate: number; name: string }
type JlbIndex = Map<string, JlbRecord[]>;
type StationNameEntry = Record<string, string>;

const utf8Decoder = new TextDecoder('utf-8', { fatal: true });

// 路路通的索引和日期分别按 255 与 128 进位编码。
function readIndex(buf: Buffer, offset: number): number {
  return buf.readUInt8(offset) * 255 + buf.readUInt8(offset + 1);
}

function readDateNumber(buf: Buffer, offset: number): number {
  return buf.readUInt8(offset)
    + buf.readUInt8(offset + 1) * 128
    + buf.readUInt8(offset + 2) * 16384
    + buf.readUInt8(offset + 3) * 2097152;
}

function decodeModifiedUtf8(data: Buffer): string {
  const out: number[] = [];
  for (let i = 0; i < data.length; i += 1) {
    if (data[i] === 0xc0 && i + 1 < data.length && data[i + 1] === 0x80) {
      out.push(0x00);
      i += 1;
    } else {
      out.push(data[i]!);
    }
  }
  const bytes = Buffer.from(out);
  try { return utf8Decoder.decode(bytes); }
  catch { return bytes.toString('latin1'); }
}

function readJavaUtf(buf: Buffer, pos: number): [string, number] {
  if (pos + 2 > buf.length) throw new Error('路路通索引记录不完整。');
  const start = pos + 2;
  const end = start + buf.readUInt16BE(pos);
  if (end > buf.length) throw new Error('路路通索引字符串不完整。');
  return [decodeModifiedUtf8(buf.subarray(start, end)), end];
}

function dateNumberToOrdinal(value: number): number {
  const date = String(value);
  if (date.length !== 8) return NaN;
  const iso = `${date.slice(0, 4)}-${date.slice(4, 6)}-${date.slice(6)}`;
  const time = Date.parse(`${iso}T00:00:00Z`);
  return Number.isFinite(time) && new Date(time).toISOString().startsWith(iso) ? time / MS_PER_DAY : NaN;
}

function formatTime(minutes: number): string {
  return `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
}

export function expandAbbreviatedTrainName(name: string): string {
  const parts = name.split('/');
  if (parts.length < 2) return name;

  const reference = parts
    .map((part) => part.match(/^([A-Z]+)(\d+)$/))
    .find((match) => match !== null);
  if (!reference) return name;

  const [, prefix = '', referenceDigits = ''] = reference;
  return parts.map((part) => {
    if (!/^\d+$/.test(part) || part.length >= referenceDigits.length) return part;
    return `${prefix}${referenceDigits.slice(0, referenceDigits.length - part.length)}${part}`;
  }).join('/');
}

function normalizeTrainName(name: string): string {
  if (!name) {
    return '';
  }
  let out = name;
  if (out.includes(' [')) {
    out = out.split(' [', 1)[0] || '';
  }
  if (out.includes('[')) {
    out = out.split('[', 1)[0] || '';
  }
  if (!out) {
    return '';
  }
  const tail = out[out.length - 1] || '';
  if (tail > 'A' && tail < 'Z') {
    out = out.slice(0, -1);
  }
  return expandAbbreviatedTrainName(out);
}

function normalizeJlbTrains(value: string): string {
  if (!value) {
    return value;
  }
  const parts = value.split('#');
  const out: string[] = [];
  for (const part of parts) {
    if (!part) {
      continue;
    }
    if (out.length) {
      out.push('#/');
    } else {
      out.push('/');
    }
    if (!part.includes('/')) {
      out.push(part);
      out.push('/');
      continue;
    }
    const items = part.replace(/\n/g, '').split('/');
    const base = items[0] || '';
    out.push(base);
    for (const item of items.slice(1)) {
      out.push('/');
      if (base.length - item.length <= 0) {
        out.push(base);
      } else {
        out.push(base.slice(0, base.length - item.length));
        out.push(item);
      }
    }
    out.push('/');
  }
  return out.join('');
}

function selectJlbRecord(trainName: string, date: number, index: JlbIndex): JlbRecord | undefined {
  for (const code of normalizeTrainName(trainName).split('/')) {
    const record = index.get(code)?.find(({ startDate, endDate }) =>
      (!startDate || date >= startDate) && (!endDate || date <= endDate));
    if (record) return record;
  }
}

function parseRules(buf: Buffer): RunRule[] {
  const rules: RunRule[] = [];
  for (const line of buf.toString('utf8').split(/\r?\n/)) {
    const [period, mask] = line.trim().split(/\s+/).map(Number);
    if (Number.isFinite(period) && Number.isFinite(mask)) rules.push({ period: period || 1, mask: mask! });
  }
  return rules;
}

function parseIndexFile(buf: Buffer): string[] {
  if (buf.length < 2) {
    return [];
  }
  const count = buf.readUInt16BE(0);
  let pos = 2;
  const items: string[] = [];
  for (let i = 0; i < count; i += 1) {
    const [s, next] = readJavaUtf(buf, pos);
    items.push(s);
    pos = next;
  }
  return items;
}

function parseStationName(buf: Buffer): StationNameEntry[] {
  const text = buf.toString('utf8');
  const line = text ? text.split(/\r?\n/)[0] || '' : '';
  let parts = line.split("'");
  if (parts.length === 1) {
    parts = line.split('"');
  }
  if (parts.length < 2) {
    return [];
  }
  const entries: StationNameEntry[] = [];
  const items = (parts[1] || '').split('@');
  for (const item of items) {
    if (!item) {
      continue;
    }
    const fields = item.split('|');
    const record: Record<string, string> = { raw: item };
    if (fields.length > 1) {
      record.name = fields[1] || '';
    }
    if (fields.length > 2) {
      record.code = fields[2] || '';
      record.telecode = fields[2] || '';
    }
    if (fields.length > 3) {
      record.pinyin = fields[3] || '';
    }
    if (fields.length > 4) {
      record.pinyin_short = fields[4] || '';
    }
    if (fields.length > 7) {
      record.location = fields[7] || '';
      record.cityName = fields[7] || '';
    }
    entries.push(record);
  }
  return entries;
}

function buildStationInfoMap(stationEntries: StationNameEntry[]): Record<string, StationNameEntry> {
  const stationInfoMap: Record<string, StationNameEntry> = Object.create(null);
  for (const stationEntry of stationEntries) {
    const name = typeof stationEntry.name === 'string'
      ? stationEntry.name.trim()
      : '';
    if (!name) {
      continue;
    }
    const cityName = typeof stationEntry.cityName === 'string'
      ? stationEntry.cityName.trim()
      : '';
    stationInfoMap[name] = {
      telecode: stationEntry.telecode || stationEntry.code || '',
      code: stationEntry.code || stationEntry.telecode || '',
      pinyin: stationEntry.pinyin || '',
      pinyin_short: stationEntry.pinyin_short || '',
      location: stationEntry.location || '',
      ...(cityName ? { cityName } : {}),
    };
  }
  return stationInfoMap;
}


function ordinalToCompactDate(ordinal: number): string {
  return new Date(ordinal * MS_PER_DAY).toISOString().slice(0, 10).replaceAll('-', '');
}

function parseTimetable(
  buf: Buffer,
  trainNames: string[],
  stationNames: string[],
  rules: RunRule[],
  windowStartOrdinal: number,
  windowEndOrdinal: number,
): ParsedLltskbRecord[] {
  const trains: ParsedLltskbRecord[] = [];
  for (let offset = 0; offset + 17 <= buf.length;) {
    const trainIndex = readIndex(buf, offset);
    const start = dateNumberToOrdinal(readDateNumber(buf, offset + 5));
    const end = dateNumberToOrdinal(readDateNumber(buf, offset + 9));
    const rule = rules[readIndex(buf, offset + 13)];
    const count = readIndex(buf, offset + 15);
    offset += 17;
    const next = offset + count * 7;
    if (next > buf.length) throw new Error('路路通时刻表停站记录不完整。');
    const effectiveStart = Math.max(windowStartOrdinal, start);
    const effectiveEnd = Math.min(windowEndOrdinal, end);
    if (Number.isFinite(effectiveStart) && Number.isFinite(effectiveEnd) && effectiveStart <= effectiveEnd) {
      const activeOrdinals: number[] = [];
      for (let day = effectiveStart; day <= effectiveEnd; day += 1) {
        if (runsByRule(rule, day - start)) activeOrdinals.push(day);
      }
      if (activeOrdinals.length > 0) {
        const stops: LltskbStop[] = [];
        for (let position = offset; position < next; position += 7) {
          const stationIndex = readIndex(buf, position);
          const arrive = buf.readUInt8(position + 2) * 60 + buf.readUInt8(position + 3);
          const leave = (arrive + buf.readUInt8(position + 4)) % 1440;
          stops.push({
            station: stationNames[stationIndex] || String(stationIndex),
            arrive: formatTime(arrive),
            leave: formatTime(leave),
          });
        }
        trains.push({ sourceName: trainNames[trainIndex] || String(trainIndex), stops, activeOrdinals });
      }
    }
    offset = next;
  }
  return trains;
}

function runsByRule(rule: RunRule | undefined, daysFromStart: number): boolean {
  if (!rule || rule.period === 1) return true;
  return ((1 << (daysFromStart % rule.period)) & rule.mask) > 0;
}

/** 交路表按号码索引，保留原始顺序以选择首条符合日期的车型记录。 */
function parseJlbIndex(buf: Buffer): JlbIndex {
  const index: JlbIndex = new Map();
  if (buf.length < 4) return index;
  const count = buf.readUInt32BE(0);
  let offset = 4;
  for (let i = 0; i < count; i++) {
    if (offset + 19 > buf.length) throw new Error('路路通交路记录不完整。');
    const startDate = buf.readUInt32BE(offset);
    const endDate = buf.readUInt32BE(offset + 4);
    const nameLength = buf.readUInt8(offset + 18);
    offset += 19;
    const name = buf.toString('utf8', offset, offset + nameLength);
    offset += nameLength;
    if (offset >= buf.length) throw new Error('路路通交路车型记录不完整。');
    const trainLength = buf.readUInt8(offset++);
    if (offset + trainLength > buf.length) throw new Error('路路通交路车次记录不完整。');
    const codes = normalizeJlbTrains(buf.toString('utf8', offset, offset + trainLength));
    offset += trainLength;
    const record = { startDate, endDate, name };
    for (const code of codes.split(/[/#]/).filter(Boolean)) {
      const records = index.get(code);
      if (records) records.push(record);
      else index.set(code, [record]);
    }
  }
  return index;
}

function normalizeTrainType(type: string): string {
  const source = type.trim();
  if (!source) return source;

  const compact = source
    .replace(/\s+/g, '')
    .replace(/重连/g, '重联');
  const hasDirectDischarge = /直排/.test(compact);
  const conventionalMatch = compact.match(/25[A-Z]/);

  if (conventionalMatch) {
    const conventionalModel = conventionalMatch[0];
    const isBSP = /BSP|庞巴迪/.test(compact);
    let powerType = '';

    if (/DC600V|直供600V|600V/.test(compact)) {
      powerType = 'DC600V';
    } else if (/AC380V|AC380|380V/.test(compact)) {
      powerType = 'AC380V';
    }

    return [isBSP ? 'BSP' : '', conventionalModel, powerType, hasDirectDischarge ? '直排' : '']
      .filter(Boolean)
      .join(' ');
  }

  const modelMatch = compact.match(/^[A-Z0-9-]+/);

  if (!modelMatch) return source;

  const model = modelMatch[0];

  const hasLongFormation = /长编组/.test(compact);
  const hasReunion = (/重联/.test(compact))
    && !/不能重联|不可重联|不重联/.test(compact);

  return model
    + (hasLongFormation ? '长编组' : '')
    + (hasReunion ? '重联' : '')
    + (hasDirectDischarge ? '直排' : '');
}

const TRAIN_MEMBERS = Array.from({ length: 20 }, (_, index) => `t${index}.dat`);
const MEMBERS = new Set([...TRAIN_MEMBERS, 's.i', 't.i', 't.rule', 'jlb.dat', 'station_name.js']);

/** 复用原有路路通站名、开行规则和交路解析，生成覆盖基准日前后的多日时刻表。 */
export function readLltskbArchive(file: string, trainDate: string): {
  schedule: Record<string, LltskbTrain>;
  stations: Record<string, StationNameEntry>;
  stationEntries: StationNameEntry[];
  selectedTrainCount: number;
} {
  const date = new Date(`${validateTrainDate(trainDate)}T00:00:00Z`);
  const members = readZipMembers(file, '路路通', (name) => {
    const lower = name.toLowerCase();
    return MEMBERS.has(lower) ? lower : undefined;
  });
  const sIndex = members.get('s.i');
  const tIndex = members.get('t.i');
  if (!sIndex || !tIndex) throw new Error('路路通数据包缺少 s.i 或 t.i。');

  const trainNames = parseIndexFile(tIndex);
  const stationNames = parseIndexFile(sIndex);
  const ruleFile = members.get('t.rule');
  const rules = ruleFile ? parseRules(ruleFile) : [];
  const jlbFile = members.get('jlb.dat');
  const jlbIndex = jlbFile ? parseJlbIndex(jlbFile) : undefined;
  const targetOrdinal = date.getTime() / MS_PER_DAY;
  const windowStartOrdinal = targetOrdinal - LLTSKB_WINDOW_DAYS_BEFORE;
  const windowEndOrdinal = targetOrdinal + LLTSKB_WINDOW_DAYS_AFTER;
  const compactTargetDate = trainDate.replaceAll('-', '');

  type DailySelection = { sourceName: string; suffix: string; stops: LltskbStop[]; type?: string };
  const byTrainByDay = new Map<string, Map<number, DailySelection>>();
  for (const member of TRAIN_MEMBERS) {
    const bytes = members.get(member);
    if (!bytes) continue;
    for (const record of parseTimetable(bytes, trainNames, stationNames, rules, windowStartOrdinal, windowEndOrdinal)) {
      const suffix = /\d([B-Y])$/.exec(record.sourceName)?.[1] ?? '';
      const trainNumber = expandAbbreviatedTrainName(record.sourceName.slice(0, record.sourceName.length - suffix.length));
      let perDay = byTrainByDay.get(trainNumber);
      if (!perDay) {
        perDay = new Map();
        byTrainByDay.set(trainNumber, perDay);
      }
      for (const dayOrdinal of record.activeOrdinals) {
        const existing = perDay.get(dayOrdinal);
        if (existing && existing.suffix !== suffix) {
          if (dayOrdinal === targetOrdinal) {
            console.warn(`路路通警告：${trainDate} 的 ${trainNumber} 有多个后缀版本，保留 ${existing.sourceName}，跳过 ${record.sourceName}。`);
          }
          continue;
        }
        const selection: DailySelection = {
          sourceName: record.sourceName,
          suffix,
          stops: record.stops,
        };
        if (jlbIndex?.size) {
          const dayNumber = Number(ordinalToCompactDate(dayOrdinal));
          selection.type = normalizeTrainType(selectJlbRecord(record.sourceName, dayNumber, jlbIndex)?.name ?? '');
        }
        perDay.set(dayOrdinal, selection);
      }
    }
  }

  const schedule: Record<string, LltskbTrain> = Object.create(null);
  let selectedTrainCount = 0;
  for (const [trainNumber, perDay] of byTrainByDay) {
    if (perDay.has(targetOrdinal)) selectedTrainCount += 1;
    const grouped = new Map<string, {
      stops: LltskbStop[];
      rundays: string[];
      targetType?: string;
      fallbackType?: string;
      hasJlbField: boolean;
    }>();
    const sortedDays = [...perDay.keys()].sort((a, b) => a - b);
    for (const dayOrdinal of sortedDays) {
      const selection = perDay.get(dayOrdinal)!;
      // 按停站与时刻合并同车次方案，避免交路表 jlb.dat 在远期截止日后缺失车型导致全量车次翻倍拆分。
      const signature = JSON.stringify(selection.stops);
      let variant = grouped.get(signature);
      if (!variant) {
        variant = {
          stops: selection.stops,
          rundays: [],
          hasJlbField: selection.type !== undefined,
        };
        grouped.set(signature, variant);
      }
      variant.rundays.push(ordinalToCompactDate(dayOrdinal));
      if (selection.type !== undefined) {
        variant.hasJlbField = true;
        if (dayOrdinal === targetOrdinal) {
          variant.targetType = selection.type;
        } else if (selection.type && variant.fallbackType === undefined) {
          variant.fallbackType = selection.type;
        }
      }
    }
    const variants: LltskbTrain[] = [...grouped.values()].map((variant) => {
      const resolvedType = variant.targetType !== undefined
        ? (variant.targetType || variant.fallbackType || '')
        : (variant.fallbackType ?? (variant.hasJlbField ? '' : undefined));
      return {
        stops: variant.stops,
        ...(resolvedType !== undefined ? { type: resolvedType } : {}),
        rundays: variant.rundays,
      };
    });
    const defaultIndex = variants.findIndex((variant) => variant.rundays.includes(compactTargetDate));
    const ordered = defaultIndex > 0
      ? [variants[defaultIndex]!, ...variants.slice(0, defaultIndex), ...variants.slice(defaultIndex + 1)]
      : variants;
    ordered.forEach((variant, index) => {
      if (index === 0) schedule[trainNumber] = variant;
      else schedule[`${trainNumber}#${index + 1}`] = { ...variant, name: trainNumber };
    });
  }
  if (selectedTrainCount === 0) throw new Error(`路路通数据包中没有 ${trainDate} 开行的车次。`);
  const stationFile = members.get('station_name.js');
  const stationEntries = stationFile ? parseStationName(stationFile) : [];
  return { schedule, stations: buildStationInfoMap(stationEntries), stationEntries, selectedTrainCount };
}
