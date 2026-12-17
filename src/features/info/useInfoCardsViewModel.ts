import { computed } from 'vue';
import type {
  AppInfoPayload,
} from '../../presentation/infoTypes.ts';
import type { Coord2D, TrainFilterMap, TransferResultItem } from '../../../core/index.ts';
import type { StationDirectionFilterGroup, StationDirectionFilterKey, StationTableRow, StationTableSortField } from '../../presentation/stationTypes.ts';
import type { RailTimelineItem } from '../../presentation/railway.ts';
import type { MergedTimelineItem } from '../../presentation/route.ts';
import type { TemporaryRailgoComparison } from '../../presentation/temporaryRailgoComparison.ts';

type RefLike<T> = { readonly value: T };
type ViewModelCommand = void;

interface InfoCardsDateState {
  activeTrainDate?: RefLike<string | null>;
  defaultTrainDate?: RefLike<string | null>;
  showDatePicker?: RefLike<boolean>;
  datePickerAnchor?: RefLike<'search' | 'layer' | 'train'>;
  canStepTrainDatePrev?: RefLike<boolean>;
  canStepTrainDateNext?: RefLike<boolean>;
  toggleDatePicker?: (anchor?: 'search' | 'layer' | 'train') => void;
  selectTrainDate?: (date: string) => void | Promise<void>;
  stepTrainDate?: (deltaDays: number) => void | Promise<void>;
}

interface UseInfoCardsViewModelParams {
  highlightedTrainComparison?: RefLike<{ trainId: string; comparison: TemporaryRailgoComparison } | null>;
  dateState?: InfoCardsDateState;
  appShellState: {
    isMobile: RefLike<boolean>;
  };
  searchSession: {
    showSearchModal: RefLike<boolean>;
  };
  infoSession: {
    routeDetailLevel: RefLike<number>;
  };
  mapSelection: {
    mouseAt: RefLike<string | null>;
    panelHeight: RefLike<number>;
    isDragging: RefLike<boolean>;
    onTouchStart: (event: TouchEvent) => void;
  };
  historyState: {
    info: RefLike<AppInfoPayload>;
    hasInfoContent: RefLike<boolean>;
    canGoInfoBack: RefLike<boolean>;
    canGoInfoForward: RefLike<boolean>;
    clearInfo: () => void;
    goInfoBack: () => void;
    goInfoForward: () => void;
    setRouteDetailLevel: (level: 0 | 1 | 2) => void;
    rehighlightCurrentRoute: () => void;
  };
  searchActions: {
    railTimelineItems: RefLike<RailTimelineItem[]>;
    showStation: (stations: string[][]) => ViewModelCommand;
    showRail: (railName: string) => ViewModelCommand;
    showWays: (wayIds: number[], selectedCoordinate?: Coord2D | null) => ViewModelCommand;
    showTrain: (trainReference: string, zoom: boolean) => Promise<void>;
    trainTableMouseEnterHandler: (trainId: string) => void;
    trainTableMouseLeaveHandler: () => void;
    toggleSort: (field: StationTableSortField) => void;
    toggleStationFilter: (groupIndex: number, stationName: string) => void;
    toggleStationDirectionFilter: (directionKey: StationDirectionFilterKey, group?: StationDirectionFilterGroup) => void;
    toggleStationDirectionMode: () => void;
    getStationName: (nodeId: number) => string;
    getMergedTimeline: () => MergedTimelineItem[];
    stationTrainTypeFilters: RefLike<{ prefix: TrainFilterMap; level: TrainFilterMap }>;
    sortedTrainRows: RefLike<StationTableRow[]>;
    trainArrivalRangeStationIds: RefLike<string[]>;
    showTrainArrivalRange: () => void;
  };
  transferActions: {
    transferTableMouseEnterHandler: (transferInfo: TransferResultItem) => void;
    transferTableMouseLeaveHandler: () => void;
    transferTrainMouseEnterHandler: (
      transferInfo: TransferResultItem,
      transferTrainItem: { trainId?: string } | undefined
    ) => void;
    transferTrainMouseLeaveHandler: (transferInfo: TransferResultItem) => void;
  };
}

