/**
 * Transfer 视图模型纯函数
 * 说明：
 * - 本文件仅包含换乘查询与展示的纯计算逻辑。
 */
import type {
  CrossStationTransferItem, RoutePathItem, StationsByIdMap, TrainRecord, TransferResultItem,
  TransferTrainLeg, TransferRouteIdMode,
} from '../../../core/index.ts';

import type { InfoTransferPayload, TransferQueryParamsSnapshot } from '../../presentation/infoTypes.ts';

import type { TransferTimelineItem, PresentedTransferResult } from '../../presentation/transferTypes.ts';

import { resolveStationQueryGroups, getStationDisplayName } from '../../presentation/stationQuery.ts';

type TransferHoverPathGroup = { paths: readonly (readonly RoutePathItem[])[]; color: string };
type TransferResultWithTimeline = PresentedTransferResult;
type TimelineItemWithDash = TransferTimelineItem & { dashToNext?: boolean };
type TransferCalcOptions = {
  startTime: number;
  transferTime: number;
  calcWidth: number;
  crossStationSpeedKmh: number;
  routeIdMode: TransferRouteIdMode;
};
type TransferQueryRequest = {
  errorText: string | null;
  fromStation: string;
  toStation: string;
  fromStationIds: string[];
  toStationIds: string[];
};
type OrderedTrainLeg = {
  kind: 'train';
  trainIndex: number;
  leave: number;
  arrive: number;
  train: TransferTrainLeg;
};
type OrderedCrossLeg = {
  kind: 'cross';
  transferIndex: number;
  leave: number;
  arrive: number;
  transfer: CrossStationTransferItem;
};
type OrderedTransferLeg = OrderedTrainLeg | OrderedCrossLeg;
type HoverTrainLeg = {
  kind: 'train';
  trainLeg: TransferTrainLeg;
  trainIndex: number;
  leave: number;
  arrive: number;
};
type HoverCrossLeg = {
  kind: 'cross';
  crossTransfer: CrossStationTransferItem;
  transferIndex: number;
  leave: number;
  arrive: number;
};

function getOrderedLegIndex(leg: OrderedTransferLeg): number {
  return leg.kind === 'train' ? leg.trainIndex : leg.transferIndex;
}

function getHoverLegIndex(leg: HoverTrainLeg | HoverCrossLeg): number {
  return leg.kind === 'train' ? leg.trainIndex : leg.transferIndex;
}

/**
 * 功能：为换乘结果生成按时间排序的列车段/跨站段序列，供时间轴和标题统计复用。
 * 副作用：无。
 * @param {TransferResultItem} transferItem
 * @returns {Array<
 *   | { kind: 'train', trainIndex: number, leave: number, arrive: number, train: TransferResultItem['trains'][number] }
 *   | { kind: 'cross', transferIndex: number, leave: number, arrive: number, transfer: NonNullable<TransferResultItem['crossStationTransfers']>[number] }
 * >}
 */
function createOrderedTransferLegs(transferItem: TransferResultItem): OrderedTransferLeg[] {
  const trains = transferItem.trains || [];
  const crossStationTransfers = transferItem.crossStationTransfers || [];

  const legs: OrderedTransferLeg[] = [
    ...trains.map((train, trainIndex): OrderedTrainLeg => ({
      kind: 'train',
      trainIndex,
      leave: Number(train.leave),
      arrive: Number(train.arrive),
      train,
    })),
    ...crossStationTransfers.map((transfer, transferIndex): OrderedCrossLeg => ({
      kind: 'cross',
      transferIndex,
      leave: Number(transfer.leave),
      arrive: Number(transfer.arrive),
      transfer,
    })),
  ];

  return legs.sort((left, right) => {
    if (left.leave !== right.leave) return left.leave - right.leave;
    if (left.arrive !== right.arrive) return left.arrive - right.arrive;
    if (left.kind !== right.kind) return left.kind === 'cross' ? -1 : 1;
    return getOrderedLegIndex(left) - getOrderedLegIndex(right);
  });
}

/**
 * 功能：为换乘方案计算标题摘要统计。
 * 副作用：无。
 * @param {TransferResultItem} transferItem
 * @returns {{ totalDistanceKmText: string, inStationTransferCount: number, crossStationTransferCount: number }}
 */
