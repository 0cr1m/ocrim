/**
 * 调试日志工具
 * 说明：
 * - `development/test` 输出调试日志。
 * - `production` 默认静默。
 */

const isDebugEnabled = process.env.NODE_ENV !== 'production';

/**
 * 功能：输出调试日志（生产环境默认不输出）。
 * 副作用：可能写入控制台。
 * @param {...unknown} args
 * @returns {void}
 */
export function debugLog(...args: unknown[]): void {
  if (!isDebugEnabled) return;
  console.log(...args);
}
