import { createCoreRuntime } from './runtime.ts';
import { createRailCoreInput } from './normalize/rail.ts';
import type { CoreRuntime } from './runtime.ts';
import { decodePublishedData } from './codecs/publishedDataEncoding.ts';

/**
 * 功能：从 OSM 主数据创建完整 core。
 * 副作用：无；从发布数据创建独立的解码对象与运行时缓存。
 * @param {Record<string, unknown>} rawData
 * @returns {import('./runtime.ts').CoreRuntime}
 */
export function createCoreFromOsmData(rawData: unknown): CoreRuntime {
  const railInput = createRailCoreInput(rawData);
  return createCoreRuntime(railInput);
}

/** 解码产生的数据只在核心内部存活，可直接取得所有权；输入字节不修改、不保留。 */
export function createCoreFromOsmBytes(bytes: Uint8Array, assetPath: string): CoreRuntime {
  return createCoreRuntime(createRailCoreInput(decodePublishedData(bytes, assetPath), true));
}
