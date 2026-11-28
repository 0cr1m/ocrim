/** OSM 发布格式：JSON 字段列和字典 + 保持原始整数精度的几何 varint；不依赖 Node API。 */
import { encodeUtf8, decodeUtf8 } from '../internal/utf8.ts';

export const OSM_HYBRID_MAGIC = 'OSMCOL01';
const HEADER_BYTES = 16;
const MAGIC_BYTES = Object.freeze([79, 83, 77, 67, 79, 76, 48, 49]);
const SEGMENT_TAGS = Object.freeze(['N', 'B', 'T'] as const);
const CHUNK_BYTES = 64 * 1024;

interface HybridEnvelope {
  root: Record<string, unknown>;
  shapes: string[][];
  wayShapes: number[];
  columns: Record<string, unknown[] | null>;
  tags: unknown[];
  reversedSegmentKeys?: number[];
}

/** 判断 JSON 对象记录；排除 null 和数组，无副作用。 */
function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** 检查 JSON 记录的原型和可序列化行为；拒绝实例、Symbol 字段和自定义 toJSON，无输入修改。 */
function assertPlainRecord(value: Record<string, unknown>, context: string): void {
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) throw new Error(`${context} 包含非 JSON 对象`);
  if (Object.getOwnPropertySymbols(value).length) throw new Error(`${context} 包含 Symbol 字段`);
  if (typeof value.toJSON === 'function') throw new Error(`${context} 包含自定义 toJSON`);
}

/** 设置对象自有字段；保留 __proto__ 等 JSON 键，不触发原型赋值，无异常吞并。 */
function setField(record: Record<string, unknown>, key: string, value: unknown): void {
  if (key === '__proto__') {
    Object.defineProperty(record, key, { value, enumerable: true, writable: true, configurable: true });
  } else {
    record[key] = value;
  }
}

/** 检查值可无损写为 JSON；拒绝循环、非有限数、负零、稀疏数组及非 JSON 类型，不修改输入。 */
function assertJson(value: unknown, context: string, ancestors = new Set<object>()): void {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return;
  if (typeof value === 'number') {
    if (!Number.isFinite(value) || Object.is(value, -0)) throw new Error(`${context} 包含不可无损发布的数值`);
    return;
  }
  if (typeof value !== 'object') throw new Error(`${context} 包含非 JSON 值`);
  if (ancestors.has(value)) throw new Error(`${context} 包含循环引用`);
  ancestors.add(value);
  if (Array.isArray(value)) {
    assertDenseArray(value, context);
    for (let index = 0; index < value.length; index += 1) {
      assertJson(value[index], context, ancestors);
    }
  } else {
    assertPlainRecord(value as Record<string, unknown>, context);
    for (const item of Object.values(value)) assertJson(item, context, ancestors);
  }
  ancestors.delete(value);
}

/**
 * 检查仅由 JSON.parse 创建的值；解析器已排除循环、原型实例、Symbol 和稀疏数组。
 * 输入只限本 decoder 刚解析的元数据；仅验证 JSON 数字的有限性和负零，无副作用。
 */
function validateParsedJson(value: unknown, context: string): void {
  if (typeof value === 'number') {
    if (!Number.isFinite(value) || Object.is(value, -0)) throw new Error(`${context} 包含不可无损发布的数值`);
  } else if (Array.isArray(value)) {
    for (const item of value) validateParsedJson(item, context);
  } else if (isRecord(value)) {
    for (const item of Object.values(value)) validateParsedJson(item, context);
  }
}

/** 复制已检查的 JSON 值，使重复标签的嵌套对象也独立；保留字段顺序，无输入修改。 */
function cloneJson(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(cloneJson);
  if (!isRecord(value)) return value;
  const output: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) setField(output, key, cloneJson(item));
  return output;
}

/** 收窄安全整数；负零不能由几何整数协议精确保留，越界或错误类型抛错。 */
function requireInteger(value: unknown, context: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || Object.is(value, -0)) {
    throw new Error(`${context} 必须是安全整数`);
  }
  return value;
}

/** 收窄非负安全索引；可选上界为开区间，无副作用，越界时抛错。 */
function requireIndex(value: unknown, context: string, upperBound?: number): number {
  const index = requireInteger(value, context);
  if (index < 0 || (upperBound !== undefined && index >= upperBound)) throw new Error(`${context} 越界`);
  return index;
}

