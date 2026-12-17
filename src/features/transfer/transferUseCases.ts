import type { TransferRouteIdMode } from '../../../core/index.ts';
import { transferCalculate } from '../../../core/index.ts';
import { getTrainByReference } from '../../../core/index.ts';
import { debugLog } from '../../shared/logger.ts';
import {
  buildTransferTimeline,
  buildTransferInfoPayload,
  buildTransferQueryRequest,
  buildTransferCalcOptions,
  attachTransferTimelines,
  buildTransferHoverPreview,
} from './transfer.viewmodels.ts';
import type { CoreRuntime, TransferTimeRequest } from '../../../core/index.ts';
import type {
  RoutePathItem,
  TrainFilterMap,
  TrainRecord,
  TransferResultItem,
  TransferTrainLeg,
} from '../../../core/index.ts';
import type { TransferTimelineItem } from '../../presentation/transferTypes.ts';

interface TransferTimelineParams {
  core: CoreRuntime;
  transferItem: TransferResultItem;
  formatDurationCompact: (minutes: number) => string;
}

export interface TransferPreviewResult {
  stops: string[];
  paths: readonly (readonly RoutePathItem[])[];
  pathGroups: Array<{ paths: readonly (readonly RoutePathItem[])[]; color?: string; zIndex?: number }>;
  stopColorMap: Record<string, string>;
  stationConnections: Array<[string, string]>;
}

interface TransferPreviewParams {
  core: CoreRuntime;
  transferInfo: TransferResultItem;
}

interface TransferTrainRecordParams extends TransferPreviewParams {
  transferTrainItem?: { trainId?: string };
}

interface TransferCalculationParams {
  core: CoreRuntime;
  fromStationInput: string;
  toStationInput: string;
  startTimeInput: number | string;
  calcWidthInput: number | string;
  transferTimeInput: number | string;
  crossStationSpeedKmhInput: number | string;
  allowCrossStationTransfers?: boolean;
  routeIdModeInput: TransferRouteIdMode;
  trainFilter: TrainFilterMap;
  formatDurationCompact: (minutes: number) => string;
  transferCalculateFn?: typeof transferCalculate;
}

/** 全天计算只校验其使用的约束，不依赖出发滑块、搜索宽度和路线去重设置。 */
export function buildTransferArrivalTimeRequest(params: Pick<TransferCalculationParams, 'core' | 'fromStationInput'
  | 'toStationInput' | 'transferTimeInput' | 'crossStationSpeedKmhInput' | 'allowCrossStationTransfers' | 'trainFilter'>): {
    errorText: string | null; request: TransferTimeRequest | null; fromStation: string; toStation: string;
  } {
  const query = buildTransferQueryRequest(params.fromStationInput, params.toStationInput, params.core.rail.stationsById);
  const failure = (errorText: string) => ({ errorText, request: null, fromStation: '', toStation: '' });
  if (query.errorText) return failure(query.errorText);
  if (query.fromStationIds.some(id => query.toStationIds.includes(id))) return failure('起点和终点不能包含同一车站');
  const allowCrossStationTransfers = params.allowCrossStationTransfers ?? true;
  const parsed = buildTransferCalcOptions(0, params.transferTimeInput, 1, allowCrossStationTransfers ? params.crossStationSpeedKmhInput : 30, 'none');
  if (!parsed.options) return failure(parsed.errorText || '换乘参数不合法');
  return {
    errorText: null, fromStation: query.fromStation, toStation: query.toStation,
    request: {
      filter: Object.fromEntries(Object.entries(params.trainFilter).map(([key, value]) => [key, { ...value }])),
      fromStationIds: query.fromStationIds, toStationIds: query.toStationIds,
      minimumTransferMinutes: parsed.options.transferTime,
      crossStationSpeedKmh: parsed.options.crossStationSpeedKmh, allowCrossStationTransfers,
    },
  };
}

/**
 * 功能：将单条换乘方案展开为时间轴展示项。
 * 副作用：无。
 * @param {{
 *   core: import('../../../core/index.ts').CoreRuntime,
 *   transferItem: import('../../../core/index.ts').TransferResultItem,
 *   formatDurationCompact: (minutes: number) => string,
 * }} params
 * @returns {import('../../presentation/transferTypes.ts').TransferTimelineItem[]}
 */
export function buildTransferTimelineItems(params: TransferTimelineParams): TransferTimelineItem[] {
  const { core, transferItem, formatDurationCompact } = params;
  return buildTransferTimeline(
    transferItem,
    (trainId: string) => getTrainByReference(core, trainId),
    formatDurationCompact,
  );
}

/**
 * 功能：构建换乘结果行悬停时需要展示的地图预览数据。
 * 副作用：无。
 * @param {{
 *   core: import('../../../core/index.ts').CoreRuntime,
 *   transferInfo: import('../../../core/index.ts').TransferResultItem,
 * }} params
 * @returns {{
 *   stops: string[],
 *   paths: import('../../../core/index.ts').readonly (readonly RoutePathItem[])[],
 *   pathGroups: Array<{ paths: import('../../../core/index.ts').readonly (readonly RoutePathItem[])[], color?: string, zIndex?: number }>,
 *   stopColorMap: Record<string, string>,
 * }}
 */
