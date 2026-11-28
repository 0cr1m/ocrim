import type { TransferRouteIdMode } from '../../../core/index.ts';
import { minimalTransferTimeAsync } from '../../../core/index.ts';
import { getCurrentScope, onScopeDispose, shallowRef } from 'vue';
import { createCooperativeScheduler } from '../../platform/cooperativeScheduler.ts';
import type { ArrivalTimeCalculationState } from './arrivalTimeChart.ts';
import { debugLog } from '../../shared/logger.ts';
import { formatDurationCompact } from '../../shared/formatters.ts';
import {
  buildExpandedTransferPreview,
  buildTransferCalculationResult,
  buildTransferPreview,
  buildTransferArrivalTimeRequest,
} from './transferUseCases.ts';
import type { CoreRuntime } from '../../../core/index.ts';
import type {
  TrainFilterMap,
  TransferResultItem,
} from '../../../core/index.ts';
import type { AppInfoPayload } from '../../presentation/infoTypes.ts';
import type { SelectionPresentation } from '../../presentation/selectionTypes.ts';
import type { TransferPreviewResult } from './transferUseCases.ts';

type RefLike<T> = { value: T };
type ServiceSlot<T> = { get: () => T | null };

interface TransferActionsParams {
  coreService: ServiceSlot<CoreRuntime>;
  inputTransferFromStation: RefLike<string>;
  inputTransferToStation: RefLike<string>;
  inputTransferStartTime: RefLike<number | string>;
  inputTransferCalcWidth: RefLike<number | string>;
  inputTransferTime: RefLike<number | string>;
  inputTransferCrossStationSpeedKmh: RefLike<number | string>;
  inputTransferCrossStationEnabled: RefLike<boolean>;
  inputTransferRouteIdMode: RefLike<TransferRouteIdMode>;
  transferCalcTrainLevel: RefLike<TrainFilterMap>;
  selectionPresentation: SelectionPresentation;
  setInfo: (payload: AppInfoPayload) => void;
  setInfoText: (text: string) => void;
}

/**
 * 功能：封装换乘查询和换乘悬停预览相关动作。
 * 副作用：
 * - 更新地图高亮；
 * - 更新 `info` 面板；
 * - 执行换乘搜索计算。
 */
