/** 时间轴中可展开的最小字段集合。 */
interface TimelineExpandableItem {
  type?: string;
  trainId?: string;
  desc?: string;
  stops?: string[];
  color?: string;
  expanded?: boolean;
}

/** 时间轴展开后插入的途经站。 */
interface TimelineExpandedStopItem {
  type: 'train-stop';
  name: string;
  color?: string;
  isStop?: boolean;
  arrive?: number | string;
  leave?: number | string;
  dashToNext?: boolean;
  expansionKey: string;
}

/** 带稳定渲染键的时间轴项。 */
export type TimelineDisplayItem<T> = (T & { expansionKey: string }) | TimelineExpandedStopItem;

/**
 * 功能：生成列车段的本地展开状态键。
 * 副作用：无。
 * @param {TimelineExpandableItem} item
 * @param {number} sourceIndex
 * @returns {string}
 */
function createTimelineExpansionKey(item: TimelineExpandableItem, sourceIndex: number): string {
  return `train-group:${sourceIndex}:${item.trainId || ''}:${item.desc || ''}`;
}

/**
 * 功能：返回切换指定展开键后的新集合，避免原地修改响应式 Set。
 * 副作用：无。
 * @param {ReadonlySet<string>} currentKeys
 * @param {string} key
 * @returns {Set<string>}
 */
export function toggleTimelineExpansion(currentKeys: ReadonlySet<string>, key: string): Set<string> {
  const nextKeys = new Set(currentKeys);
  if (nextKeys.has(key)) nextKeys.delete(key);
  else nextKeys.add(key);
  return nextKeys;
}

/**
 * 功能：根据本地展开状态构建时间轴渲染项，并在列车段后插入途经站。
 * 副作用：无，不修改输入项或展开集合。
 * @param {readonly T[]} items
 * @param {ReadonlySet<string>} expandedKeys
 * @returns {Array<TimelineDisplayItem<T>>}
 */
export function buildTimelineDisplayItems<T extends TimelineExpandableItem>(
  items: readonly T[],
  expandedKeys: ReadonlySet<string>,
): Array<TimelineDisplayItem<T>> {
  const result: Array<TimelineDisplayItem<T>> = [];
  items.forEach((item, sourceIndex) => {
    if (item.type !== 'train-group') {
      result.push({ ...item, expansionKey: `item:${sourceIndex}` });
      return;
    }

    const expansionKey = createTimelineExpansionKey(item, sourceIndex);
    const expanded = expandedKeys.has(expansionKey);
    result.push({ ...item, expanded, expansionKey });
    if (!expanded || !Array.isArray(item.stops)) return;

    item.stops.forEach((stop, stopIndex) => {
      const expandedStop: TimelineExpandedStopItem = {
        type: 'train-stop',
        name: stop,
        expansionKey: `${expansionKey}:stop:${stopIndex}`,
      };
      if (item.color !== undefined) expandedStop.color = item.color;
      result.push(expandedStop);
    });
  });
  return result;
}