export function buildTransferPreview(params: TransferPreviewParams): TransferPreviewResult {
  const { core, transferInfo } = params;
  return buildTransferHoverPreview(
    transferInfo,
    (trainId: string) => getTrainByReference(core, trainId),
  );
}

/**
 * 功能：从换乘结果与本地索引中解析指定车次的完整车次记录。
 * 副作用：无。
 * @param {{
 *   core: import('../../../core/index.ts').CoreRuntime,
 *   transferInfo: import('../../../core/index.ts').TransferResultItem,
 *   transferTrainItem?: { trainId?: string },
 * }} params
 * @returns {import('../../../core/index.ts').TrainRecord | null}
 */
function resolveTransferTrainRecord(params: TransferTrainRecordParams): TrainRecord | null {
  const { core, transferInfo, transferTrainItem } = params;
  const trainId = String(transferTrainItem?.trainId || '').trim();
  if (!trainId) return null;
  const matchedLeg = (transferInfo?.trains || []).find((trainLeg: TransferTrainLeg) => trainLeg.trainId === trainId);
  if (matchedLeg?.train?.stops?.length) return matchedLeg.train;
  return getTrainByReference(core, trainId) || matchedLeg?.train || null;
}

/**
 * 功能：在保留整条中转方案其它列车的前提下，把当前悬停车次扩展为全程预览。
 * 副作用：无。
 * @param {{
 *   core: import('../../../core/index.ts').CoreRuntime,
 *   transferInfo: import('../../../core/index.ts').TransferResultItem,
 *   transferTrainItem?: { trainId?: string },
 * }} params
 * @returns {{
 *   stops: string[],
 *   paths: import('../../../core/index.ts').readonly (readonly RoutePathItem[])[],
 *   pathGroups: Array<{ paths: import('../../../core/index.ts').readonly (readonly RoutePathItem[])[], color?: string, zIndex?: number }>,
 *   stopColorMap: Record<string, string>,
 * }}
 */
export function buildExpandedTransferPreview(params: TransferTrainRecordParams): TransferPreviewResult {
  const { core, transferInfo, transferTrainItem } = params;
  const hoveredTrainId = String(transferTrainItem?.trainId || '').trim();
  const basePreview = buildTransferPreview({ core, transferInfo });
  if (!hoveredTrainId) return basePreview;

  const stops: string[] = [];
  const paths: (readonly RoutePathItem[])[] = [];
  const pathGroups: Array<{ paths: readonly (readonly RoutePathItem[])[]; color?: string; zIndex?: number }> = [];
  const stopColorMap: Record<string, string> = {};
  const pushStop = (stationId: string | null | undefined, color?: string): void => {
    if (!stationId || stationId === stops[stops.length - 1]) return;
    if (color && !stopColorMap[stationId]) stopColorMap[stationId] = color;
    stops.push(stationId);
  };

  (transferInfo?.trains || []).forEach((trainLeg: TransferTrainLeg, trainIndex: number) => {
    const train = resolveTransferTrainRecord({
      core,
      transferInfo,
      transferTrainItem: { trainId: trainLeg.trainId },
    });
    const stopList = train?.stops || [];
    const routePaths = train?.route?.paths || [];
    const isExpandedTrain = trainLeg.trainId === hoveredTrainId;
    const lineColor = basePreview.pathGroups[trainIndex]?.color;
    const previewPaths = isExpandedTrain
      ? routePaths
      : routePaths.slice(trainLeg.fromId, trainLeg.toId);

    if (previewPaths.length > 0) {
      paths.push(...previewPaths);
      const pathGroup: { paths: readonly (readonly RoutePathItem[])[]; color?: string; zIndex?: number } = {
        paths: previewPaths,
        zIndex: isExpandedTrain ? 79 : 50 + trainIndex,
      };
      if (lineColor !== undefined) pathGroup.color = lineColor;
      pathGroups.push(pathGroup);
    }

    if (stopList.length === 0) return;
    const startIndex = isExpandedTrain ? 0 : trainLeg.fromId;
    const endIndex = isExpandedTrain ? stopList.length - 1 : trainLeg.toId;
    for (let stopIndex = startIndex; stopIndex <= endIndex; stopIndex++) {
      pushStop(stopList[stopIndex]?.stationId, lineColor);
    }
  });

  if (paths.length === 0 || stops.length === 0) return basePreview;
  return {
    stops: [...new Set([...stops, ...basePreview.stops])],
    paths, pathGroups, stopColorMap,
    stationConnections: basePreview.stationConnections,
  };
}