/**
 * 功能：把详情状态、历史导航和地图交互动作收口为单一展示模型。
 * 副作用：无。
 */
export function useInfoCardsViewModel(params: UseInfoCardsViewModelParams) {
  const {
    appShellState,
    searchSession,
    infoSession,
    mapSelection,
    historyState,
    searchActions,
    transferActions,
  } = params;

  return computed(() => ({
    isMobile: appShellState.isMobile.value,
    showSearchModal: searchSession.showSearchModal.value,
    info: historyState.info.value,
    temporaryRailgoComparison: historyState.info.value.mode === 'train'
      && historyState.info.value.trainId === params.highlightedTrainComparison?.value?.trainId
      ? params.highlightedTrainComparison?.value?.comparison ?? null : null,
    hasInfoContent: historyState.hasInfoContent.value,
    railTimelineItems: searchActions.railTimelineItems.value,
    canGoInfoBack: historyState.canGoInfoBack.value,
    canGoInfoForward: historyState.canGoInfoForward.value,
    mouseAt: mapSelection.mouseAt.value,
    panelHeight: mapSelection.panelHeight.value,
    isDragging: mapSelection.isDragging.value,
    routeDetailLevel: infoSession.routeDetailLevel.value,
    clearInfo: historyState.clearInfo,
    goInfoBack: historyState.goInfoBack,
    goInfoForward: historyState.goInfoForward,
    showStation: searchActions.showStation,
    showRail: searchActions.showRail,
    showWays: searchActions.showWays,
    showTrain: searchActions.showTrain,
    setRouteDetailLevel: historyState.setRouteDetailLevel,
    rehighlightCurrentRoute: historyState.rehighlightCurrentRoute,
    trainTableMouseEnterHandler: searchActions.trainTableMouseEnterHandler,
    trainTableMouseLeaveHandler: searchActions.trainTableMouseLeaveHandler,
    toggleSort: searchActions.toggleSort,
    toggleStationFilter: searchActions.toggleStationFilter,
    toggleStationDirectionFilter: searchActions.toggleStationDirectionFilter,
    toggleStationDirectionMode: searchActions.toggleStationDirectionMode,
    transferTableMouseEnterHandler: transferActions.transferTableMouseEnterHandler,
    transferTableMouseLeaveHandler: transferActions.transferTableMouseLeaveHandler,
    transferTrainMouseEnterHandler: transferActions.transferTrainMouseEnterHandler,
    transferTrainMouseLeaveHandler: transferActions.transferTrainMouseLeaveHandler,
    onTouchStart: mapSelection.onTouchStart,
    getStationName: searchActions.getStationName,
    getMergedTimeline: searchActions.getMergedTimeline,
    trainTypeFilters: searchActions.stationTrainTypeFilters.value,
    sortedTrainRows: searchActions.sortedTrainRows.value,
    trainArrivalRangeStationIds: searchActions.trainArrivalRangeStationIds.value,
    showTrainArrivalRange: searchActions.showTrainArrivalRange,
    activeTrainDate: params.dateState?.activeTrainDate?.value ?? null,
    defaultTrainDate: params.dateState?.defaultTrainDate?.value ?? null,
    isDatePickerOpen: Boolean(
      params.dateState?.showDatePicker?.value
      && params.dateState?.datePickerAnchor?.value === 'search',
    ),
    canStepTrainDatePrev: params.dateState?.canStepTrainDatePrev?.value ?? false,
    canStepTrainDateNext: params.dateState?.canStepTrainDateNext?.value ?? false,
    toggleDatePicker: params.dateState?.toggleDatePicker ?? (() => undefined),
    selectTrainDate: params.dateState?.selectTrainDate ?? (() => undefined),
    stepTrainDate: params.dateState?.stepTrainDate ?? (() => undefined),
  }));
}

export type InfoCardsViewModel = ReturnType<typeof useInfoCardsViewModel>['value'];
