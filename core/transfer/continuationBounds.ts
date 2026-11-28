/**
 * 功能：表示只记录本层增量、通过父指针继承的到站时间边界。
 */
export interface ContinuationBoundsLayer {
  parent: ContinuationBoundsLayer | null;
  entries: Map<number, number>;
}

/**
 * 功能：表示某个车站及其相对或绝对到达时间。
 */
export interface StationTimeEntry {
  stationId: number;
  time: number;
}

/**
 * 功能：从增量边界链中读取车站最先出现的时间。
 * 输入：边界链和车站编号。
 * 输出：对应时间；链中不存在时返回 undefined。
 * 副作用：无。
 * 边界：空链直接返回 undefined。
 * 异常：不主动抛出异常。
 */
function getContinuationBoundTime(
  bounds: ContinuationBoundsLayer | null,
  stationId: number,
): number | undefined {
  let cursor = bounds;
  while (cursor) {
    const boundedTime = cursor.entries.get(stationId);
    if (boundedTime !== undefined) return boundedTime;
    cursor = cursor.parent;
  }
  return undefined;
}

/**
 * 功能：判断到达状态是否已被边界中的更早或相同到达时间支配。
 * 输入：边界链、车站编号和候选到达时间。
 * 输出：存在有限边界且候选不更早时返回 true。
 * 副作用：无。
 * 边界：空链、缺失值和非有限边界均返回 false。
 * 异常：不主动抛出异常。
 */
export function isContinuationBoundDominated(
  bounds: ContinuationBoundsLayer | null,
  stationId: number,
  arrivalTime: number,
): boolean {
  const boundedTime = getContinuationBoundTime(bounds, stationId);
  return boundedTime !== undefined && Number.isFinite(boundedTime) && arrivalTime >= boundedTime;
}

/**
 * 功能：判断边界链中是否记录了某车站的有限到达时间。
 * 输入：边界链和车站编号。
 * 输出：存在有限到达时间时返回 true。
 * 副作用：无。
 * 边界：空链和非有限值返回 false。
 * 异常：不主动抛出异常。
 */
export function hasReachedStation(bounds: ContinuationBoundsLayer | null, stationId: number): boolean {
  return Number.isFinite(getContinuationBoundTime(bounds, stationId));
}

/**
 * 功能：把一组到站时间以增量层形式合并进已有边界链。
 * 输入：基础边界、到站条目和统一时间偏移。
 * 输出：未改善时复用基础边界，否则返回指向基础边界的新增量层。
 * 副作用：无，不修改基础边界和输入条目。
 * 边界：空条目直接复用基础边界；同站只保留更早时间。
 * 异常：不主动抛出异常。
 */
export function mergeContinuationBounds(
  baseBounds: ContinuationBoundsLayer | null,
  entries: StationTimeEntry[],
  timeOffset = 0,
): ContinuationBoundsLayer | null {
  if (entries.length === 0) return baseBounds;
  if (entries.length <= 64) {
    let deltaEntries: Map<number, number> | null = null;
    for (const entry of entries) {
      const arrivalTime = entry.time + timeOffset;
      const existingTime = getContinuationBoundTime(baseBounds, entry.stationId);
      if (existingTime !== undefined && existingTime <= arrivalTime) continue;

      if (!deltaEntries) deltaEntries = new Map();
      const deltaExistingTime = deltaEntries.get(entry.stationId);
      if (deltaExistingTime !== undefined && deltaExistingTime <= arrivalTime) continue;
      deltaEntries.set(entry.stationId, arrivalTime);
    }

    if (!deltaEntries || deltaEntries.size === 0) return baseBounds;
    return {
      parent: baseBounds,
      entries: deltaEntries,
    };
  }

  const candidateEntries = new Map<number, number>();
  for (const entry of entries) {
    const arrivalTime = entry.time + timeOffset;
    const currentTime = candidateEntries.get(entry.stationId);
    if (currentTime !== undefined && currentTime <= arrivalTime) continue;
    candidateEntries.set(entry.stationId, arrivalTime);
  }
  if (candidateEntries.size === 0) return baseBounds;

  let deltaEntries: Map<number, number> | null = null;
  let cursor = baseBounds;
  while (cursor && candidateEntries.size > 0) {
    for (const [stationId, existingTime] of cursor.entries) {
      if (!candidateEntries.has(stationId)) continue;
      const arrivalTime = candidateEntries.get(stationId);
      if (arrivalTime === undefined) continue;
      if (existingTime > arrivalTime) {
        if (!deltaEntries) deltaEntries = new Map();
        deltaEntries.set(stationId, arrivalTime);
      }
      candidateEntries.delete(stationId);
    }
    cursor = cursor.parent;
  }

  if (candidateEntries.size > 0) {
    if (!deltaEntries) {
      deltaEntries = candidateEntries;
    } else {
      for (const [stationId, arrivalTime] of candidateEntries) {
        deltaEntries.set(stationId, arrivalTime);
      }
    }
  }

  if (!deltaEntries || deltaEntries.size === 0) return baseBounds;
  return {
    parent: baseBounds,
    entries: deltaEntries,
  };
}

/**
 * 功能：把单个车站到达时间以增量层形式合并进已有边界链。
 * 输入：基础边界、车站编号和到达时间。
 * 输出：未改善时复用基础边界，否则返回单条目的新增量层。
 * 副作用：无。
 * 边界：相同或更晚时间不会创建新层。
 * 异常：不主动抛出异常。
 */
export function mergeSingleContinuationBound(
  baseBounds: ContinuationBoundsLayer | null,
  stationId: number,
  arrivalTime: number,
): ContinuationBoundsLayer | null {
  const existingTime = getContinuationBoundTime(baseBounds, stationId);
  if (existingTime !== undefined && existingTime <= arrivalTime) return baseBounds;
  return {
    parent: baseBounds,
    entries: new Map([[stationId, arrivalTime]]),
  };
}