/**
 * 功能：执行换乘查询，并返回纯信息载荷。
 * 副作用：无。
 * @param {{
 *   core: import('../../../core/index.ts').CoreRuntime,
 *   fromStationInput: string,
 *   toStationInput: string,
 *   startTimeInput: number | string,
 *   calcWidthInput: number | string,
 *   transferTimeInput: number | string,
 *   crossStationSpeedKmhInput: number | string,
 *   routeIdModeInput: TransferRouteIdMode,
 *   trainFilter: import('../../../core/index.ts').TrainFilterMap,
 *   formatDurationCompact: (minutes: number) => string,
 *   transferCalculateFn?: typeof import('../../../core/index.ts').transferCalculate,
 * }} params
 * @returns {{
 *   errorText?: string,
 *   infoPayload?: ReturnType<typeof buildTransferInfoPayload>,
 *   resultWithTimeline?: import('../../../core/index.ts').TransferResultItem[],
 * }}
 */
export function buildTransferCalculationResult(params: TransferCalculationParams) {
  const {
    core,
    fromStationInput,
    toStationInput,
    startTimeInput,
    calcWidthInput,
    transferTimeInput,
    crossStationSpeedKmhInput,
    allowCrossStationTransfers = true,
    routeIdModeInput,
    trainFilter,
    formatDurationCompact,
    transferCalculateFn = transferCalculate,
  } = params;

  const request = buildTransferQueryRequest(
    fromStationInput,
    toStationInput,
    core.rail.stationsById,
  );
  if (request.errorText) {
    return {
      errorText: request.errorText,
    };
  }

  const options = buildTransferCalcOptions(
    startTimeInput,
    transferTimeInput,
    calcWidthInput,
    allowCrossStationTransfers ? crossStationSpeedKmhInput : 30,
    routeIdModeInput,
  );
  if (options.errorText || !options.options) {
    return {
      errorText: options.errorText || '换乘参数不合法',
    };
  }

  const result = transferCalculateFn(core, {
    filter: trainFilter,
    fromStationIds: request.fromStationIds,
    toStationIds: request.toStationIds,
    startTimeMinutes: options.options.startTime,
    minimumTransferMinutes: options.options.transferTime,
    searchWidth: options.options.calcWidth,
    routeIdMode: options.options.routeIdMode,
    crossStationSpeedKmh: options.options.crossStationSpeedKmh,
    allowCrossStationTransfers,
    debugLog,
  });
  const resultWithTimeline = attachTransferTimelines(
    result,
    (transferItem: TransferResultItem) => buildTransferTimelineItems({
      core,
      transferItem,
      formatDurationCompact,
    }),
  );

  const clonedFilter: TrainFilterMap = Object.fromEntries(
    Object.entries(trainFilter).map(([key, value]) => [key, { ...value }]),
  );

  return {
    resultWithTimeline,
    infoPayload: buildTransferInfoPayload(
      request.fromStation,
      request.toStation,
      request.fromStationIds,
      request.toStationIds,
      resultWithTimeline,
      {
        startTimeMinutes: options.options.startTime,
        minimumTransferMinutes: options.options.transferTime,
        searchWidth: options.options.calcWidth,
        crossStationSpeedKmh: options.options.crossStationSpeedKmh,
        allowCrossStationTransfers,
        routeIdMode: options.options.routeIdMode,
        trainFilter: clonedFilter,
      },
    ),
  };
}

/**
 * 功能：在切换日期后，使用已有换乘详情保存的站点 ID 与查询参数就地重算换乘方案。
 * 副作用：无。
 */
export function rebuildTransferInfoPayloadForCore(params: {
  core: CoreRuntime;
  previous: import('../../presentation/infoTypes.ts').InfoTransferPayload;
  fallbackParams: {
    startTimeMinutes: number;
    minimumTransferMinutes: number;
    searchWidth: number;
    crossStationSpeedKmh: number;
    allowCrossStationTransfers: boolean;
    routeIdMode: TransferRouteIdMode;
    trainFilter: TrainFilterMap;
  };
  formatDurationCompact: (minutes: number) => string;
}) {
  const { core, previous, fallbackParams, formatDurationCompact } = params;
  const queryParams = previous.transferQueryParams ?? fallbackParams;
  const result = transferCalculate(core, {
    filter: queryParams.trainFilter,
    fromStationIds: previous.fromStationIds,
    toStationIds: previous.toStationIds,
    startTimeMinutes: queryParams.startTimeMinutes,
    minimumTransferMinutes: queryParams.minimumTransferMinutes,
    searchWidth: queryParams.searchWidth,
    routeIdMode: queryParams.routeIdMode,
    crossStationSpeedKmh: queryParams.crossStationSpeedKmh,
    allowCrossStationTransfers: queryParams.allowCrossStationTransfers,
    debugLog,
  });
  const resultWithTimeline = attachTransferTimelines(
    result,
    (transferItem: TransferResultItem) => buildTransferTimelineItems({
      core,
      transferItem,
      formatDurationCompact,
    }),
  );
  return buildTransferInfoPayload(
    previous.fromStation,
    previous.toStation,
    previous.fromStationIds,
    previous.toStationIds,
    resultWithTimeline,
    queryParams,
  );
}
