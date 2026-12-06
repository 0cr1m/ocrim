import fs from 'node:fs';
import { crc32, inflateRawSync } from 'node:zlib';

const MAX_MEMBER_BYTES = 64 * 1024 * 1024;

/** 仅在内存读取根目录白名单成员，严格校验目录、长度、CRC 和重复文件。 */
export function readZipMembers(file: string, source: string, select: (name: string) => string | undefined): Map<string, Buffer> {
  const invalid = (message: string): never => { throw new Error(`${source} ${message}`); };
  if (fs.statSync(file).size > 256 * 1024 * 1024) invalid('ZIP 过大。');
  const zip = fs.readFileSync(file);
  let eocd = -1;
  for (let offset = zip.length - 22; offset >= Math.max(0, zip.length - 65557); offset--) {
    if (zip.readUInt32LE(offset) === 0x06054b50 && offset + 22 + zip.readUInt16LE(offset + 20) === zip.length) { eocd = offset; break; }
  }
  if (eocd < 0 || zip.readUInt32LE(eocd + 4) !== 0) invalid('ZIP 目录无效。');
  const count = zip.readUInt16LE(eocd + 10), start = zip.readUInt32LE(eocd + 16);
  if (count === 0xffff || count !== zip.readUInt16LE(eocd + 8) || start + zip.readUInt32LE(eocd + 12) !== eocd) invalid('ZIP 目录无效。');
  const output = new Map<string, Buffer>();
  let position = start;
  for (let i = 0; i < count; i++) {
    if (position + 46 > eocd || zip.readUInt32LE(position) !== 0x02014b50) invalid('ZIP 成员无效。');
    const length = zip.readUInt16LE(position + 28);
    const next = position + 46 + length + zip.readUInt16LE(position + 30) + zip.readUInt16LE(position + 32);
    if (next > eocd) invalid('ZIP 成员越界。');
    const name = select(zip.subarray(position + 46, position + 46 + length).toString('utf8'));
    if (name !== undefined) {
      const flags = zip.readUInt16LE(position + 8), method = zip.readUInt16LE(position + 10);
      const size = zip.readUInt32LE(position + 24), local = zip.readUInt32LE(position + 42);
      if (output.has(name) || (flags & 1) || ![0, 8].includes(method) || size > MAX_MEMBER_BYTES
        || local + 30 > start || zip.readUInt32LE(local) !== 0x04034b50) invalid(`ZIP 成员 ${name} 无效或重复。`);
      const dataStart = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
      const end = dataStart + zip.readUInt32LE(position + 20);
      if (end > start) invalid(`ZIP 成员 ${name} 越界。`);
      const raw = zip.subarray(dataStart, end);
      const bytes = method === 8 ? inflateRawSync(raw, { maxOutputLength: MAX_MEMBER_BYTES }) : raw;
      if (bytes.length !== size || crc32(bytes) !== zip.readUInt32LE(position + 16)) invalid(`ZIP 成员 ${name} 长度或 CRC 不一致。`);
      output.set(name, bytes);
    }
    position = next;
  }
  if (position !== eocd) invalid('ZIP 目录长度无效。');
  return output;
}
