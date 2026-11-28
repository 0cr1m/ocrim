/** 长列表首屏渲染条数。 */
export const INITIAL_VISIBLE_ROW_COUNT = 80;

/** 长列表每次追加渲染条数。 */
export const VISIBLE_ROW_BATCH_SIZE = 100;

/**
 * 功能：计算下一批渲染后的可见条数，并限制在结果总数内。
 * 副作用：无。
 * @param {number} totalCount
 * @param {number} currentCount
 * @param {number} [batchSize=VISIBLE_ROW_BATCH_SIZE]
 * @returns {number}
 */
export function getNextVisibleRowCount(
  totalCount: number,
  currentCount: number,
  batchSize = VISIBLE_ROW_BATCH_SIZE,
): number {
  const safeTotalCount = Math.max(0, Math.floor(totalCount));
  const safeCurrentCount = Math.max(0, Math.floor(currentCount));
  const safeBatchSize = Math.max(1, Math.floor(batchSize));
  return Math.min(safeTotalCount, safeCurrentCount + safeBatchSize);
}