/** 检查协议数组仅有连续索引；拒绝稀疏或额外字段，避免整数流静默丢失数组内容。 */
function assertDenseArray(value: unknown[], context: string): void {
  if (Object.getPrototypeOf(value) !== Array.prototype || typeof (value as unknown as Record<string, unknown>).toJSON === 'function') {
    throw new Error(`${context} 包含非 JSON 数组或自定义 toJSON`);
  }
  if (Object.keys(value).length !== value.length || Object.getOwnPropertySymbols(value).length) {
    throw new Error(`${context} 必须是无额外字段的连续数组`);
  }
  for (let index = 0; index < value.length; index += 1) {
    if (!Object.hasOwn(value, index)) throw new Error(`${context} 不能是稀疏数组`);
  }
}

/** 分块写出 varint 字节；只保存紧凑字节，不创建几何数值中间集合。 */
class GeometryWriter {
  private chunks: Uint8Array[] = [];
  private current = new Uint8Array(CHUNK_BYTES);
  private position = 0;
  length = 0;

  /** 写入一个已确定的字节；填满时分配下一块，仅修改此写入器。 */
  private byte(value: number): void {
    if (this.position === this.current.length) {
      this.chunks.push(this.current);
      this.current = new Uint8Array(CHUNK_BYTES);
      this.position = 0;
    }
    this.current[this.position++] = value;
    this.length += 1;
  }

  /** 写入非负安全整数的标准 varint；错误整数抛错。 */
  unsigned(value: number): void {
    let remaining = requireIndex(value, 'OSM varint');
    while (remaining >= 128) {
      this.byte((remaining % 128) + 128);
      remaining = Math.floor(remaining / 128);
    }
    this.byte(remaining);
  }

  /** 写出有符号 zigzag varint；分离首位，避免 2*n 超出 JS 安全整数范围。 */
  signed(value: number): void {
    const integer = requireInteger(value, 'OSM 几何值');
    const magnitude = integer < 0 ? -integer - 1 : integer;
    const remaining = Math.floor(magnitude / 64);
    this.byte((magnitude % 64) * 2 + (integer < 0 ? 1 : 0) + (remaining ? 128 : 0));
    if (remaining) this.unsigned(remaining);
  }

  /** 将已经写出的字节复制到容器指定位置；只修改目标数组，不分配整份中间几何字节。 */
  writeInto(target: Uint8Array, offset: number): void {
    for (const chunk of this.chunks) {
      target.set(chunk, offset);
      offset += chunk.length;
    }
    target.set(this.current.subarray(0, this.position), offset);
  }
}

/** 顺序读取几何 varint；所有数量都用剩余字节限制分配，截断、溢出和非标准编码抛错。 */
class GeometryReader {
  private position = 0;
  private readonly bytes: Uint8Array;

  /** 保存待读取字节的只读引用；不复制或修改输入。 */
  constructor(bytes: Uint8Array) { this.bytes = bytes; }

  /** 返回未消费的字节数；无副作用。 */
  get remaining(): number { return this.bytes.length - this.position; }

  /** 消费一个字节；流已结束时抛错。 */
  private byte(): number {
    if (this.position >= this.bytes.length) throw new Error('OSM 几何 varint 截断');
    return this.bytes[this.position++]!;
  }

  /** 消费非负安全整数；最多八字节，拒绝溢出或多余的零尾字节。 */
  unsigned(): number {
    let value = 0;
    let factor = 1;
    for (let index = 0; index < 8; index += 1) {
      const byte = this.byte();
      const payload = byte & 127;
      value += payload * factor;
      if (!Number.isSafeInteger(value)) throw new Error('OSM varint 超出安全整数范围');
      if (!(byte & 128)) {
        if (index > 0 && payload === 0) throw new Error('OSM varint 非标准编码');
        return value;
      }
      factor *= 128;
    }
    throw new Error('OSM varint 过长');
  }

  /** 消费有符号 zigzag 整数；先取符号位，支持完整 JS 安全整数范围而不使用 BigInt。 */
  signed(): number {
    const first = this.byte();
    let magnitude = (first & 127) >> 1;
    if (first & 128) {
      const tail = this.unsigned();
      if (tail === 0) throw new Error('OSM varint 非标准编码');
      magnitude += tail * 64;
    }
    if (!Number.isSafeInteger(magnitude)) throw new Error('OSM 几何值超出安全整数范围');
    const value = (first & 1) ? -magnitude - 1 : magnitude;
    return requireInteger(value, 'OSM 几何值');
  }
}

