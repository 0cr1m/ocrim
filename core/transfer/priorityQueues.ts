import type {
  EventQueueEntry,
  PriorityAndSerialEntry,
} from './models.ts';

/**
 * 功能：按时间和稳定序号比较物理时间下界队列项。
 * 输入：两个物理时间下界队列项。
 * 输出：左侧应排在右侧之前时返回 true。
 * 副作用：无。
 * 边界：时间相同时使用序号打破平局。
 * 异常：不主动抛出异常。
 */
export function comparePriorityAndSerialEntries(
  a: PriorityAndSerialEntry,
  b: PriorityAndSerialEntry,
): boolean {
  return a[0] < b[0] || (a[0] === b[0] && a[1] < b[1]);
}

/**
 * 功能：按启发式时间、事件顺序和稳定序号比较事件队列项。
 * 输入：两个事件队列项。
 * 输出：左侧应排在右侧之前时返回 true。
 * 副作用：无。
 * 边界：三个排序字段均相同时返回 false。
 * 异常：不主动抛出异常。
 */
export function compareEventEntries(left: EventQueueEntry, right: EventQueueEntry): boolean {
  return (
    left[0] < right[0] ||
    (left[0] === right[0] && (
      left[1] < right[1] ||
      (left[1] === right[1] && left[2] < right[2])
    ))
  );
}
