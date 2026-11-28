/** Worker 回传发布数据的有界批次；数组字典与拼音索引独立分片。 */
export type TrainDataChunk =
  | { type: 'entries'; entries: Array<[string, unknown]> }
  | { type: 'array'; key: string; offset: number; values: unknown[] }
  | { type: 'object'; key: string; entries: Array<[string, unknown]> };

const MAX_ENTRIES = 64;
const MAX_BYTES = 128 * 1024;

/** 仅处理 Worker 自有的 JSON；平铺临时参考坐标，避免跨线程复制和 Core 冻结数百万个点数组。 */
export function compactTemporaryRailgoGeometry(data: Record<string, unknown>): void {
  for (const train of Object.values(data)) {
    if (!train || typeof train !== 'object' || Array.isArray(train)) continue;
    const geometry: unknown = Reflect.get(train, '__temporaryRailgoGeometry');
    if (!geometry || typeof geometry !== 'object' || Array.isArray(geometry)) continue;
    const value = geometry as Record<string, unknown>;
    if (value.projection !== 'EPSG:3857' || value.coordinateEncoding !== undefined
      || !Array.isArray(value.coordinates) || value.coordinates.length < 2) continue;
    const coordinates = new Array<number>(value.coordinates.length * 2);
    let valid = true;
    for (let index = 0; index < value.coordinates.length; index++) {
      const point: unknown = value.coordinates[index];
      if (!Array.isArray(point) || point.length !== 2 || typeof point[0] !== 'number' || typeof point[1] !== 'number'
        || !Number.isFinite(point[0]) || !Number.isFinite(point[1])
        || Math.abs(point[0]) > 20037509 || Math.abs(point[1]) > 20037509) { valid = false; break; }
      coordinates[index * 2] = point[0];
      coordinates[index * 2 + 1] = point[1];
    }
    if (valid) {
      value.coordinates = coordinates;
      value.coordinateEncoding = 'flat-xy-v1';
    }
  }
}

function* batches<T>(values: Iterable<T>, maxEntries = MAX_ENTRIES): Generator<T[]> {
  let batch: T[] = [];
  let bytes = 0;
  for (const value of values) {
    const size = JSON.stringify(value).length * 2;
    if (batch.length && (batch.length >= maxEntries || bytes + size > MAX_BYTES)) {
      yield batch; batch = []; bytes = 0;
    }
    batch.push(value); bytes += size;
  }
  if (batch.length) yield batch;
}

export function* buildTrainDataChunks(data: Record<string, unknown>): Generator<TrainDataChunk> {
  let entries: Array<[string, unknown]> = [];
  for (const entry of Object.entries(data)) {
    const [key, value] = entry;
    if (key === 'routeSegments' && Array.isArray(value)) {
      for (const batch of batches(entries)) yield { type: 'entries', entries: batch };
      entries = [];
      let offset = 0;
      // 空字典也必须恢复，以便发布格式校验识别其存在。
      yield { type: 'array', key, offset, values: [] };
      for (const values of batches(value, 4096)) { yield { type: 'array', key, offset, values }; offset += values.length; }
    } else if (key === 'stationPinyinByName' && value && typeof value === 'object' && !Array.isArray(value)) {
      yield { type: 'object', key, entries: [] };
      for (const batch of batches(Object.entries(value), 512)) yield { type: 'object', key, entries: batch };
    } else {
      entries.push(entry);
      if (entries.length >= MAX_ENTRIES) {
        for (const batch of batches(entries)) yield { type: 'entries', entries: batch };
        entries = [];
      }
    }
  }
  for (const batch of batches(entries)) yield { type: 'entries', entries: batch };
}

export function applyTrainDataChunk(data: Record<string, unknown>, chunk: TrainDataChunk): void {
  if (chunk.type === 'array') {
    const array = (data[chunk.key] ??= []) as unknown[];
    chunk.values.forEach((value, index) => { array[chunk.offset + index] = value; });
  } else {
    const target = chunk.type === 'entries' ? data : (data[chunk.key] ??= {}) as Record<string, unknown>;
    for (const [key, value] of chunk.entries) {
      Object.defineProperty(target, key, { value, enumerable: true, writable: true, configurable: true });
    }
  }
}