/**
 * 功能：编码 OSM JSON 根对象为 OSMCOL01 容器；输出 JSON 字段列和几何字节，无输入修改。
 * 边界：保存字段出现与顺序、原始整数、浮点字段和标签；仅支持 nodes/tag 两字段 N/B/T 段。
 * 异常：非 JSON 值、未知段扩展、奇数坐标、越界整数或容器超过 uint32 长度时抛错。
 */
export function encodeOsmHybrid(data: unknown): Uint8Array {
  if (!isRecord(data) || !Object.hasOwn(data, 'ways') || !Array.isArray(data.ways)) {
    throw new Error('OSM 混合编码根节点必须包含 ways 数组');
  }
  assertPlainRecord(data, 'OSM 根节点');
  assertDenseArray(data.ways, 'OSM 根 ways');
  const root = { ...data, ways: null };
  const jsonAncestors = new Set<object>();
  assertJson(root, 'OSM 根节点', jsonAncestors);
  const shapes: string[][] = [];
  const shapeIds = new Map<string, number>();
  const wayShapes: number[] = [];
  const columns: Record<string, unknown[] | null> = Object.create(null) as Record<string, unknown[] | null>;
  const tags: unknown[] = [];
  const tagIds = new Map<string, number>();
  const reversedSegmentKeys: number[] = [];
  const writer = new GeometryWriter();
  let previousX = 0;
  let previousY = 0;
  let previousId = 0;
  let segmentIndex = 0;
  for (let index = 0; index < data.ways.length; index += 1) {
    const way: unknown = data.ways[index];
    if (!isRecord(way)) throw new Error(`OSM 线路 ${index} 必须是对象`);
    assertPlainRecord(way, 'OSM 线路');
    const keys = Object.keys(way);
    const shapeKey = JSON.stringify(keys);
    let shapeId = shapeIds.get(shapeKey);
    if (shapeId === undefined) {
      shapeId = shapes.length;
      shapeIds.set(shapeKey, shapeId);
      shapes.push(keys);
    }
    wayShapes.push(shapeId);
    for (const key of keys) {
      if (!Object.hasOwn(columns, key)) columns[key] = key === 'ways' ? null : Array<unknown>(data.ways.length).fill(null);
      let value = way[key];
      if (key === 'ways') {
        if (!Array.isArray(value)) throw new Error('OSM 线路 ways 必须是数组');
        assertDenseArray(value, 'OSM 几何段');
        writer.unsigned(value.length);
        let hasHead = false;
        for (const segment of value) {
          if (!isRecord(segment)) throw new Error('OSM 几何段必须是 JSON 对象');
          assertPlainRecord(segment, 'OSM 几何段');
          const segmentKeys = Object.keys(segment);
          if (segmentKeys.length !== 2 || !segmentKeys.includes('nodes') || !segmentKeys.includes('tag')) {
            throw new Error('OSM 几何段只支持 nodes 和 tag 字段');
          }
          if (segmentKeys[0] === 'tag') reversedSegmentKeys.push(segmentIndex);
          segmentIndex += 1;
          const tagId = SEGMENT_TAGS.indexOf(segment.tag as typeof SEGMENT_TAGS[number]);
          if (tagId < 0) throw new Error('OSM 几何段 tag 只支持 N/B/T');
          if (!Array.isArray(segment.nodes) || segment.nodes.length % 2) throw new Error('OSM 几何 nodes 必须是偶数长度数组');
          assertDenseArray(segment.nodes, 'OSM 几何 nodes');
          writer.unsigned(tagId);
          writer.unsigned(segment.nodes.length);
          for (let node = 0; node < segment.nodes.length; node += 2) {
            let x = requireInteger(segment.nodes[node], 'OSM 几何 x');
            let y = requireInteger(segment.nodes[node + 1], 'OSM 几何 y');
            if (!hasHead) {
              const headX = x;
              const headY = y;
              x = requireInteger(x - previousX, 'OSM 几何头差值 x');
              y = requireInteger(y - previousY, 'OSM 几何头差值 y');
              previousX = headX;
              previousY = headY;
              hasHead = true;
            }
            writer.signed(x);
            writer.signed(y);
          }
        }
        continue;
      }
      if (key === 'tags') {
        assertJson(value, 'OSM 标签', jsonAncestors);
        const tagKey = JSON.stringify(value);
        let tagId = tagIds.get(tagKey);
        if (tagId === undefined) {
          tagId = tags.length;
          tagIds.set(tagKey, tagId);
          tags.push(value);
        }
        value = tagId;
      } else if (key === 'osmWayIds') {
        if (!Array.isArray(value)) throw new Error('OSM osmWayIds 必须是数组');
        assertDenseArray(value, 'OSM osmWayIds');
        value = value.map((item: unknown) => {
          const id = requireIndex(item, 'OSM ID');
          const delta = requireInteger(id - previousId, 'OSM ID 差值');
          previousId = id;
          return delta;
        });
      } else {
        assertJson(value, `OSM 线路 ${key}`, jsonAncestors);
      }
      columns[key]![index] = value;
    }
  }
  const envelope: HybridEnvelope = { root, shapes, wayShapes, columns, tags };
  if (reversedSegmentKeys.length) envelope.reversedSegmentKeys = reversedSegmentKeys;
  const metadata = encodeUtf8(JSON.stringify(envelope));
  if (metadata.length > 0xffffffff || writer.length > 0xffffffff) throw new Error('OSM 容器长度超出 uint32 范围');
  const output = new Uint8Array(HEADER_BYTES + metadata.length + writer.length);
  output.set(MAGIC_BYTES);
  const header = new DataView(output.buffer);
  header.setUint32(8, metadata.length, true);
  header.setUint32(12, writer.length, true);
  output.set(metadata, HEADER_BYTES);
  writer.writeInto(output, HEADER_BYTES + metadata.length);
  return output;
}