function buildTransferHeadlineStats(transferItem: TransferResultItem): {
  totalDistanceKmText: string;
  inStationTransferCount: number;
  crossStationTransferCount: number;
} {
  const legs = createOrderedTransferLegs(transferItem);
  let inStationTransferCount = 0;
  let crossStationTransferCount = 0;
  let currentGroupKind: OrderedTransferLeg['kind'] | null = null;
  let currentGroupCount = 0;

  const flushGroup = () => {
    if (currentGroupKind === 'cross') {
      crossStationTransferCount += 1;
    } else if (currentGroupKind === 'train' && currentGroupCount > 1) {
      inStationTransferCount += currentGroupCount - 1;
    }
  };

  legs.forEach((leg) => {
    if (leg.kind === currentGroupKind) {
      currentGroupCount += 1;
      return;
    }
    flushGroup();
    currentGroupKind = leg.kind;
    currentGroupCount = 1;
  });
  if (currentGroupKind !== null) {
    flushGroup();
  }

  const totalDistanceMeters = (Number(transferItem.trainDistanceSum) || 0) + (Number(transferItem.transferDistanceSum) || 0);
  const totalDistanceKm = totalDistanceMeters / 1000;
  const totalDistanceKmText = !Number.isFinite(totalDistanceKm) || totalDistanceKm <= 0
    ? '0'
    : (totalDistanceKm >= 100 ? totalDistanceKm.toFixed(0) : totalDistanceKm.toFixed(1));

  return {
    totalDistanceKmText,
    inStationTransferCount,
    crossStationTransferCount,
  };
}

/**
 * 功能：将单条换乘方案展开为时间轴展示项。
 * 副作用：无。
 * @param {TransferResultItem} transferItem
 * @param {(trainId: string) => TrainRecord | null} fetchTrainById
 * @param {(minutes: number) => string} formatDurationCompact
 * @returns {TransferTimelineItem[]}
 */
