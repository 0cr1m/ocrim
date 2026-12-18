import type { SearchExecutionResult } from './types.ts';
import type { TrainScheduleDisplayStop } from '../../presentation/routeTypes.ts';
import { computed, triggerRef } from 'vue';
import type { Ref } from 'vue';
import type { CoreRuntime } from '../../../core/index.ts';
import { collectTrainArrivalRangeStationIds, collectTrainArrivalRangeWayIds } from '../../../core/analysis.ts';
import { debugLog } from '../../shared/logger.ts';
import {
  buildStationTrainTypeFilters,
  buildNextSortState,
  sortTrainTableRows,
  getMatchedStationGroups,
  getStationDirectionFilterKey,
} from './search.viewmodels.ts';
import {
  isValidTrainReferenceInput,
} from './stationSearchInput.ts';
import {
  buildMergedTimelineItems,
  getStationNameLabel,
} from '../../presentation/route.ts';
import { buildRailTimelineItems } from '../../presentation/railway.ts';
import { formatDuration, formatDurationCompact } from '../../shared/formatters.ts';
import {
  buildRailSearchResult,
  buildRouteSearchResult,
  buildStationSearchResult,
  buildTrainPreviewSelection,
  buildTrainSearchResult,
  buildWaySearchResult,
  pickRandomTrainId,
} from './searchUseCases.ts';
import type {
  Coord2D,
  RoutePathItem,
  TrainFilterMap,
} from '../../../core/index.ts';
import type { AppInfoPayload } from '../../presentation/infoTypes.ts';
import type { RouteDisplayModes } from '../../presentation/routeTypes.ts';
import type { SelectionPresentation } from '../../presentation/selectionTypes.ts';
import type { MapPresentationPort } from '../../map/ports.ts';
import type {
  StationDirectionFilterGroup,
  StationDirectionFilterKey,
  StationFilterGroup,
  StationTableRow,
  StationTableSortField,
} from '../../presentation/stationTypes.ts';

type ReadServiceSlot<T> = { get: () => T | null };
type SearchErrorPresentation = 'info' | 'inline';

interface InfoRuntimeView {
  mode?: string;
  routePaths?: readonly (readonly RoutePathItem[])[];
  stopsList?: string[];
  showDirectionArrow?: boolean;
  trainTable?: Record<string, StationTableRow>;
  stationFilterGroups?: StationFilterGroup[];
  stationDirectionFilters?: Array<{ key: StationDirectionFilterKey; active: boolean }>;
  separateStationDirections?: boolean;
  stationArrivalDirectionFilters?: Array<{ key: StationDirectionFilterKey; active: boolean }>;
  stationDepartureDirectionFilters?: Array<{ key: StationDirectionFilterKey; active: boolean }>;
  sortBy?: StationTableSortField;
  sortDir?: 'asc' | 'desc';
  route?: RouteDisplayModes;
  schedule?: TrainScheduleDisplayStop[];
  chains?: string[][];
}

interface SearchTrainLayerRuntime {
  isVisible?: () => boolean;
  setHighlightedTrain: (trainId: string) => void;
  clearHighlightedTrain?: () => void;
  refreshCurrentFrame: () => void;
}

interface SearchActionsParams {
  isTrainsReady?: () => boolean;
  mapService: ReadServiceSlot<MapPresentationPort>;
  coreService: ReadServiceSlot<CoreRuntime>;
  trainLayerService: ReadServiceSlot<SearchTrainLayerRuntime>;
  info: Ref<InfoRuntimeView>;
  routeDetailLevel: Ref<number>;
  trainTableFliter: Ref<TrainFilterMap>;
  routeCalcLevel: Ref<string>;
  randomTrainFliter: Ref<TrainFilterMap>;
  selectionPresentation: SelectionPresentation;
  mouseAt: Ref<string | null>;
  setInfo: (payload: AppInfoPayload) => void;
  setInfoText: (text: string) => void;
}

/**
 * 功能：封装搜索域动作（车次/站点/路径/线路）并提供纯视图衍生状态。
 * 副作用：
 * - 读写地图实例高亮层与文本标注；
 * - 更新 `info` 面板状态；
 */