/** 判断字节前缀是否声明 OSMCOL01；不足八字节返回 false，已声明但截断由 decoder 报错。 */
export function isOsmHybrid(bytes: Uint8Array): boolean {
  return bytes.length >= MAGIC_BYTES.length && MAGIC_BYTES.every((byte, index) => bytes[index] === byte);
}

/** 检查 JSON 元数据的字段列、索引与占位结构；不创建几何中间数组，畸形结构抛错。 */
function validateEnvelope(value: unknown): HybridEnvelope {
  if (!isRecord(value)) throw new Error('OSM 混合元数据必须是对象');
  const allowed = new Set(['root', 'shapes', 'wayShapes', 'columns', 'tags', 'reversedSegmentKeys']);
  if (Object.keys(value).some(key => !allowed.has(key))) throw new Error('OSM 混合元数据包含未知字段');
  if (!isRecord(value.root) || !Object.hasOwn(value.root, 'ways') || value.root.ways !== null) throw new Error('OSM 混合根节点缺少 ways 占位');
  validateParsedJson(value.root, 'OSM 根节点');
  if (!Array.isArray(value.shapes) || !Array.isArray(value.wayShapes) || !isRecord(value.columns) || !Array.isArray(value.tags)) {
    throw new Error('OSM 混合字段列或字典无效');
  }
  const fields = new Set<string>();
  const shapeFields: Set<string>[] = [];
  for (const shape of value.shapes) {
    if (!Array.isArray(shape) || shape.some(key => typeof key !== 'string') || new Set(shape).size !== shape.length) {
      throw new Error('OSM 字段形状必须包含不重复的字符串键');
    }
    const keys = new Set<string>(shape as string[]);
    for (const key of keys) fields.add(key);
    shapeFields.push(keys);
  }
  for (const shapeId of value.wayShapes) requireIndex(shapeId, 'OSM 字段形状索引', shapeFields.length);
  const columnKeys = Object.keys(value.columns);
  if (columnKeys.length !== fields.size || columnKeys.some(key => !fields.has(key))) throw new Error('OSM 字段列与形状不一致');
  for (const key of columnKeys) {
    const column = value.columns[key];
    const context = `OSM 字段列 ${key}`;
    if (key === 'ways') {
      if (column !== null) throw new Error('OSM 几何字段列必须是 null 占位');
      continue;
    }
    if (!Array.isArray(column) || column.length !== value.wayShapes.length) throw new Error('OSM 字段列长度无效');
    for (let index = 0; index < column.length; index += 1) {
      if (!shapeFields[value.wayShapes[index] as number]!.has(key)) {
        if (column[index] !== null) throw new Error('OSM 缺省字段列必须使用 null 占位');
      } else if (key === 'tags') {
        requireIndex(column[index], 'OSM 标签字典索引', value.tags.length);
      } else if (key === 'osmWayIds') {
        if (!Array.isArray(column[index])) throw new Error('OSM ID 差值列必须是数组');
        for (const delta of column[index] as unknown[]) requireInteger(delta, 'OSM ID 差值');
      } else {
        validateParsedJson(column[index], context);
      }
    }
  }
  for (const tag of value.tags) validateParsedJson(tag, 'OSM 标签字典');
  if (Object.hasOwn(value, 'reversedSegmentKeys')) {
    if (!Array.isArray(value.reversedSegmentKeys)) throw new Error('OSM 段键顺序必须是数组');
    let previous = -1;
    for (const index of value.reversedSegmentKeys) {
      const current = requireIndex(index, 'OSM 段键顺序索引');
      if (current <= previous) throw new Error('OSM 段键顺序索引必须递增');
      previous = current;
    }
  }
  return value as unknown as HybridEnvelope;
}

