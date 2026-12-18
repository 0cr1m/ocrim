import type { TrainFilterMap, TrainsCore, TransferRouteIdMode } from '../../../core/index.ts';
import { computed } from 'vue';
import { TRAIN_SERVICE_FILTER_GROUPS, type TrainServiceFilterGroup } from '../../presentation/trainService.ts';
import type { SearchPanelActions } from './useSearchPanelModel.ts';
import type { ArrivalTimeCalculationState } from '../transfer/arrivalTimeChart.ts';
import type {
  UnifiedSearchSuggestion,
} from './searchSuggestions.ts';

type RefLike<T> = { readonly value: T };

/**
 * 功能：识别输入法仍在处理的按键，兼容仅设置 keyCode 229 的浏览器。
 * 输入：键盘事件的组合输入标记。输出：是否应保留给输入法处理。
 * 副作用与边界：无；普通键盘输入不受影响。
 */
export function isSearchCompositionEvent(event: Pick<KeyboardEvent, 'isComposing' | 'keyCode'>): boolean {
  return event.isComposing || event.keyCode === 229;
}

interface SearchOverlayDateState {
  activeTrainDate?: RefLike<string | null>;
  defaultTrainDate?: RefLike<string | null>;
  availableTrainDates?: RefLike<readonly string[]>;
  showDatePicker?: RefLike<boolean>;
  datePickerAnchor?: RefLike<'search' | 'layer' | 'train'>;
  canStepTrainDatePrev?: RefLike<boolean>;
  canStepTrainDateNext?: RefLike<boolean>;
  toggleDatePicker?: (anchor?: 'search' | 'layer' | 'train') => void;
  stepTrainDate?: (deltaDays: number) => void | Promise<void>;
}

interface SearchOverlayViewModelParams {
  trainsReady?: RefLike<boolean>;
  statisticsTrains?: RefLike<TrainsCore | null>;
  trainServiceFilterGroups?: RefLike<readonly TrainServiceFilterGroup[]>;
  dateState?: SearchOverlayDateState;
  searchSession: {
    showSearchModal: RefLike<boolean>;
    searchTab: RefLike<string>;
    inputUnifiedSearch: RefLike<string>;
    unifiedSearchError: RefLike<string>;
    randomTrainFliter: RefLike<TrainFilterMap>;
    inputRoute: RefLike<string>;
    routeCalcLevel: RefLike<string>;
    inputTransferFromStation: RefLike<string>;
    inputTransferToStation: RefLike<string>;
    inputTransferStartTime: RefLike<number | string>;
    transferCalcTrainLevel: RefLike<TrainFilterMap>;
    inputTransferCalcWidth: RefLike<number | string>;
    inputTransferTime: RefLike<number | string>;
    inputTransferCrossStationSpeedKmh: RefLike<number | string>;
    inputTransferCrossStationEnabled: RefLike<boolean>;
    inputTransferRouteIdMode: RefLike<TransferRouteIdMode>;
  };
  unifiedSearchSuggestions?: RefLike<UnifiedSearchSuggestion[]>;
  routeSearchSuggestions?: RefLike<UnifiedSearchSuggestion[]>;
  transferFromSuggestions?: RefLike<UnifiedSearchSuggestion[]>;
  transferToSuggestions?: RefLike<UnifiedSearchSuggestion[]>;
  actions: SearchPanelActions;
  arrivalTimeState?: RefLike<ArrivalTimeCalculationState>;
}

/**
 * 功能：把搜索会话状态与搜索面板动作收口为单一展示模型。
 * 副作用：无。
 */
export function useSearchOverlayViewModel(params: SearchOverlayViewModelParams) {
  const {
    searchSession,
    unifiedSearchSuggestions,
    actions,
  } = params;

  return computed(() => ({
    trainsReady: params.trainsReady?.value ?? true,
    statisticsTrains: params.statisticsTrains?.value ?? null,
    trainServiceFilterGroups: params.trainServiceFilterGroups?.value ?? TRAIN_SERVICE_FILTER_GROUPS,
    activeTrainDate: params.dateState?.activeTrainDate?.value ?? null,
    defaultTrainDate: params.dateState?.defaultTrainDate?.value ?? null,
    availableTrainDates: params.dateState?.availableTrainDates?.value ?? [],
    showDatePicker: params.dateState?.showDatePicker?.value ?? false,
    datePickerAnchor: params.dateState?.datePickerAnchor?.value ?? 'search',
    canStepTrainDatePrev: params.dateState?.canStepTrainDatePrev?.value ?? false,
    canStepTrainDateNext: params.dateState?.canStepTrainDateNext?.value ?? false,
    toggleDatePicker: params.dateState?.toggleDatePicker ?? (() => undefined),
    stepTrainDate: params.dateState?.stepTrainDate ?? (() => undefined),
    arrivalTimeBusy: params.arrivalTimeState?.value.busy ?? false,
    arrivalTimeProgress: params.arrivalTimeState?.value.progress ?? 0,
    arrivalTimeError: params.arrivalTimeState?.value.error ?? '',
    showSearchModal: searchSession.showSearchModal.value,
    searchTab: searchSession.searchTab.value,
    inputUnifiedSearch: searchSession.inputUnifiedSearch.value,
    unifiedSearchError: searchSession.unifiedSearchError.value,
    unifiedSearchSuggestions: unifiedSearchSuggestions?.value || [],
    routeSearchSuggestions: params.routeSearchSuggestions?.value || [],
    transferFromSuggestions: params.transferFromSuggestions?.value || [],
    transferToSuggestions: params.transferToSuggestions?.value || [],
    randomTrainFliter: searchSession.randomTrainFliter.value,
    inputRoute: searchSession.inputRoute.value,
    routeCalcLevel: searchSession.routeCalcLevel.value,
    inputTransferFromStation: searchSession.inputTransferFromStation.value,
    inputTransferToStation: searchSession.inputTransferToStation.value,
    inputTransferStartTime: searchSession.inputTransferStartTime.value,
    transferCalcTrainLevel: searchSession.transferCalcTrainLevel.value,
    inputTransferCalcWidth: searchSession.inputTransferCalcWidth.value,
    inputTransferTime: searchSession.inputTransferTime.value,
    inputTransferCrossStationSpeedKmh: searchSession.inputTransferCrossStationSpeedKmh.value,
    inputTransferCrossStationEnabled: searchSession.inputTransferCrossStationEnabled.value,
    inputTransferRouteIdMode: searchSession.inputTransferRouteIdMode.value,
    ...actions,
  }));
}

export type SearchOverlayViewModel = ReturnType<typeof useSearchOverlayViewModel>['value'];
