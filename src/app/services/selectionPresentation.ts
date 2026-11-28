/** 统一地图展示适配：查询、换乘和历史只提交展示数据，不更新详情或历史。 */
import type { CoreRuntime } from '../../../core/index.ts';
import { buildDisplayPathSelection } from '../../presentation/route.ts';
import type { SelectionPresentation } from '../../presentation/selectionTypes.ts';
import type { FocusHighlightOptions, MapPresentationPort } from '../../map/ports.ts';
import { debugLog } from '../../shared/logger.ts';
import { withTemporaryRailgoSelection } from '../../presentation/temporaryRailgoGeometry.ts';
import type { TemporaryRailgoComparison } from '../../presentation/temporaryRailgoComparison.ts';

interface SelectionPresentationParams {
  coreService: { get: () => CoreRuntime | null };
  mapService: { get: () => MapPresentationPort | null };
  getFocusOptions?: () => FocusHighlightOptions;
  onTrainComparison?: (trainId: string | null, comparison: TemporaryRailgoComparison | null) => void;
}

/**
 * 功能：建立独立展示入口；输入只读服务与布局 getter，输出展示能力。
 * 副作用：返回的动作更新地图，不写详情或历史；服务未准备好时返回 false。
 */
export function createSelectionPresentation({ coreService, mapService, getFocusOptions = () => ({ isMobile: false }), onTrainComparison }: SelectionPresentationParams): SelectionPresentation {
  /** 功能：应用已计算选择；可选重置和缩放，保留箭头、线路、标注、刷新顺序。 */
  const presentPathSelection: SelectionPresentation['presentPathSelection'] = (selection, options = {}) => {
    const map = mapService.get();
    const core = coreService.get();
    if (!core || !map) return false;
    selection.missingStops.forEach((stop) => debugLog((/^\d+$/.test(stop) ? '未找到节点: ' : '未找到车站: ') + stop));
    if (options.reset) map.resetHighlight();
    // TEMP_RAILGO_GEOMETRY：只在真正显示高亮时计算，不写查询载荷、历史或车次缓存。
    const train = selection.trainId ? core.trains?.trainsMap.get(selection.trainId) : null;
    const displaySelection = train ? withTemporaryRailgoSelection(selection, train, core.rail.waysMap) : selection;
    map.presentSelection(displaySelection, options.zoom ? { focus: getFocusOptions() } : {});
    onTrainComparison?.(train?.id ?? null, displaySelection.temporaryRailgoComparison ?? null);
    return true;
  };

  /** 功能：由普通路径请求生成选择后展示；输入不变，服务缺失时忽略。 */
  const presentPath: SelectionPresentation['presentPath'] = (request, options) => {
    const core = coreService.get();
    if (!core || !mapService.get()) return false;
    return presentPathSelection({ ...buildDisplayPathSelection({ core, ...request }), ...(request.trainId ? { trainId: request.trainId } : {}) }, options);
  };

  /** 功能：重置并展示线路 ID 与可选站点标注；空 ID 也清除旧选择。 */
  const presentWays: SelectionPresentation['presentWays'] = ({ wayIds, labeledStops = [], expandedNodes = [] }) => {
    const map = mapService.get();
    if (!map) return false;
    map.resetHighlight();
    onTrainComparison?.(null, null);
    wayIds.forEach((id) => map.highlightWay(id));
    map.refresh();
    if (labeledStops.length > 0) map.placeTexts(labeledStops, expandedNodes);
    return true;
  };

  /** 功能：清理选择并刷新；没有地图时忽略，不触及详情状态。 */
  const clearSelection = (): void => {
    const map = mapService.get();
    map?.resetHighlight();
    map?.refresh();
    onTrainComparison?.(null, null);
  };
  return { presentPath, presentPathSelection, presentWays, clearSelection };
}
