/** 大型输入的协作式所有权处理，保持同步边界的共享引用、孔洞与冻结规则。 */

const STEP_SIZE = 1024;
type Frame = { source: object; target: unknown[] | Record<string, unknown>; keys: string[] | null; length: number; index: number }
  | { target: Map<unknown, unknown>; entries: Iterator<[unknown, unknown]> };

/** 可借用将完整重建的根字段；根本身被扩展字段引用时仍完整克隆，避免保留可变别名。 */
export function* cloneDataSteps<T>(input: T, reconstructedRootKey?: string): Generator<void, { data: T; rootReferenced: boolean }> {
  // 仅在本次复制中持有引用；输入本身已保持源对象存活。
  // 大型坐标数组使用 Map，避免数百万弱引用给垃圾回收带来的额外扫描。
  const seen = new Map<object, unknown>();
  const stack: Frame[] = [];
  let rootReferenced = false;
  const clone = (value: unknown): unknown => {
    if (typeof value === 'function') throw new TypeError('Core data cannot contain functions.');
    if (value === null || typeof value !== 'object') return value;
    if (seen.has(value)) {
      if (value === input) rootReferenced = true;
      return seen.get(value);
    }
    const map = value as Partial<ReadonlyMap<unknown, unknown>>;
    if (typeof map.size === 'number' && typeof map.get === 'function' && typeof map.has === 'function' && typeof map[Symbol.iterator] === 'function') {
      // 时刻表发布输入不含 Map；扩展字段仍沿用同步克隆的 Map 支持。
      const target = new Map();
      seen.set(value, target);
      stack.push({ target, entries: (map as ReadonlyMap<unknown, unknown>)[Symbol.iterator]() });
      return target;
    }
    if (!Array.isArray(value) && Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null) {
      throw new TypeError('Core data must contain plain records, arrays or maps.');
    }
    const target = Array.isArray(value) ? new Array<unknown>(value.length) : {};
    seen.set(value, target);
    const keys = Array.isArray(value) ? null : Object.keys(value);
    stack.push({ source: value, target, keys, length: keys ? keys.length : (value as unknown[]).length, index: 0 });
    return target;
  };
  const output = clone(input) as T;
  let processed = 0;
  let rootRepaired = false;
  while (stack.length || (!rootRepaired && rootReferenced && reconstructedRootKey !== undefined
    && Object.hasOwn(input as object, reconstructedRootKey))) {
    if (!stack.length) {
      rootRepaired = true;
      (output as Record<string, unknown>)[reconstructedRootKey!] = clone((input as Record<string, unknown>)[reconstructedRootKey!]);
      continue;
    }
    const frame = stack[stack.length - 1]!;
    if ('entries' in frame) {
      const entry = frame.entries.next();
      if (entry.done) { stack.pop(); continue; }
      frame.target.set(clone(entry.value[0]), clone(entry.value[1]));
      if (++processed % STEP_SIZE === 0) yield;
      continue;
    }
    if (frame.index >= frame.length) { stack.pop(); continue; }
    const index = frame.index++;
    if (frame.keys) {
      const key = frame.keys[index]!;
      const source = (frame.source as Record<string, unknown>)[key];
      const borrowed = frame.source === input && key === reconstructedRootKey;
      const entry = !borrowed && source !== null && (typeof source === 'object' || typeof source === 'function') ? clone(source) : source;
      if (key === '__proto__') Object.defineProperty(frame.target, key, { value: entry, writable: true, enumerable: true, configurable: true });
      else (frame.target as Record<string, unknown>)[key] = entry;
    } else if (Object.hasOwn(frame.source, index)) {
      const source = (frame.source as unknown[])[index];
      (frame.target as unknown[])[index] = source !== null && (typeof source === 'object' || typeof source === 'function') ? clone(source) : source;
    }
    if (++processed % STEP_SIZE === 0) yield;
  }
  return { data: output, rootReferenced };
}

export function* freezeDataSteps(input: unknown): Generator<void> {
  const stack = [input];
  let processed = 0;
  while (stack.length) {
    const value = stack.pop();
    if (value === null || typeof value !== 'object' || Object.isFrozen(value)) continue;
    if (value instanceof Map) throw new TypeError('Use a read-only map view for core indexes.');
    if (Array.isArray(value)) {
      const first = value[0];
      const routeTuple = value.length === 2 && Number.isSafeInteger(first) && first >= 0 && first < 0x40000000
        && !Object.is(first, -0) && Number.isInteger(value[1]) && value[1] >= 0 && value[1] <= 3;
      if (typeof first === 'number' && !routeTuple && Object.getOwnPropertyDescriptor(value, '0')?.writable) {
        value[0] = null; value[0] = first;
      }
      Object.freeze(value);
      for (let index = 0; index < value.length; index++) {
        const item = value[index];
        if (item !== null && typeof item === 'object') stack.push(item);
        if (value.length > STEP_SIZE && index > 0 && index % STEP_SIZE === 0) yield;
      }
    } else {
      Object.freeze(value);
      for (const key of Object.keys(value)) {
        const item = (value as Record<string, unknown>)[key];
        if (item !== null && typeof item === 'object') stack.push(item);
      }
    }
    if (++processed % STEP_SIZE === 0) yield;
  }
}