export function buildTransferTimeline(
  transferItem: PresentedTransferResult,
  fetchTrainById: (trainId: string) => TrainRecord | null | undefined,
  formatDurationCompact: (minutes: number) => string
): TransferTimelineItem[] {
  const trains = transferItem.trains || [];
  const crossStationTransfers = transferItem.crossStationTransfers || [];
  if (trains.length === 0 && crossStationTransfers.length === 0) return [];
  const previewColors = transferItem.previewColors || [];

  const timeline: TimelineItemWithDash[] = [];

  const normalizeStationName = (stationName: string | null | undefined) =>
    getStationDisplayName(stationName);

  const legs = createOrderedTransferLegs(transferItem);

  let initialCrossLegCount = 0;
  let initialCrossTravelTime = 0;
  while (initialCrossLegCount < legs.length) {
    const initialLeg = legs[initialCrossLegCount];
    if (!initialLeg) break;
    if (initialLeg.kind !== 'cross') break;
    initialCrossTravelTime += Number(initialLeg.transfer.travelTime) || 0;
    initialCrossLegCount += 1;
  }
  let latestInitialDeparture: number | null = null;
  if (initialCrossLegCount > 0 && initialCrossLegCount < legs.length) {
    const firstTrainLeg = legs[initialCrossLegCount];
    if (firstTrainLeg?.kind === 'train') {
      latestInitialDeparture = Number(firstTrainLeg.leave) - initialCrossTravelTime;
    }
  }

  /**
   * @param {typeof legs[number]} leg
   * @returns {string}
   */
  const getLegStartStationName = (leg: OrderedTransferLeg): string => (
    leg.kind === 'train' ? leg.train.from : leg.transfer.from
  );

  /**
   * @param {typeof legs[number]} leg
   * @returns {string}
   */
  const getLegEndStationName = (leg: OrderedTransferLeg): string => (
    leg.kind === 'train' ? leg.train.to : leg.transfer.to
  );

  timeline.push({
    type: 's',
    name: getLegStartStationName(legs[0]!),
    isStop: true,
    arrive: '---',
    leave: legs[0]!.kind === 'cross'
      ? (latestInitialDeparture !== null && Number.isFinite(latestInitialDeparture) ? latestInitialDeparture : '---')
      : legs[0]!.leave,
  });

  const buildTrainGroupItem = (train: TransferTrainLeg, trainIndex: number): TimelineItemWithDash => {
    const fullTrain = train.train?.stops?.length ? train.train : (fetchTrainById(train.trainId) || train.train);
    const stopsList = fullTrain.stops;
    const fromIdx = train.fromId;
    const toIdx = train.toId;

    const intermediateStops: string[] = [];
    if (stopsList.length && fromIdx !== undefined && toIdx !== undefined) {
      for (let k = fromIdx + 1; k < toIdx; k++) {
        const stop = stopsList[k];
        if (stop) intermediateStops.push(getStationDisplayName(stop.station));
      }
    }

    const durationMinutes = Number.isFinite(train.arrive) && Number.isFinite(train.leave)
      ? train.arrive - train.leave
      : 0;
    const origin = normalizeStationName(stopsList[0]?.station || train.from);
    const terminal = normalizeStationName(stopsList[stopsList.length - 1]?.station || train.to);
    const trainDesc = [origin, terminal].filter(Boolean).join(' → ');

    return {
      type: 'train-group',
      trainId: train.trainId,
      name: train.trainName,
      desc: trainDesc,
      duration: formatDurationCompact(durationMinutes),
      stops: intermediateStops,
      expanded: false,
      color: previewColors[trainIndex] || getTransferPreviewColor(trainIndex),
    };
  };

  let pendingTransferStart: number | null = null;

  legs.forEach((leg, legIndex) => {
    const nextLeg = legs[legIndex + 1];

    if (leg.kind === 'train' && nextLeg?.kind === 'cross') {
      pendingTransferStart = leg.arrive;
    } else if (leg.kind === 'cross' && pendingTransferStart === null) {
      pendingTransferStart = leg.leave;
    }

    if (leg.kind === 'train') {
      timeline.push(buildTrainGroupItem(leg.train, leg.trainIndex));
    } else {
      const lastTimelineItem = timeline[timeline.length - 1];
      if (lastTimelineItem) lastTimelineItem.dashToNext = true;

      const detailParts = ['出站换乘'];
      if (Number.isFinite(leg.transfer.distance) && leg.transfer.distance > 0) {
        detailParts.push(`${(leg.transfer.distance / 1000).toFixed(1)} km`);
      }
      if (Number.isFinite(leg.transfer.travelTime) && leg.transfer.travelTime > 0) {
        detailParts.push(`约 ${formatDurationCompact(leg.transfer.travelTime)}`);
      }

      timeline.push({
        type: 'info',
        html: detailParts.join(' '),
        dashToNext: true,
      });
    }

    const transferBaseTime = leg.kind === 'cross'
      ? (pendingTransferStart ?? leg.leave)
      : leg.arrive;
    const transferDuration = nextLeg && nextLeg.kind !== 'cross'
      ? Math.max(0, Number(nextLeg.leave) - Number(transferBaseTime))
      : 0;
    const shouldHideInitialTransferDuration = leg.kind === 'cross' && legIndex < initialCrossLegCount;

    const stationArrive = leg.kind === 'cross' && nextLeg ? '---' : leg.arrive;
    const stationLeave = nextLeg && nextLeg.kind !== 'cross'
      ? nextLeg.leave
      : '---';

    timeline.push({
      type: 's',
      name: getLegEndStationName(leg),
      isStop: true,
      arrive: stationArrive,
      leave: stationLeave,
      transferDuration: !shouldHideInitialTransferDuration && transferDuration > 0
        ? formatDurationCompact(transferDuration)
        : null,
    });

    if (!nextLeg || nextLeg.kind !== 'cross') {
      pendingTransferStart = null;
    }
  });

  return timeline;
}

/**
 * 功能：构建换乘查询结果的 info 面板 payload。
 * 副作用：无。
 * @param {string} fromStation
 * @param {string} toStation
 * @param {string[]} fromStationIds
 * @param {string[]} toStationIds
 * @param {Array<TransferResultItem & { timeline?: TransferTimelineItem[] }>} result
 * @returns {InfoTransferPayload}
 */
export function buildTransferInfoPayload(
  fromStation: string,
  toStation: string,
  fromStationIds: string[],
  toStationIds: string[],
  result: TransferResultWithTimeline[],
  transferQueryParams?: TransferQueryParamsSnapshot,
): InfoTransferPayload {
  return {
    mode: 'transfer',
    fromStation: getStationDisplayName(fromStation),
    toStation: getStationDisplayName(toStation),
    fromStationIds: [...new Set(fromStationIds)],
    toStationIds: [...new Set(toStationIds)],
    ...(transferQueryParams ? { transferQueryParams } : {}),
    result,
  };
}

/**
 * 功能：校验并规范化换乘查询输入站点。
 * 副作用：无。
 * @param {string} fromStationInput
 * @param {string} toStationInput
 * @param {import('../../../core/index.ts').StationsByIdMap} stationsById
 * @returns {{
 *   errorText: string | null,
 *   fromStation: string,
 *   toStation: string,
 *   fromStationIds: string[],
 *   toStationIds: string[],
 * }}
 */
