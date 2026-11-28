/** 只提取官方 ZIP 中的 railgo.sqlite，不使用系统解压程序或归档内的输出路径。 */
import fs from 'node:fs';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { crc32, createInflateRaw } from 'node:zlib';

const MAX_DATABASE_BYTES = 512 * 1024 * 1024;

export async function extractRailgoDatabase(archivePath: string, databasePath: string): Promise<void> {
  const zip = fs.readFileSync(archivePath);
  const invalid = () => new Error('RailGo ZIP 格式无效、损坏或不受支持。');
  let eocd = -1;
  for (let offset = zip.length - 22; offset >= Math.max(0, zip.length - 65557); offset -= 1) {
    if (zip.readUInt32LE(offset) === 0x06054b50 && offset + 22 + zip.readUInt16LE(offset + 20) === zip.length) {
      eocd = offset;
      break;
    }
  }
  if (eocd < 0 || zip.readUInt32LE(eocd + 4) !== 0) throw invalid();
  const count = zip.readUInt16LE(eocd + 10);
  const end = zip.readUInt32LE(eocd + 16) + zip.readUInt32LE(eocd + 12);
  if (count === 0xffff || count !== zip.readUInt16LE(eocd + 8) || end !== eocd) throw invalid();
  let position = zip.readUInt32LE(eocd + 16);
  let entry: { method: number; size: number; checksum: number; payload: Buffer } | undefined;
  for (let index = 0; index < count; index += 1) {
    if (position + 46 > end || zip.readUInt32LE(position) !== 0x02014b50) throw invalid();
    const nameLength = zip.readUInt16LE(position + 28);
    const next = position + 46 + nameLength + zip.readUInt16LE(position + 30) + zip.readUInt16LE(position + 32);
    if (next > end) throw invalid();
    const name = zip.subarray(position + 46, position + 46 + nameLength).toString('utf8');
    if (name === 'railgo.sqlite') {
      const flags = zip.readUInt16LE(position + 8);
      const method = zip.readUInt16LE(position + 10);
      const size = zip.readUInt32LE(position + 24);
      const local = zip.readUInt32LE(position + 42);
      if (entry || (flags & 1) || (method !== 0 && method !== 8) || size < 16 || size > MAX_DATABASE_BYTES
        || local + 30 > zip.readUInt32LE(eocd + 16) || zip.readUInt32LE(local) !== 0x04034b50) throw invalid();
      const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
      const finish = start + zip.readUInt32LE(position + 20);
      if (finish > zip.readUInt32LE(eocd + 16)) throw invalid();
      entry = { method, size, checksum: zip.readUInt32LE(position + 16), payload: zip.subarray(start, finish) };
    }
    position = next;
  }
  if (position !== end || !entry) throw new Error('RailGo ZIP 缺少唯一的 railgo.sqlite 数据库。');
  let size = 0;
  let checksum = 0;
  const verify = new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      size += chunk.length;
      if (size > entry!.size) { callback(invalid()); return; }
      checksum = crc32(chunk, checksum);
      callback(null, chunk);
    },
    flush(callback) { callback(size === entry!.size && checksum === entry!.checksum ? undefined : invalid()); },
  });
  const source = Readable.from([entry.payload]);
  const output = fs.createWriteStream(databasePath, { flags: 'wx' });
  if (entry.method === 8) await pipeline(source, createInflateRaw(), verify, output);
  else await pipeline(source, verify, output);
}
