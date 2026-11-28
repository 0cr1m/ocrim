/**
 * 功能：定义可按稳定键去重的 Top-K 候选项。
 */
interface BucketEntry {
  key: string;
}

/**
 * 功能：保存按比较器从优到劣排序的有限宽度候选集合。
 */
export interface TopKBucket<T extends BucketEntry = BucketEntry> {
  width: number;
  entries: T[];
  entryByKey: Map<string, T>;
}

/**
 * 功能：创建指定容量的空 Top-K 候选桶。
 * 输入：大于等于零的候选桶宽度。
 * 输出：不包含候选项的新桶。
 * 副作用：无。
 * 边界：调用方需传入正整数宽度。
 * 异常：不主动校验宽度。
 */
function createBucket<T extends BucketEntry>(width: number): TopKBucket<T> {
  return {
    width,
    entries: [],
    entryByKey: new Map(),
  };
}

/**
 * 功能：读取容器中的候选桶，并在缺失时原位创建。
 * 输入：数组或映射容器、桶键和新桶宽度。
 * 输出：已有或新建的候选桶。
 * 副作用：缺失时会修改传入容器。
 * 边界：数组键会转换为数字下标，映射键保持原值。
 * 异常：无效数组下标遵循 JavaScript 数组属性语义。
 */
export function ensureBucket<T extends BucketEntry>(
  container: TopKBucket<T>[] | Map<string | number, TopKBucket<T>>,
  key: number | string,
  width: number,
): TopKBucket<T> {
  if (Array.isArray(container)) {
    const index = Number(key);
    if (!container[index]) container[index] = createBucket<T>(width);
    return container[index];
  }
  if (!container.has(key)) container.set(key, createBucket<T>(width));
  return container.get(key)!;
}

/**
 * 功能：按键去重并按比较器更新 Top-K 候选桶。
 * 输入：候选桶、新候选项和负数表示左侧更优的比较器。
 * 输出：是否接纳候选项，以及被淘汰的旧候选项。
 * 副作用：接纳时会原位更新桶内数组与键索引。
 * 边界：同键候选只有严格更优时才替换，满桶候选只有优于末项时才接纳。
 * 异常：比较器抛出的异常会原样向上传递。
 */
export function upsertBucketEntry<T extends BucketEntry>(
  bucket: TopKBucket<T>,
  candidate: T,
  compare: (_left: T, _right: T) => number,
): { accepted: boolean; evictedEntry: T | null } {
  const candidateKey = candidate.key;
  const existing = bucket.entryByKey.get(candidateKey);
  if (existing) {
    if (compare(candidate, existing) >= 0) {
      return {
        accepted: false,
        evictedEntry: null,
      };
    }
    const index = bucket.entries.indexOf(existing);
    if (index >= 0) bucket.entries.splice(index, 1);
    bucket.entryByKey.delete(candidateKey);
  }

  let evictedEntry: T | null = null;
  if (!existing && bucket.entries.length >= bucket.width) {
    const worstIndex = bucket.entries.length - 1;
    const worstEntry = bucket.entries[worstIndex]!;
    if (compare(candidate, worstEntry) >= 0) {
      return {
        accepted: false,
        evictedEntry: null,
      };
    }
    bucket.entries.splice(worstIndex, 1);
    bucket.entryByKey.delete(worstEntry.key);
    evictedEntry = worstEntry;
  }

  let insertIndex = bucket.entries.length;
  while (insertIndex > 0 && compare(candidate, bucket.entries[insertIndex - 1]!) < 0) {
    insertIndex -= 1;
  }
  bucket.entries.splice(insertIndex, 0, candidate);
  bucket.entryByKey.set(candidateKey, candidate);
  return {
    accepted: true,
    evictedEntry,
  };
}