export function buildTransferQueryRequest(
  fromStationInput: string,
  toStationInput: string,
  stationsById: StationsByIdMap
): TransferQueryRequest {
  const fromRaw = String(fromStationInput || '').trim();
  const toRaw = String(toStationInput || '').trim();

  if (!fromRaw || !toRaw) {
    return {
      errorText: '请输入起点和终点车站',
      fromStation: '',
      toStation: '',
      fromStationIds: [],
      toStationIds: [],
    };
  }

  const resolvedQuery = resolveStationQueryGroups([[fromRaw], [toRaw]], stationsById);
  if (resolvedQuery.errorText) {
    return {
      errorText: resolvedQuery.errorText,
      fromStation: '',
      toStation: '',
      fromStationIds: [],
      toStationIds: [],
    };
  }

  const fromStationIds = resolvedQuery.stations[0] || [];
  const toStationIds = resolvedQuery.stations[1] || [];
  const fromStation = resolvedQuery.stationQueryGroups[0]?.label || fromRaw;
  const toStation = resolvedQuery.stationQueryGroups[1]?.label || toRaw;

  if (fromStationIds.length === 0 || toStationIds.length === 0) {
    return {
      errorText: '未找到可用的起点或终点车站',
      fromStation: '',
      toStation: '',
      fromStationIds: [],
      toStationIds: [],
    };
  }

  if (fromStationIds.length === 1 && toStationIds.length === 1 && fromStationIds[0] === toStationIds[0]) {
    return {
      errorText: '起点和终点不能相同',
      fromStation: '',
      toStation: '',
      fromStationIds: [],
      toStationIds: [],
    };
  }

  return {
    errorText: null,
    fromStation,
    toStation,
    fromStationIds,
    toStationIds,
  };
}

/**
 * 功能：将换乘参数转换为数值化计算参数。
 * 副作用：无。
 * @param {number | string} startTime
 * @param {number | string} transferTime
 * @param {number | string} calcWidth
 * @param {number | string} crossStationSpeedKmh
 * @param {TransferRouteIdMode} routeIdMode
 * @returns {{
 *   errorText: string | null,
 *   options: {
 *     startTime: number,
 *     transferTime: number,
 *     calcWidth: number,
 *     crossStationSpeedKmh: number,
 *     routeIdMode: TransferRouteIdMode,
 *   } | null
 * }}
 */
export function buildTransferCalcOptions(
  startTime: number | string,
  transferTime: number | string,
  calcWidth: number | string,
  crossStationSpeedKmh: number | string,
  routeIdMode: TransferRouteIdMode,
): { errorText: string | null; options: TransferCalcOptions | null } {
  if ([startTime, transferTime, calcWidth, crossStationSpeedKmh]
    .some((value) => typeof value === 'string' && value.trim() === '')) {
    return { errorText: '请填写完整的换乘参数', options: null };
  }
  const numericOptions = {
    startTime: Number(startTime),
    transferTime: Number(transferTime),
    calcWidth: Number(calcWidth),
    crossStationSpeedKmh: Number(crossStationSpeedKmh),
  };

  const values = Object.values(numericOptions);
  if (values.some((value) => !Number.isFinite(value))) {
    return { errorText: '换乘参数必须为数字', options: null };
  }
  if (!['none', 'city', 'station'].includes(routeIdMode)) {
    return { errorText: '路线标识粒度不合法', options: null };
  }

  const options: TransferCalcOptions = {
    ...numericOptions,
    routeIdMode,
  };
  options.startTime = Math.floor(options.startTime);
  options.transferTime = Math.floor(options.transferTime);
  options.calcWidth = Math.floor(options.calcWidth);
  options.crossStationSpeedKmh = Math.floor(options.crossStationSpeedKmh);

  if (options.startTime < 0 || options.startTime > 24 * 60) {
    return { errorText: '出发时间需在 0-1440 分钟内', options: null };
  }
  if (options.transferTime < 0 || options.transferTime > 180) {
    return { errorText: '中转时间需在 0-180 分钟内', options: null };
  }
  if (options.calcWidth <= 0 || options.calcWidth > 100) {
    return { errorText: '搜索方案数需在 1-100 之间', options: null };
  }
  if (options.crossStationSpeedKmh <= 0 || options.crossStationSpeedKmh > 300) {
    return { errorText: '出站换乘速度需在 1-300 km/h 之间', options: null };
  }

  return {
    errorText: null,
    options,
  };
}

