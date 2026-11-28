/** 基于规范化到发分钟和区间距离的数值统计，不含格式化或显示占位符。 */
import type { TrainStop } from '../contracts.ts';

export interface TrainScheduleSegmentStats {
  distanceKm: number;
  runningMinutes: number;
  /** 运行时间非正数时为 null。 */
  averageSpeedKmh: number | null;
}

export interface TrainScheduleStats {
  /** 与相邻停站区间一一对应，不含首站占位项。 */
  segments: TrainScheduleSegmentStats[];
  totalDistanceKm: number;
  /** 首站出发至末站到达，包含中间停站时间。 */
  totalMinutes: number;
}

/** 输入时间已完成跨日展开；缺失距离按 0 处理，不修改或冻结输入。 */
export function calculateTrainScheduleStats(
  stops: readonly Pick<TrainStop, 'arrive' | 'leave'>[],
  distancesKm: readonly number[],
): TrainScheduleStats {
  const segments: TrainScheduleSegmentStats[] = [];
  let totalMinutes = 0;
  let totalDistanceKm = 0;
  for (let index = 1; index < stops.length; index++) {
    const stop = stops[index]!;
    const distanceKm = distancesKm[index - 1] || 0;
    const runningMinutes = Number(stop.arrive) - Number(stops[index - 1]!.leave);
    segments.push({
      distanceKm,
      runningMinutes,
      averageSpeedKmh: runningMinutes > 0 ? distanceKm / (runningMinutes / 60) : null,
    });
    totalMinutes += runningMinutes + (index < stops.length - 1 ? Number(stop.leave) - Number(stop.arrive) : 0);
    totalDistanceKm += distanceKm;
  }
  return { segments, totalDistanceKm, totalMinutes };
}
