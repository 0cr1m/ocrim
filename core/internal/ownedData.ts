/** 核心输入取得独立所有权，输出共享已冻结记录；不复制每次查询的整个数据集。 */
import type { ReadonlyData } from '../contracts.ts';

/** 功能：接受原生索引与调用方只读索引能力，避免依赖 Map 的类身份。 */
function isDataMap(value: object): value is ReadonlyMap<unknown, unknown> {
  const candidate = value as Partial<ReadonlyMap<unknown, unknown>>;
  return typeof candidate.size === 'number' && typeof candidate.get === 'function'
    && typeof candidate.has === 'function' && typeof candidate[Symbol.iterator] === 'function';
}

/** 克隆普通领域数据及索引，保留对象共享关系；拒绝不可拥有的函数数据。 */
export function cloneData<T>(value: T, seen = new Map<object, unknown>()): T {
  if (typeof value === 'function') throw new TypeError('Core data cannot contain functions.');
  if (value === null || typeof value !== 'object') return value;
  const previous = seen.get(value);
  if (previous) return previous as T;
  if (Array.isArray(value)) {
    const result: unknown[] = new Array(value.length); seen.set(value, result);
    for (let index = 0; index < value.length; index++) {
      if (!Object.hasOwn(value, index)) continue;
      const item: unknown = value[index];
      // 几何整数等标量可以直接复制；只递归容器与需拒绝的函数，保留孔洞、共享和循环引用。
      result[index] = item !== null && (typeof item === 'object' || typeof item === 'function')
        ? cloneData(item, seen) : item;
    }
    return result as T;
  }
  const sourceMap = isDataMap(value) ? value : null;
  if (sourceMap) {
    const result = new Map(); seen.set(value, result);
    for (const [key, item] of sourceMap) result.set(cloneData(key, seen), cloneData(item, seen));
    return result as T;
  }
  if (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null) {
    throw new TypeError('Core data must contain plain records, arrays or maps.');
  }
  const result: Record<string, unknown> = {};
  seen.set(value, result);
  for (const key of Object.keys(value)) {
    const source = (value as Record<string, unknown>)[key];
    const item = source !== null && (typeof source === 'object' || typeof source === 'function')
      ? cloneData(source, seen) : source;
    if (key === '__proto__') Object.defineProperty(result, key, { value: item, writable: true, enumerable: true, configurable: true });
    else result[key] = item;
  }
  return result as T;
}

/**
 * 克隆记录的保留字段；被转换器完整重建的字段先用占位值替换，避免复制即将丢弃的数据。
 * 保持键顺序、嵌套字段所有权和共享引用；类实例、函数和非记录输入仍拒绝。
 */
export function cloneRecordFields<T extends object>(
  value: T,
  replaced: Partial<Record<keyof T, unknown>>,
  seen: Map<object, unknown>,
): T {
  if (value === null || typeof value !== 'object' || Array.isArray(value)
    || (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null)) {
    throw new TypeError('Core data must contain plain records, arrays or maps.');
  }
  const result: Record<string, unknown> = {};
  for (const key of Object.keys(value)) {
    const source = (value as Record<string, unknown>)[key];
    const item = Object.hasOwn(replaced, key) ? (replaced as Record<string, unknown>)[key]
      : source !== null && (typeof source === 'object' || typeof source === 'function')
        ? cloneData(source, seen) : source;
    if (key === '__proto__') Object.defineProperty(result, key, { value: item, writable: true, enumerable: true, configurable: true });
    else result[key] = item;
  }
  for (const key of Object.keys(replaced)) {
    if (Object.hasOwn(result, key)) continue;
    Object.defineProperty(result, key, { value: (replaced as Record<string, unknown>)[key], writable: true, enumerable: true, configurable: true });
  }
  return result as T;
}

/**
 * 冻结核心拥有的记录与数组；先冻结容器标记已访问，循环与共享引用无需额外 WeakSet。
 * 数组数值和引用保持原样；Map 必须通过 readonlyMap 输出，冻结 Map 无法禁止 set。
 * 无效嵌套 Map 抛错；调用方只能传核心已拥有的对象，失败不影响旧的公开运行时。
 */
export function freezeData<T>(value: T): ReadonlyData<T> {
  if (value === null || typeof value !== 'object' || Object.isFrozen(value)) return value as ReadonlyData<T>;
  if (value instanceof Map) throw new TypeError('Use a read-only map view for core indexes.');
  if (Array.isArray(value)) {
    const first = value[0];
    // V8 冻结浮点元素数组可能转成昂贵的字典元素；先转为普通元素可保留紧凑的冻结表示。
    // 只修改可写数据槽，再立即还原数值；不改长度、孔洞、属性或数组身份。
    if (typeof first === 'number' && Object.getOwnPropertyDescriptor(value, '0')?.writable) {
      value[0] = null;
      value[0] = first;
    }
    Object.freeze(value);
    for (let index = 0; index < value.length; index++) {
      const item: unknown = value[index];
      if (item !== null && typeof item === 'object') freezeData(item);
    }
  } else {
    Object.freeze(value);
    for (const key of Object.keys(value)) {
      const item = (value as Record<string, unknown>)[key];
      if (item !== null && typeof item === 'object') freezeData(item);
    }
  }
  return value as ReadonlyData<T>;
}

/** 无写方法的 Map 视图；共享冻结记录，循环回调也只能访问该视图。 */
export function readonlyMap<K, V>(map: Map<K, V>): ReadonlyMap<K, ReadonlyData<V>> {
  for (const value of map.values()) freezeData(value);
  const view: ReadonlyMap<K, ReadonlyData<V>> = Object.freeze({
    get size() { return map.size; },
    has: (key: K) => map.has(key),
    get: (key: K) => map.get(key) as ReadonlyData<V> | undefined,
    entries: () => map.entries() as MapIterator<[K, ReadonlyData<V>]>,
    keys: () => map.keys(),
    values: () => map.values() as MapIterator<ReadonlyData<V>>,
    [Symbol.iterator]: () => map.entries() as MapIterator<[K, ReadonlyData<V>]>,
    forEach: (callback: (value: ReadonlyData<V>, key: K, source: ReadonlyMap<K, ReadonlyData<V>>) => void, thisArg?: unknown) => {
      map.forEach((value, key) => callback.call(thisArg, value as ReadonlyData<V>, key, view));
    },
  });
  return view;
}