/**
 * 功能：为换乘结果列表补充时间轴数据，返回新数组而非原地修改。
 * 副作用：无。
 * @param {TransferResultItem[]} result
 * @param {(item: TransferResultItem) => TransferTimelineItem[]} buildTimeline
 * @returns {Array<TransferResultItem & { timeline: TransferTimelineItem[] }>}
 */
export function attachTransferTimelines(
  result: readonly TransferResultItem[],
  buildTimeline: (item: TransferResultItem) => TransferTimelineItem[]
): Array<PresentedTransferResult & { timeline: TransferTimelineItem[] }> {
  const resultList = result || [];
  const trainIdOrder: string[] = [];
  const trainConflictMap = new Map<string, Set<string>>();

  resultList.forEach((item) => {
    const schemeTrainIds = (item.trains || [])
      .map((trainLeg) => String(trainLeg?.trainId || '').trim())
      .filter(Boolean);

    schemeTrainIds.forEach((trainId) => {
      if (!trainConflictMap.has(trainId)) {
        trainConflictMap.set(trainId, new Set());
        trainIdOrder.push(trainId);
      }
    });

    for (let i = 0; i < schemeTrainIds.length; i++) {
      for (let j = i + 1; j < schemeTrainIds.length; j++) {
        const left = schemeTrainIds[i];
        const right = schemeTrainIds[j];
        if (left === undefined || right === undefined) continue;
        if (left === right) continue;
        trainConflictMap.get(left)?.add(right);
        trainConflictMap.get(right)?.add(left);
      }
    }
  });

  const colorPool = createTransferPreviewColorList(trainIdOrder.length);
  const assignedTrainColorMap = new Map<string, string>();

  trainIdOrder.forEach((trainId, trainIndex) => {
    const usedNeighborColors = new Set(
      Array.from(trainConflictMap.get(trainId) || [])
        .map((conflictCode) => assignedTrainColorMap.get(conflictCode))
        .filter((color): color is string => Boolean(color))
    );
    const candidateColors = colorPool.filter((color) => !usedNeighborColors.has(color));
    assignedTrainColorMap.set(
      trainId,
      candidateColors[0] || getTransferPreviewColor(trainIndex)
    );
  });

  return resultList.map((item) => {
    const previewColors = (item.trains || []).map((trainLeg, trainIndex) => {
      const trainId = String(trainLeg?.trainId || '').trim();
      return (trainId && assignedTrainColorMap.get(trainId)) || getTransferPreviewColor(trainIndex);
    });
    const headlineStats = buildTransferHeadlineStats(item);

    const itemWithPreviewColors = {
      ...item,
      previewColors,
      ...headlineStats,
    };
    return {
      ...itemWithPreviewColors,
      timeline: buildTimeline(itemWithPreviewColors),
    };
  });
}

/**
 * 功能：构建换乘方案 hover 时用于地图预览的停站序列与路径片段。
 * 副作用：无。
 * @param {TransferResultItem} transferInfo
 * @param {(trainId: string) => TrainRecord | null} fetchTrainById
 * @returns {{ stops: string[], paths: readonly (readonly RoutePathItem[])[], pathGroups: TransferHoverPathGroup[], stopColorMap: Record<string, string> }}
 */