/**
 * 功能：解码 OSMCOL01 为原始 OSM JSON 对象；按段直接创建最终几何数组，不改变字节输入。
 * 边界：先恢复各线路的原始整数头，再交现有 core 执行原有浮点运算；重复标签互不共享对象。
 * 异常：魔数、长度、UTF-8、元数据、索引、varint、几何数量或尾随字节无效时抛错。
 */
export function decodeOsmHybrid(bytes: Uint8Array): Record<string, unknown> {
  if (bytes.length < HEADER_BYTES) throw new Error('OSM 混合容器头截断');
  if (!isOsmHybrid(bytes)) throw new Error('未知 OSM 混合容器版本');
  const header = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const metadataLength = header.getUint32(8, true);
  const geometryLength = header.getUint32(12, true);
  if (bytes.length !== HEADER_BYTES + metadataLength + geometryLength) throw new Error('OSM 混合容器长度无效');
  const metadataBytes = bytes.subarray(HEADER_BYTES, HEADER_BYTES + metadataLength);
  const envelope = validateEnvelope(JSON.parse(decodeUtf8(metadataBytes, true)));
  const reader = new GeometryReader(bytes.subarray(HEADER_BYTES + metadataLength));
  const ways: Record<string, unknown>[] = new Array(envelope.wayShapes.length);
  const reversedKeys = envelope.reversedSegmentKeys ?? [];
  let reversedIndex = 0;
  let segmentIndex = 0;
  let previousX = 0;
  let previousY = 0;
  let previousId = 0;
  for (let index = 0; index < ways.length; index += 1) {
    const way: Record<string, unknown> = {};
    for (const key of envelope.shapes[envelope.wayShapes[index]!]!) {
      let value = envelope.columns[key]?.[index];
      if (key === 'tags') {
        value = cloneJson(envelope.tags[value as number]);
      } else if (key === 'osmWayIds') {
        value = (value as number[]).map(delta => {
          previousId = requireIndex(previousId + delta, '恢复的 OSM ID');
          return previousId;
        });
      } else if (key === 'ways') {
        const count = reader.unsigned();
        if (count > Math.floor(reader.remaining / 2)) throw new Error('OSM 几何段数量越界');
        const segments: Record<string, unknown>[] = new Array(count);
        let hasHead = false;
        for (let segment = 0; segment < count; segment += 1) {
          const tag = SEGMENT_TAGS[requireIndex(reader.unsigned(), 'OSM 几何 tag', SEGMENT_TAGS.length)];
          const nodeCount = reader.unsigned();
          if (nodeCount % 2 || nodeCount > reader.remaining) throw new Error('OSM 几何节点数量无效');
          const nodes: number[] = new Array(nodeCount);
          for (let node = 0; node < nodeCount; node += 2) {
            let x = reader.signed();
            let y = reader.signed();
            if (!hasHead) {
              x = requireInteger(x + previousX, '恢复的 OSM 几何头 x');
              y = requireInteger(y + previousY, '恢复的 OSM 几何头 y');
              previousX = x;
              previousY = y;
              hasHead = true;
            }
            nodes[node] = x;
            nodes[node + 1] = y;
          }
          if (reversedKeys[reversedIndex] === segmentIndex) {
            segments[segment] = { tag, nodes };
            reversedIndex += 1;
          } else {
            segments[segment] = { nodes, tag };
          }
          segmentIndex += 1;
        }
        value = segments;
      }
      setField(way, key, value);
    }
    ways[index] = way;
  }
  if (reader.remaining) throw new Error('OSM 几何包含尾随字节');
  if (reversedIndex !== reversedKeys.length) throw new Error('OSM 段键顺序索引越界');
  return { ...envelope.root, ways };
}
