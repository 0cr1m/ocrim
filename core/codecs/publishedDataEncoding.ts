/** 发布资源的解压后边界；浏览器和本地预处理采用同一个格式选择规则。 */
import { decodeOsmHybrid } from './osmHybridEncoding.ts';
import { decodeUtf8 } from '../internal/utf8.ts';

/**
 * 功能：按已校验资源路径解析 Brotli 解压后的内容。
 * 输入：解压字节与资源路径；输出：JSON 对象或恢复后的 OSM 原始对象。
 * 副作用：无；.bin.br 解析带版本头的 OSM 混合编码，.json.br 解析 JSON。
 * 边界与异常：格式损坏直接抛错，不用另一种格式掩盖错误，也不改变几何精度。
 */
export function decodePublishedData(bytes: Uint8Array, assetPath: string): unknown {
  if (assetPath.endsWith('.bin.br')) return decodeOsmHybrid(bytes);
  return JSON.parse(decodeUtf8(bytes));
}