export function buildTransferHoverPreview(
  transferInfo: PresentedTransferResult,
  fetchTrainById: (trainId: string) => TrainRecord | null | undefined
): { stops: string[]; paths: readonly (readonly RoutePathItem[])[]; pathGroups: TransferHoverPathGroup[]; stopColorMap: Record<string, string>; stationConnections: Array<[string, string]> } {
  const stops: string[] = [];
  const paths: (readonly RoutePathItem[])[] = [];
  const pathGroups: TransferHoverPathGroup[] = [];
  const stopColorMap: Record<string, string> = {};
  const previewColors = transferInfo.previewColors || [];
  const crossStationTransfers = transferInfo.crossStationTransfers || [];
  const stationConnections: Array<[string, string]> = crossStationTransfers.map((transfer) => [transfer.fromStationId, transfer.toStationId]);
  const pushStop = (stationId: string | null | undefined, color?: string) => {
    if (!stationId || stationId === stops[stops.length - 1]) return;
    if (color && !stopColorMap[stationId]) stopColorMap[stationId] = color;
    stops.push(stationId);
  };

  const legs: Array<HoverTrainLeg | HoverCrossLeg> = [
    ...(transferInfo.trains || []).map((trainLeg, trainIndex): HoverTrainLeg => ({
      kind: 'train',
      trainLeg,
      trainIndex,
      leave: Number(trainLeg.leave),
      arrive: Number(trainLeg.arrive),
    })),
    ...crossStationTransfers.map((crossTransfer, transferIndex): HoverCrossLeg => ({
      kind: 'cross',
      crossTransfer,
      transferIndex,
      leave: Number(crossTransfer.leave),
      arrive: Number(crossTransfer.arrive),
    })),
  ].sort((left, right) => {
    if (left.leave !== right.leave) return left.leave - right.leave;
    if (left.arrive !== right.arrive) return left.arrive - right.arrive;
    if (left.kind !== right.kind) return left.kind === 'cross' ? -1 : 1;
    return getHoverLegIndex(left) - getHoverLegIndex(right);
  });

  legs.forEach((leg) => {
    if (leg.kind === 'cross') {
      pushStop(leg.crossTransfer.fromStationId);
      pushStop(leg.crossTransfer.toStationId);
      return;
    }

    const localTrain = fetchTrainById(leg.trainLeg.trainId);
    const routePaths = leg.trainLeg.train.route?.paths || localTrain?.route?.paths || [];
    const lineColor = previewColors[leg.trainIndex] || getTransferPreviewColor(leg.trainIndex);
    const segmentPaths = routePaths.slice(leg.trainLeg.fromId, leg.trainLeg.toId);
    if (segmentPaths.length > 0) {
      paths.push(...segmentPaths);
      pathGroups.push({
        paths: segmentPaths,
        color: lineColor,
      });
    }

    const stopList = leg.trainLeg.train.stops?.length ? leg.trainLeg.train.stops : (localTrain?.stops || []);
    const fromStation = stopList[leg.trainLeg.fromId]?.stationId;
    const toStation = stopList[leg.trainLeg.toId]?.stationId;

    pushStop(fromStation, lineColor);
    for (let stopIndex = leg.trainLeg.fromId + 1; stopIndex < leg.trainLeg.toId; stopIndex++) {
      pushStop(stopList[stopIndex]?.stationId, lineColor);
    }
    pushStop(toStation, lineColor);
  });

  return { stops, paths, pathGroups, stopColorMap, stationConnections };
}

/**
 * 功能：提供中转方案 hover 预览使用的固定颜色表。
 * 副作用：无。
 */
const TRANSFER_PREVIEW_COLOR_TABLE = Object.freeze([
  '#c62828',
  '#ef6c00',
  '#f9a825',
  '#2e7d32',
  '#00897b',
  '#1e88e5',
  '#3949ab',
  '#8e24aa',
  '#d81b60',
  '#455a64',
]);

/**
 * 功能：按列车段序号读取中转预览色，超出 8 段时循环复用。
 * 副作用：无。
 * @param {number} index
 * @returns {string}
 */
export function getTransferPreviewColor(index: number): string {
  const paletteSize = TRANSFER_PREVIEW_COLOR_TABLE.length || 1;
  const normalizedIndex = ((Number(index) || 0) % paletteSize + paletteSize) % paletteSize;
  return TRANSFER_PREVIEW_COLOR_TABLE[normalizedIndex] || TRANSFER_PREVIEW_COLOR_TABLE[0] || '#455a64';
}

/**
 * 功能：为一轮中转计算生成一组随机且不重复的预览颜色池。
 * 副作用：无。
 * @param {number} count
 * @returns {string[]}
 */
export function createTransferPreviewColorList(count: number): string[] {
  const normalizedCount = Math.max(0, Math.floor(Number(count) || 0));
  if (normalizedCount === 0) return [];

  const basePalette = [...TRANSFER_PREVIEW_COLOR_TABLE];
  if (normalizedCount <= basePalette.length) {
    return basePalette.slice(0, normalizedCount);
  }

  const colors = [...basePalette];
  const extraColorCount = normalizedCount - basePalette.length;
  const hueOffset = 18;

  for (let i = 0; i < extraColorCount; i++) {
    const hue = Math.round((hueOffset + i * (360 / Math.max(extraColorCount, 1))) % 360);
    const saturation = 72 - (i % 2) * 6;
    const lightness = 44 + (i % 3) * 8;
    colors.push(`hsl(${hue} ${saturation}% ${lightness}%)`);
  }

  return colors;
}