export function useTransferActions(params: TransferActionsParams) {
  const arrivalTimeState = shallowRef<ArrivalTimeCalculationState>({ busy: false, progress: 0, error: '', result: null });
  let arrivalController: AbortController | null = null;
  const cancelArrivalTime = (): void => {
    arrivalController?.abort();
    arrivalController = null;
    arrivalTimeState.value = { busy: false, progress: 0, error: '', result: null };
  };
  if (getCurrentScope()) onScopeDispose(cancelArrivalTime);
  const {
    coreService,
    inputTransferFromStation,
    inputTransferToStation,
    inputTransferStartTime,
    inputTransferCalcWidth,
    inputTransferTime,
    inputTransferCrossStationSpeedKmh,
    inputTransferCrossStationEnabled,
    inputTransferRouteIdMode,
    transferCalcTrainLevel,
    selectionPresentation,
    setInfo,
    setInfoText,
  } = params;

  /**
   * 功能：把换乘预览数据应用到地图实例。
   * 副作用：重置并更新地图高亮层。
   * @param {{
   *   stops: string[],
   *   paths: import('../../../core/index.ts').readonly (readonly RoutePathItem[])[],
   *   pathGroups: Array<{ paths: import('../../../core/index.ts').readonly (readonly RoutePathItem[])[], color?: string, zIndex?: number }>,
   *   stopColorMap: Record<string, string>,
   * }} preview
   * @returns {void}
   */
  const presentTransferPreview = (preview: TransferPreviewResult): void => {
    selectionPresentation.presentPath({
      stops: preview.stops, paths: preview.paths,
      showDirectionArrow: true,
      highlightGroups: preview.pathGroups, stopColorMap: preview.stopColorMap,
      stationConnections: preview.stationConnections,
    }, { reset: true });
  };

  /**
   * @param {TransferResultItem} transferInfo
   * @returns {void}
   */
  const transferTableMouseEnterHandler = (transferInfo: TransferResultItem): void => {
    const core = coreService.get();
    if (!core?.trains) return;

    debugLog('transferTableMouseEnterHandler', transferInfo);
    presentTransferPreview(buildTransferPreview({
      core,
      transferInfo,
    }));
  };

  const transferTableMouseLeaveHandler = (): void => {
    selectionPresentation.clearSelection();
  };

  /**
   * 功能：悬停中转时间轴中的单个车次号时，保留其它列车并扩展当前车次为完整路线。
   * 副作用：重置并更新地图高亮层。
   * @param {TransferResultItem} transferInfo
   * @param {{ trainId?: string } | undefined} transferTrainItem
   * @returns {void}
   */
  const transferTrainMouseEnterHandler = (
    transferInfo: TransferResultItem,
    transferTrainItem: { trainId?: string } | undefined
  ): void => {
    const core = coreService.get();
    if (!core?.trains) return;

    const preview = transferTrainItem
      ? buildExpandedTransferPreview({ core, transferInfo, transferTrainItem })
      : buildExpandedTransferPreview({ core, transferInfo });
    if (preview.paths.length === 0 || preview.stops.length === 0) return;
    presentTransferPreview(preview);
  };

  /**
   * 功能：离开中转时间轴中的单个车次号后，恢复整条中转方案的分段预览。
   * 副作用：更新地图高亮层。
   * @param {TransferResultItem} transferInfo
   * @returns {void}
   */
  const transferTrainMouseLeaveHandler = (transferInfo: TransferResultItem): void => {
    transferTableMouseEnterHandler(transferInfo);
  };

  /**
   * @returns {void}
   */
  const calcTransfer = (): void => {
    const core = coreService.get();
    if (!core?.trains) return;

    const result = buildTransferCalculationResult({
      core,
      fromStationInput: inputTransferFromStation.value,
      toStationInput: inputTransferToStation.value,
      startTimeInput: inputTransferStartTime.value,
      calcWidthInput: inputTransferCalcWidth.value,
      transferTimeInput: inputTransferTime.value,
      crossStationSpeedKmhInput: inputTransferCrossStationSpeedKmh.value,
      allowCrossStationTransfers: inputTransferCrossStationEnabled.value,
      routeIdModeInput: inputTransferRouteIdMode.value,
      trainFilter: transferCalcTrainLevel.value,
      formatDurationCompact,
    });
    if (result.errorText || !result.infoPayload) {
      setInfoText(result.errorText || '换乘参数不合法');
      return;
    }

    debugLog('calcTransfer end', result.resultWithTimeline);
    debugLog(result.infoPayload);
    setInfo(result.infoPayload);
  };

  const calcArrivalTime = async (): Promise<void> => {
    if (arrivalTimeState.value.busy) return;
    const core = coreService.get();
    if (!core?.trains) return;
    const input = buildTransferArrivalTimeRequest({
      core, fromStationInput: inputTransferFromStation.value, toStationInput: inputTransferToStation.value,
      transferTimeInput: inputTransferTime.value, crossStationSpeedKmhInput: inputTransferCrossStationSpeedKmh.value,
      allowCrossStationTransfers: inputTransferCrossStationEnabled.value, trainFilter: transferCalcTrainLevel.value,
    });
    if (!input.request) {
      arrivalTimeState.value = { busy: false, progress: 0, error: input.errorText || '换乘参数不合法', result: null };
      return;
    }
    const controller = new AbortController();
    arrivalController = controller;
    const timetable = core.trains;
    arrivalTimeState.value = { busy: true, progress: 0, error: '', result: null };
    try {
      // 先让按钮状态绘制，再按预算分批计算；不占用一个长任务或依赖后台标签页的 rAF。
      await new Promise<void>(resolve => setTimeout(resolve, 0));
      const ranges = await minimalTransferTimeAsync(core, input.request, {
        yieldControl: createCooperativeScheduler(controller.signal),
        includeJourneys: true,
        checkCancelled: () => {
          controller.signal.throwIfAborted();
          if (coreService.get() !== core || core.trains !== timetable) throw new Error('数据已更新，请重新计算');
        },
        onProgress: progress => { if (arrivalController === controller) arrivalTimeState.value = { ...arrivalTimeState.value, progress }; },
      });
      if (arrivalController !== controller) return;
      arrivalTimeState.value = ranges.length
        ? { busy: false, progress: 1, error: '', result: { fromStation: input.fromStation, toStation: input.toStation, ranges } }
        : { busy: false, progress: 1, error: '未找到符合当前车种与中转设置的乘车行程', result: null };
    } catch (error) {
      if (arrivalController !== controller || controller.signal.aborted) return;
      arrivalTimeState.value = { busy: false, progress: 0, error: error instanceof Error ? error.message : '到达时间计算失败，请重试', result: null };
    } finally {
      if (arrivalController === controller) arrivalController = null;
    }
  };

  const dismissArrivalTime = (): void => { arrivalTimeState.value = { ...arrivalTimeState.value, result: null }; };

  return {
    transferTableMouseEnterHandler,
    transferTableMouseLeaveHandler,
    transferTrainMouseEnterHandler,
    transferTrainMouseLeaveHandler,
    calcTransfer,
    calcArrivalTime,
    cancelArrivalTime,
    dismissArrivalTime,
    arrivalTimeState,
  };
}
