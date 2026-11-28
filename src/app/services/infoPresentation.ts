/** 历史恢复的应用展示适配；读取查询数据并更新地图，不写详情状态或历史。 */
import type { CoreRuntime } from '../../../core/index.ts';
import type { AppInfoPayload } from '../../presentation/infoTypes.ts';
import type { SelectionPresentation } from '../../presentation/selectionTypes.ts';
import {
  buildRailSearchResult,
  buildWaySearchResult,
} from '../../features/search/searchUseCases.ts';

interface InfoPresentationParams {
  coreService: { get: () => CoreRuntime | null };
  selectionPresentation: SelectionPresentation;
}

/**
 * 功能：创建详情恢复适配器；输入只读核心与统一展示能力，输出清理和恢复函数。
 * 副作用：返回函数绘制地图；路线/线路查询可能初始化核心的惰性索引。
 * 边界：核心未准备好时保留原载荷；地图缺失由展示能力忽略，没有路径选择时清理并刷新。
 */
export function createInfoPresentation({ coreService, selectionPresentation }: InfoPresentationParams) {
  const { clearSelection } = selectionPresentation;

  /** 功能：恢复载荷对应的地图状态并返回详情；保留点击坐标，不修改输入载荷。 */
  const restoreInfo = (payload: AppInfoPayload): AppInfoPayload => {
    const core = coreService.get();

    if (core && payload.mode === 'rail') {
      const result = buildRailSearchResult({ core, railName: payload.name });
      selectionPresentation.presentWays({ wayIds: result.railWayIds, labeledStops: result.railView.railStops, expandedNodes: result.expandedNodes });
      return {
        mode: 'rail', name: payload.name,
        stationProjection: result.railView.stationProjection,
        chains: result.railView.chains,
      };
    }
    if (core && payload.mode === 'way') {
      const result = buildWaySearchResult({ core, wayIds: [payload.id], selectedCoordinate: payload.selectedCoordinate ?? null });
      selectionPresentation.presentWays({ wayIds: result.highlightWayIds });
      return result.infoPayload ?? payload;
    }
    if (core && (payload.mode === 'route' || payload.mode === 'train')) {
      selectionPresentation.presentPath({
        stops: payload.stopsList, paths: payload.routePaths,
        showDirectionArrow: payload.showDirectionArrow,
        ...(payload.mode === 'train' ? { trainId: payload.trainId } : {}),
      }, { reset: true });
      return payload;
    }
    clearSelection();
    return payload;
  };
  return { clearSelection, restoreInfo };
}