export function useSearchActions(params: SearchActionsParams) {
  const {
    mapService,
    coreService,
    trainLayerService,
    info,
    routeDetailLevel,
    trainTableFliter,
    routeCalcLevel,
    randomTrainFliter,
    selectionPresentation,
    mouseAt,
    setInfo,
    setInfoText,
  } = params;

  let trainQuerySeq = 0;

  /**
   * 功能：按调用场景决定把搜索错误写入详情面板，还是仅返回给搜索表单。
   * 副作用：`info` 模式会打开详情面板展示错误。
   * @param {string} errorText
   * @param {SearchErrorPresentation} presentation
   * @returns {SearchExecutionResult}
   */
  const reportSearchError = (
    errorText: string,
    presentation: SearchErrorPresentation
  ): SearchExecutionResult => {
    if (presentation === 'info') {
      setInfo({ mode: 'text', text: errorText });
    }
    return { status: 'error', errorText };
  };

  const hasServices = () => Boolean(
    coreService.get()
    && mapService.get(),
  );

  const stationTrainTypeFilters = computed(() => (
    buildStationTrainTypeFilters(info.value.trainTable, trainTableFliter.value)
  ));

  // 表格、到达范围和线路范围读取同一份筛选排序结果，避免每个消费者重新排序。
  const sortedTrainRows = computed(() => {
    const infoView = (info.value);
    let rows = sortTrainTableRows(
      infoView.trainTable,
      trainTableFliter.value,
      infoView.sortBy || 'leave',
      infoView.sortDir || 'asc',
    );
    const stationDirectionFilters = infoView.stationDirectionFilters;
    if (infoView.separateStationDirections) {
      const activeArrivals = new Set(infoView.stationArrivalDirectionFilters?.filter((option) => option.active).map((option) => option.key));
      const activeDepartures = new Set(infoView.stationDepartureDirectionFilters?.filter((option) => option.active).map((option) => option.key));
      rows = rows.filter((row) => {
        return activeArrivals.has(getStationDirectionFilterKey(row, 'arrival')!)
          && activeDepartures.has(getStationDirectionFilterKey(row, 'departure')!);
      });
    } else if (stationDirectionFilters?.length) {
      const activeDirectionKeys = new Set(
        stationDirectionFilters.filter((option) => option.active).map((option) => option.key),
      );
      rows = rows.filter((row) =>
        activeDirectionKeys.has(getStationDirectionFilterKey(row, 'combined')!)
      );
    }
    const stationFilterGroups = infoView.stationFilterGroups;
    if (!stationFilterGroups?.length) return rows;
    const activeStationIds = stationFilterGroups.map((group) => new Set(
      (group.options || []).filter((option) => option.active).map((option) => option.id),
    ));
    return rows.filter((row) => {
      const matchedStationGroups = getMatchedStationGroups(row);
      return activeStationIds.every((activeIds, index) => {
        if (activeIds.size === 0) return false;
        const groupMatches = matchedStationGroups[index] || [];
        return groupMatches.some((stationId) => activeIds.has(stationId));
      });
    });
  });

  const trainArrivalRangeStationIds = computed(() => {
    const infoView = info.value;
    if (infoView.mode !== 'table') return [];
    return collectTrainArrivalRangeStationIds(sortedTrainRows.value);
  });

  const trainArrivalRangeWayIds = computed(() => {
    const infoView = info.value;
    if (infoView.mode !== 'table') return [];
    return collectTrainArrivalRangeWayIds(sortedTrainRows.value);
  });

  /**
   * 功能：在不弱化其它地图图层的前提下，柔化显示当前车站查询覆盖的线路并标记后续停站。
   * 输入：无；范围跟随当前车次类型与车站筛选状态。
   * 输出：无。
   * 副作用：清空原有高亮，向柔化上下文层写入线路，并向主覆盖层写入浅色站点标记。
   */
  const showTrainArrivalRange = (): void => {
    const stationIds = trainArrivalRangeStationIds.value;
    const wayIds = trainArrivalRangeWayIds.value;
    const mapRuntime = mapService.get();
    if (!mapRuntime || stationIds.length === 0) return;

    mapRuntime.resetHighlight();
    wayIds.forEach((wayId) => {
      mapRuntime.highlightWay(wayId);
    });
    mapRuntime.softenHighlight();
    mapRuntime.highlightTrainArrivalRange(stationIds);
    mapRuntime.refresh();
  };

  const toggleSort = (field: StationTableSortField): void => {
    const nextSort = buildNextSortState(info.value.sortBy, info.value.sortDir, field);
    info.value.sortBy = nextSort.sortBy;
    info.value.sortDir = nextSort.sortDir;
    triggerRef(info);
  };

  const toggleStationFilter = (groupIndex: number, stationId: string): void => {
    const infoView = (info.value);
    const stationFilter = infoView.stationFilterGroups?.[groupIndex]?.options?.find((option) => option.id === stationId);
    if (!stationFilter) return;
    stationFilter.active = !stationFilter.active;
    triggerRef(info);
  };

  /**
   * 功能：切换综合、进站或出站组中的方向或始发/终到筛选项。
   * 输入：稳定方向键。
   * 输出：无。
   * 副作用：修改当前车站表格载荷并触发响应式刷新。
   */
  const toggleStationDirectionFilter = (
    directionKey: StationDirectionFilterKey,
    group: StationDirectionFilterGroup = 'combined',
  ): void => {
    const options = group === 'arrival' ? info.value.stationArrivalDirectionFilters
      : group === 'departure' ? info.value.stationDepartureDirectionFilters : info.value.stationDirectionFilters;
    const directionFilter = options?.find((option) => option.key === directionKey);
    if (!directionFilter) return;
    directionFilter.active = !directionFilter.active;
    triggerRef(info);
  };

  const toggleStationDirectionMode = (): void => {
    if (!info.value.stationArrivalDirectionFilters || !info.value.stationDepartureDirectionFilters) return;
    info.value.separateStationDirections = !info.value.separateStationDirections;
    triggerRef(info);
  };

  const getStationName = (nodeId: number): string => {
    const core = coreService.get();
    if (!core) return '';
    return getStationNameLabel(nodeId, core.rail.stationNodes, core.rail.stationsById);
  };

  const getMergedTimeline = () => {
    const infoView = (info.value);
    return buildMergedTimelineItems(
      infoView.route,
      routeDetailLevel.value,
      infoView.schedule,
    );
  };

  const railTimelineItems = computed(() => {
    if (info.value.mode !== 'rail') return [];
    const infoView = (info.value);
    return buildRailTimelineItems(infoView.chains);
  });

  const trainTableMouseEnterHandler = (trainId: string): void => {
    mouseAt.value = trainId;
    highlightIfexist(trainId);
  };

  const stationHoverMouseEnterHandler = (stationId: string): void => {
    const core = coreService.get();
    if (!core || !mapService.get()) return;
    if (!core.rail.stationsById.has(stationId)) return;
    mouseAt.value = stationId;
    selectionPresentation.presentPath(
      { paths: [], stops: [stationId], showDirectionArrow: false },
      { reset: true },
    );
  };

  const trainTableMouseLeaveHandler = () => {
    const mapRuntime = mapService.get();
    if (!mapRuntime) return;
    selectionPresentation.clearSelection();
    mouseAt.value = null;
  };

  /**
   * 功能：展示指定线路的站点链路与地图高亮。
   * 副作用：
   * - 清空并更新地图高亮层；
   * - 更新地图文字标注；
   * - 写入详情面板 `info`。
   * @param {string} railname
   * @returns {boolean} 是否已同步刷新地图；名称为空或服务未准备好时返回 false。
   */
  const showRail = (railname: string): boolean => {
    // 空名称是各个未命名路段的占位值，不能作为同一条线路一起查询。
    if (!railname.trim()) return false;
    const core = coreService.get();
    const mapRuntime = mapService.get();
    if (!core || !mapRuntime) return false;

    const result = buildRailSearchResult({
      core,
      railName: railname,
    });

    if (result.railView.degree3Stations.length) {
      console.warn(
        'showRail: station degree>=3 after contraction, continue with branched chains',
        railname,
        result.railView.degree3Stations,
      );
    }
    debugLog('rail adjacency', railname, result.railView.adjacencyList);
    debugLog('rail chains', railname, result.railView.chains);

    selectionPresentation.presentWays({ wayIds: result.railWayIds, labeledStops: result.railView.railStops, expandedNodes: result.expandedNodes });

    setInfo({
      mode: 'rail',
      name: railname,
      stationProjection: result.railView.stationProjection,
      chains: result.railView.chains,
    });
    return true;
  };

  /**
   * 功能：展示一个或多个路段的高亮与详情；单路段时可按点击坐标推算列车到点时刻。
   * 副作用：重置地图高亮、更新详情面板。
   * @param {number[]} wayIds
   * @param {import('../../../core/index.ts').Coord2D | null} [selectedCoordinate=null]
   * @returns {boolean} 是否已同步刷新地图；服务未准备好或路段列表为空时返回 false。
   */
  const showWays = (wayIds: number[], selectedCoordinate: Coord2D | null = null): boolean => {
    const core = coreService.get();
    const mapRuntime = mapService.get();
    if (!core || !mapRuntime) return false;

    const result = buildWaySearchResult({
      core,
      wayIds,
      selectedCoordinate,
    });
    if (result.highlightWayIds.length === 0) return false;

    selectionPresentation.presentWays({ wayIds: result.highlightWayIds });

    if (result.infoPayload) {
      setInfo(result.infoPayload);
    }
    return true;
  };

  const executeStationSearch = (
    stations: string[][],
    presentation: SearchErrorPresentation
  ): SearchExecutionResult => {
    const core = coreService.get();
    if (!core?.trains) {
      return reportSearchError('搜索服务尚未准备好，请稍后重试', presentation);
    }

    const result = buildStationSearchResult({
      core,
      stations,
    });
    if (result.errorText) {
      return reportSearchError(result.errorText, presentation);
    }
    if (!result.infoPayload) {
      return reportSearchError('未找到车站查询结果', presentation);
    }
    Object.values(trainTableFliter.value).forEach((value) => {
      value.active = true;
    });
    setInfo(result.infoPayload);
    return { status: 'success' };
  };

  const showStation = (stations: string[][]): void => {
    if (params.isTrainsReady?.() === false) {
      const core = coreService.get();
      const names = stations.flat().map(id => core?.rail.stationsById.get(id)?.name || id).join('、');
      setInfoText(`${names}：车次数据尚未就绪，请稍后查询`);
      return;
    }
    executeStationSearch(stations, 'info');
  };

  const searchStationInline = (stations: string[][]): SearchExecutionResult => {
    return executeStationSearch(stations, 'inline');
  };

  const highlightIfexist = (trainId: string): void => {
    const core = coreService.get();
    if (!core?.trains || !mapService.get()) return;
    const selection = buildTrainPreviewSelection({ core, trainReference: trainId });
    if (!selection) return;
    selectionPresentation.presentPathSelection(selection, { reset: true });
  };

  const showRouteCalc = (stops: string): void => {
    const mapRuntime = mapService.get();
    const core = coreService.get();
    if (!mapRuntime || !core || !hasServices()) return;

    mapRuntime.resetHighlight();
    const result = buildRouteSearchResult({
      core,
      stopsText: stops,
      routeCalcLevel: routeCalcLevel.value,
    });
    if (result.errorText || !result.infoPayload || !result.pathSelection) {
      debugLog(result.errorText || '没有找到路径');
      setInfo({ mode: 'text', text: result.errorText || '没有找到路径' });
      mapRuntime.refresh();
      return;
    }

    setInfo(result.infoPayload);
    routeDetailLevel.value = 1;
    selectionPresentation.presentPathSelection(result.pathSelection, { zoom: true });
  };

  /**
   * 功能：渲染单次车次查询结果（信息面板 + 地图高亮）。
   * 副作用：更新 `info` 与地图高亮层。
   * @param {string} trainReference
   * @param {boolean} zoom
   * @param {SearchErrorPresentation} presentation
   * @returns {SearchExecutionResult}
   */
  const renderTrainResult = (
    trainReference: string,
    zoom: boolean,
    presentation: SearchErrorPresentation
  ): SearchExecutionResult => {
    const core = coreService.get();
    const mapRuntime = mapService.get();
    const trainLayer = trainLayerService.get();
    if (!core || !mapRuntime) {
      debugLog('未获取到车次详细信息');
      return reportSearchError('未找到车次 ' + trainReference, presentation);
    }

    const result = buildTrainSearchResult({
      core,
      trainReference,
      trainTableFilter: trainTableFliter.value,
      formatDuration,
      formatDurationCompact,
    });
    if (result.choicesPayload) {
      mapRuntime.resetHighlight();
      if (trainLayer?.isVisible?.()) {
        trainLayer.clearHighlightedTrain?.();
        trainLayer.refreshCurrentFrame();
      }
      setInfo(result.choicesPayload);
      return { status: 'success' };
    }
    if (result.errorText || !result.infoPayload || !result.pathSelection || !result.train) {
      const errorText = result.errorText || ('未找到车次 ' + trainReference);
      debugLog(errorText);
      return reportSearchError(errorText, presentation);
    }

    mapRuntime.resetHighlight();
    setInfo(result.infoPayload);

    if (trainLayer?.isVisible?.()) {
      if (result.highlightedTrainId) {
        trainLayer.setHighlightedTrain(result.highlightedTrainId);
      } else {
        trainLayer.clearHighlightedTrain?.();
      }
    }

    selectionPresentation.presentPathSelection(result.pathSelection, { zoom });

    if (trainLayer?.isVisible?.()) {
      trainLayer.refreshCurrentFrame();
    }
    return { status: 'success' };
  };

  const executeTrainSearch = (
    trainReference: string,
    zoom: boolean,
    presentation: SearchErrorPresentation
  ): Promise<SearchExecutionResult> => {
    const mapRuntime = mapService.get();
    if (!mapRuntime || !hasServices()) {
      return Promise.resolve(
        presentation === 'inline'
          ? { status: 'error', errorText: '搜索服务尚未准备好，请稍后重试' }
          : { status: 'cancelled' },
      );
    }

    const requestId = ++trainQuerySeq;
    if (!isValidTrainReferenceInput(trainReference)) {
      debugLog('车次号不正确');
      return Promise.resolve(reportSearchError('车次号不正确', presentation));
    }

    // 保留微任务提交与请求取消语义；本地车次只在用例内解析一次。
    return Promise.resolve()
      .then(() => {
        if (requestId !== trainQuerySeq) return { status: 'cancelled' } as SearchExecutionResult;
        return renderTrainResult(trainReference, zoom, presentation);
      })
      .catch((error) => {
        if (requestId !== trainQuerySeq) return { status: 'cancelled' } as SearchExecutionResult;
        console.error('获取车次失败', error);
        return reportSearchError(`获取车次失败 ${trainReference}`, presentation);
      });
  };

  const showTrain = (trainReference: string, zoom: boolean): Promise<void> => {
    return executeTrainSearch(trainReference, zoom, 'info').then(() => undefined);
  };

  const searchTrainInline = (trainReference: string, zoom: boolean): Promise<SearchExecutionResult> => {
    return executeTrainSearch(trainReference, zoom, 'inline');
  };

  const showRandomTrain = () => {
    if (params.isTrainsReady?.() === false) return Promise.resolve();
    const core = coreService.get();
    if (!core?.trains) return Promise.resolve();
    const trainId = pickRandomTrainId({
      core,
      filterMap: randomTrainFliter.value,
    });
    if (!trainId) {
      setInfoText('未找到可用车次');
      return Promise.resolve();
    }
    return showTrain(trainId, true);
  };

  return {
    stationTrainTypeFilters,
    sortedTrainRows,
    trainArrivalRangeStationIds,
    showTrainArrivalRange,
    toggleSort,
    toggleStationFilter,
    toggleStationDirectionFilter,
    toggleStationDirectionMode,
    getStationName,
    getMergedTimeline,
    railTimelineItems,
    trainTableMouseEnterHandler,
    stationHoverMouseEnterHandler,
    trainTableMouseLeaveHandler,
    showRail,
    showWays,
    showStation,
    searchStationInline,
    showRouteCalc,
    showTrain,
    searchTrainInline,
    showRandomTrain,
  };
}
