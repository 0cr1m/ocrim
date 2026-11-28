import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { crc32, deflateRawSync } from 'node:zlib';
export const stops = [
  { station: '甲站', stationTelecode: 'AAA', day: 0, arrive: '06:30', depart: '06:30' },
  { station: '乙站', stationTelecode: 'BBB', day: 0, arrive: '11:24', depart: '11:24' },
];
export const baseTrain = {
  code: '24000000G10L', number: 'G1', numberFull: JSON.stringify(['G1']), type: '高速',
  car: 'CR400BF-S', carOwner: '上海动车段', runner: '上海客运段', bureauName: '上局',
  timetable: JSON.stringify(stops), rundays: JSON.stringify(['20261014', '20261015']),
  route: JSON.stringify([[116.3, 39.8], [121.3, 31.2]]),
};

/** 数据库按上游契约生成，保留 route，避免联网或依赖实际 MongoDB。 */
export function createDatabase(file: string, trains: Array<Record<string, string | null>> = [baseTrain]): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const database = new DatabaseSync(file);
  try {
    database.exec(`
      CREATE TABLE trains (code TEXT PRIMARY KEY, number TEXT, numberFull TEXT, type TEXT, car TEXT,
        carOwner TEXT, runner TEXT, bureauName TEXT, timetable TEXT, rundays TEXT, route TEXT);
      CREATE TABLE stations (name TEXT, telecode TEXT, pinyin TEXT, pinyinTriple TEXT, city TEXT);
      INSERT INTO stations VALUES ('甲站', 'AAA', 'Jiazhan', 'jz', '甲市'), ('乙站', 'BBB', 'Yizhan', 'yz', '乙市');
    `);
    const insert = database.prepare('INSERT INTO trains VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
    for (const train of trains) insert.run(...['code', 'number', 'numberFull', 'type', 'car', 'carOwner', 'runner', 'bureauName', 'timetable', 'rundays', 'route'].map((key) => train[key] ?? null));
  } finally { database.close(); }
}

/** 生成标准 ZIP，覆盖 deflate、stored、CRC、重复成员；无需外部工具。 */
export function zipFiles(files: Array<[string, Buffer | string]>, method = 8): Buffer {
  const locals: Buffer[] = [];
  const entries: Buffer[] = [];
  let offset = 0;
  for (const [name, value] of files) {
    const bytes = Buffer.isBuffer(value) ? value : Buffer.from(value);
    const filename = Buffer.from(name);
    const payload = method === 8 ? deflateRawSync(bytes) : bytes;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(crc32(bytes), 14);
    local.writeUInt32LE(payload.length, 18);
    local.writeUInt32LE(bytes.length, 22);
    local.writeUInt16LE(filename.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(method, 10);
    central.writeUInt32LE(crc32(bytes), 16);
    central.writeUInt32LE(payload.length, 20);
    central.writeUInt32LE(bytes.length, 24);
    central.writeUInt16LE(filename.length, 28);
    central.writeUInt32LE(offset, 42);
    locals.push(local, filename, payload);
    entries.push(central, filename);
    offset += local.length + filename.length + payload.length;
  }
  const central = Buffer.concat(entries);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(central.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, central, end]);
}


export function zipDatabase(bytes: Buffer, names = ['railgo.sqlite'], method = 8): Buffer {
  return zipFiles(names.map((name) => [name, bytes]), method);
}
