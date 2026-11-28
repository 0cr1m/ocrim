/** 时间曲线的展示几何：下降段斜率恒为 -1，班次跳变在同一个出发时刻向上连接。 */
import type { MinimalTransferTimeRange, TransferTimeJourneyLeg } from '../../../core/index.ts';
import type { TransferTimelineItem } from '../../presentation/transferTypes.ts';
import { getTransferPreviewColor } from './transfer.viewmodels.ts';

export interface ArrivalTimeChartResult {
  fromStation: string;
  toStation: string;
  ranges: readonly MinimalTransferTimeRange[];
}

export interface ArrivalTimeCalculationState {
  busy: boolean;
  progress: number;
  error: string;
  result: ArrivalTimeChartResult | null;
}

export interface ArrivalTimePoint { departure: number; duration: number }

/** FVT 方案适配现有中转时间轴，只转换当前分段，不重新搜索或读取全量车次。 */
export function buildArrivalJourneyTimeline(journey: readonly TransferTimeJourneyLeg[], formatDuration: (minutes: number) => string): TransferTimelineItem[] {
  if (!journey.length) return [];
  const timeline: Array<TransferTimelineItem & { dashToNext?: boolean }> = [{
    type: 's', name: journey[0]!.from, isStop: true, arrive: '---', leave: journey[0]!.leave,
  }];
  let trainIndex = 0;
  journey.forEach((leg, index) => {
    if (leg.kind === 'train') {
      timeline.push({ type: 'train-group', trainId: leg.trainId ?? '', name: leg.trainName ?? leg.trainId ?? '',
        desc: `${leg.from} → ${leg.to}`, duration: formatDuration(leg.arrive - leg.leave),
        stops: [], expanded: false, color: getTransferPreviewColor(trainIndex++) });
    } else {
      timeline[timeline.length - 1]!.dashToNext = true;
      timeline.push({ type: 'info', html: `出站换乘 ${formatDuration(leg.arrive - leg.leave)}`, dashToNext: true });
    }
    const next = journey[index + 1];
    timeline.push({ type: 's', name: leg.to, isStop: true, arrive: leg.arrive, leave: next?.leave ?? '---',
      transferDuration: next && next.leave > leg.arrive ? formatDuration(next.leave - leg.arrive) : null });
  });
  return timeline;
}

/** 窗口包含最后可赶车的整数分钟；竖线上端表示错过该分钟后的右极限。 */
export function buildArrivalTimeChartPoints(ranges: readonly MinimalTransferTimeRange[]): ArrivalTimePoint[] {
  const points: ArrivalTimePoint[] = [];
  ranges.forEach((range, index) => {
    const left = index === 0 ? range.departL : ranges[index - 1]!.departR;
    points.push({ departure: left, duration: range.arrive - left });
    if (range.departR !== left) points.push({ departure: range.departR, duration: range.arrive - range.departR });
  });
  return points;
}

export function findArrivalTime(ranges: readonly MinimalTransferTimeRange[], departure: number): number | null {
  const minute = Math.max(0, Math.min(1439, Math.round(departure)));
  return ranges.find(range => minute >= range.departL && minute <= range.departR)?.arrive ?? null;
}
