/** 历史恢复的应用展示适配；读取查询数据并更新地图，不写详情状态或历史。 */
import type { CoreRuntime } from '../../../core/index.ts';
import type { AppInfoPayload } from '../../presentation/infoTypes.ts';
import type { SelectionPresentation } from '../../presentation/selectionTypes.ts';
import {
  buildRailSearchResult,
  buildWaySearchResult,
} from '../../features/search/searchUseCases.ts';

export interface InfoPresentationTrainLayerRuntime {
  isVisible?: () => boolean;
  setHighlightedTrain: (trainId: string) => void;
  clearHighlightedTrain?: () => void;
  refreshCurrentFrame: () => void;
}

interface InfoPresentationParams {
  coreService: { get: () => CoreRuntime | null };
  selectionPresentation: SelectionPresentation;
  trainLayerService?: { get: () => InfoPresentationTrainLayerRuntime | null };
}

/**
 * 功能：创建详情恢复适配器；输入只读核心、统一展示能力与可选实时列车图层，输出清理和恢复函数。
 * 副作用：返回函数绘制地图并同步列车图层高亮过滤；路线/线路查询可能初始化核心的惰性索引。
 * 边界：核心未准备好时保留原载荷；地图缺失由展示能力忽略，没有路径选择时清理并刷新。
 */
export function createInfoPresentation({
  coreService,
  selectionPresentation,
  trainLayerService,
}: InfoPresentationParams) {
  const syncHighlightedTrain = (core: CoreRuntime | null, trainId: string | null): void => {
    const trainLayer = trainLayerService?.get();
    if (!trainLayer?.isVisible?.()) return;
    if (trainId && core?.trains?.trainsMap.has(trainId)) {
      trainLayer.setHighlightedTrain(trainId);
    } else {
      trainLayer.clearHighlightedTrain?.();
    }
    trainLayer.refreshCurrentFrame();
  };

  const clearSelection = (): void => {
    selectionPresentation.clearSelection();
    syncHighlightedTrain(coreService.get(), null);
  };

  /** 功能：恢复载荷对应的地图状态并返回详情；保留点击坐标，不修改输入载荷。 */
  const restoreInfo = (payload: AppInfoPayload): AppInfoPayload => {
    const core = coreService.get();

    if (core && payload.mode === 'rail') {
      const result = buildRailSearchResult({ core, railName: payload.name });
      selectionPresentation.presentWays({ wayIds: result.railWayIds, labeledStops: result.railView.railStops, expandedNodes: result.expandedNodes });
      syncHighlightedTrain(core, null);
      return {
        mode: 'rail', name: payload.name,
        stationProjection: result.railView.stationProjection,
        chains: result.railView.chains,
      };
    }
    if (core && payload.mode === 'way') {
      const result = buildWaySearchResult({ core, wayIds: [payload.id], selectedCoordinate: payload.selectedCoordinate ?? null });
      selectionPresentation.presentWays({ wayIds: result.highlightWayIds });
      syncHighlightedTrain(core, null);
      return result.infoPayload ?? payload;
    }
    if (core && (payload.mode === 'route' || payload.mode === 'train')) {
      selectionPresentation.presentPath({
        stops: payload.stopsList, paths: payload.routePaths,
        showDirectionArrow: payload.showDirectionArrow,
        ...(payload.mode === 'train' ? { trainId: payload.trainId } : {}),
      }, { reset: true });
      syncHighlightedTrain(core, payload.mode === 'train' ? payload.trainId : null);
      return payload;
    }
    clearSelection();
    return payload;
  };
  return { clearSelection, restoreInfo };
}
