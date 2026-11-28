import type { TransferResultItem } from '../../core/index.ts';
/** 换乘查询与详情共用的时间轴展示契约。 */
/** 换乘时间轴中的普通站点项。 */
interface TransferTimelineStationItem {
  type: 's';
  name: string;
  isStop: boolean;
  arrive: number | string;
  leave: number | string;
  transferDuration?: string | null;
}

/** 换乘时间轴中的信息提示项。 */
interface TransferTimelineInfoItem {
  type: 'info';
  html: string;
  dashToNext?: boolean;
}

/** 换乘时间轴中的列车分组项。 */
interface TransferTimelineTrainGroupItem {
  type: 'train-group';
  trainId: string;
  name: string;
  desc: string;
  duration: string;
  stops: string[];
  expanded: boolean;
  color?: string;
  dashToNext?: boolean;
}

/** 换乘时间轴项。 */
export type TransferTimelineItem =
  | TransferTimelineStationItem
  | TransferTimelineInfoItem
  | TransferTimelineTrainGroupItem;

/** 核心查询结果的展示扩展，由前端生成颜色、统计文本和可展开时间轴。 */
export type PresentedTransferResult = TransferResultItem & {
  totalDistanceKmText?: string;
  inStationTransferCount?: number;
  crossStationTransferCount?: number;
  previewColors?: string[];
  timeline?: TransferTimelineItem[];
};
