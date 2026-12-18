import type { TransferRouteIdMode } from '../../../core/index.ts';
import {
  toggleTrainServiceFilterKey,
  type TrainServiceFilterGroup,
} from '../../presentation/trainService.ts';
import {
  classifyUnifiedSearchInput,
} from './stationSearchInput.ts';
import type { SearchExecutionResult } from './types.ts';

type RefLike<T> = { value: T };
type TrainFilterMap = Record<string, { active?: boolean }>;
type SearchCommand = void;
type MaybeAsyncCommand = void | Promise<void>;

interface SearchPanelModelParams {
  isTrainsReady?: () => boolean;
  getTrainServiceFilterGroups?: () => readonly TrainServiceFilterGroup[];
  searchSession: {
    showSearchModal: RefLike<boolean>;
    searchTab: RefLike<string>;
    inputUnifiedSearch: RefLike<string>;
    unifiedSearchError: RefLike<string>;
    inputRoute: RefLike<string>;
    randomTrainFliter: RefLike<TrainFilterMap>;
    routeCalcLevel: RefLike<string>;
    inputTransferFromStation: RefLike<string>;
    inputTransferToStation: RefLike<string>;
    inputTransferStartTime: RefLike<number>;
    inputTransferCalcWidth: RefLike<number | string>;
    inputTransferTime: RefLike<number | string>;
    inputTransferCrossStationSpeedKmh: RefLike<number | string>;
    inputTransferCrossStationEnabled: RefLike<boolean>;
    inputTransferRouteIdMode: RefLike<TransferRouteIdMode>;
    transferCalcTrainLevel: RefLike<TrainFilterMap>;
    unifiedSearchInputRef: RefLike<HTMLInputElement | null>;
    openSearchModal: (initialTab?: string) => Promise<void>;
    closeSearchModal: () => void;
  };
  disableSearchModalRestore: () => void;
  rememberSearchPanelBeforeInfoTransition: () => void;
  closeSearchModalForInfoTransition: () => void;
  searchTrainInline: (trainReference: string, focusInfoPanel: boolean) => Promise<SearchExecutionResult>;
  searchStationInline: (stations: string[][]) => SearchExecutionResult;
  showRouteCalc: (input: string) => SearchCommand;
  showRandomTrain: () => MaybeAsyncCommand;
  calcTransfer: () => SearchCommand;
  showStatisticsTrain?: (trainId: string) => MaybeAsyncCommand;
  showStatisticsStation?: (stationId: string) => SearchCommand;
  hoverStatisticsTrain?: (trainId: string) => void;
  hoverStatisticsStation?: (stationId: string) => void;
  clearStatisticsHover?: () => void;
  calcArrivalTime?: () => Promise<void>;
  cancelArrivalTime?: () => void;
}

/**
 * 功能：为 `ref` 生成简单的赋值 setter，收拢搜索面板的样板代码。
 * 副作用：修改目标 `ref` 的当前值。
 * @template T
 * @param {{ value: T }} target
 * @returns {(value: T) => void}
 */
const createRefSetter = <T>(target: RefLike<T>) => (value: T) => {
  target.value = value;
};

/**
 * 功能：为三级车次筛选集合生成联动切换函数。
 * 副作用：原地切换目标筛选项及其联动的上下级 `active` 状态。
 */
const createHierarchicalFilterToggle = (
  target: RefLike<TrainFilterMap>,
  getGroups?: () => readonly TrainServiceFilterGroup[],
) => (key: string) => {
  toggleTrainServiceFilterKey(target.value, key, getGroups?.());
};

/**
 * 功能：构建搜索面板所需的显式动作集合。
 * 副作用：会在触发查询时修改搜索面板与信息面板状态。
 * @param {{
 *   searchSession: {
 *     showSearchModal: { value: boolean },
 *     searchTab: { value: string },
 *     inputUnifiedSearch: { value: string },
 *     inputRoute: { value: string },
 *     randomTrainFliter: { value: Record<string, { active?: boolean }> },
 *     routeCalcLevel: { value: string },
 *     inputTransferFromStation: { value: string },
 *     inputTransferToStation: { value: string },
 *     inputTransferStartTime: { value: number },
 *     inputTransferCalcWidth: { value: number },
 *     inputTransferTime: { value: number },
 *     inputTransferCrossStationSpeedKmh: { value: number },
 *     inputTransferCrossStationEnabled: { value: boolean },
 *     inputTransferRouteIdMode: { value: TransferRouteIdMode },
 *     transferCalcTrainLevel: { value: Record<string, { active?: boolean }> },
 *     unifiedSearchInputRef: { value: HTMLInputElement | null },
 *     openSearchModal: (initialTab?: string) => Promise<void>,
 *     closeSearchModal: () => void,
 *   },
 *   disableSearchModalRestore: () => void,
 *   rememberSearchPanelBeforeInfoTransition: () => void,
 *   closeSearchModalForInfoTransition: () => void,
 *   showRouteCalc: (input: string) => void,
 *   showRandomTrain: () => void,
 *   calcTransfer: () => void,
 * }} params
 */
export function useSearchPanelModel(params: SearchPanelModelParams) {
  const {
    searchSession,
    disableSearchModalRestore,
    rememberSearchPanelBeforeInfoTransition,
    closeSearchModalForInfoTransition,
    searchTrainInline,
    searchStationInline,
    showRouteCalc,
    showRandomTrain,
    calcTransfer,
  } = params;
  const {
    showSearchModal,
    searchTab,
    inputUnifiedSearch,
    unifiedSearchError,
    inputRoute,
    randomTrainFliter,
    routeCalcLevel,
    inputTransferFromStation,
    inputTransferToStation,
    inputTransferStartTime,
    inputTransferCalcWidth,
    inputTransferTime,
    inputTransferCrossStationSpeedKmh,
    inputTransferCrossStationEnabled,
    inputTransferRouteIdMode,
    transferCalcTrainLevel,
    unifiedSearchInputRef,
    openSearchModal,
    closeSearchModal,
  } = searchSession;

  const bindUnifiedSearchInputRef = (el: HTMLInputElement | null) => {
    unifiedSearchInputRef.value = el;
  };

  const handleOpenSearchModal = async (initialTab = 'search'): Promise<void> => {
    disableSearchModalRestore();
    await openSearchModal(initialTab);
  };

  const handleCloseSearchModal = () => {
    disableSearchModalRestore();
    closeSearchModal();
  };

  const setSearchTab = createRefSetter(searchTab);
  const setInputUnifiedSearch = (value: string) => {
    inputUnifiedSearch.value = value;
    unifiedSearchError.value = '';
  };
  const setInputRoute = createRefSetter(inputRoute);
  const setRouteCalcLevel = createRefSetter(routeCalcLevel);
  const setInputTransferFromStation = createRefSetter(inputTransferFromStation);
  const setInputTransferToStation = createRefSetter(inputTransferToStation);
  const setInputTransferStartTime = createRefSetter(inputTransferStartTime);
  const setInputTransferCalcWidth = createRefSetter(inputTransferCalcWidth);
  const setInputTransferTime = createRefSetter(inputTransferTime);
  const setInputTransferCrossStationSpeedKmh = createRefSetter(inputTransferCrossStationSpeedKmh);
  const setInputTransferCrossStationEnabled = createRefSetter(inputTransferCrossStationEnabled);
  const setInputTransferRouteIdMode = createRefSetter(inputTransferRouteIdMode);
  const toggleRandomTrainFilterKey = createHierarchicalFilterToggle(
    randomTrainFliter,
    params.getTrainServiceFilterGroups,
  );
  const toggleTransferCalcTrainFilterKey = createHierarchicalFilterToggle(
    transferCalcTrainLevel,
    params.getTrainServiceFilterGroups,
  );

  const fillUnifiedSearchInput = (value: string) => {
    setInputUnifiedSearch(value);
    unifiedSearchInputRef.value?.focus();
  };

  const handleUnifiedSearch = async (selectedTrainId?: string): Promise<void> => {
    if (params.isTrainsReady?.() === false) return;
    const submittedInput = inputUnifiedSearch.value;
    const action = selectedTrainId
      ? { kind: 'train' as const, trainReference: selectedTrainId }
      : classifyUnifiedSearchInput(submittedInput);
    if (action.kind === 'empty') return;
    unifiedSearchError.value = '';

    const result = action.kind === 'train'
      ? await searchTrainInline(action.trainReference, true)
      : searchStationInline(action.stations);

    if (result.status === 'cancelled') return;
    if (result.status === 'error') {
      if (inputUnifiedSearch.value === submittedInput) {
        unifiedSearchError.value = result.errorText;
        unifiedSearchInputRef.value?.focus();
      }
      return;
    }

    if (inputUnifiedSearch.value === submittedInput) {
      inputUnifiedSearch.value = '';
    }
    closeSearchModalForInfoTransition();
  };

  const showRouteByInput = () => {
    rememberSearchPanelBeforeInfoTransition();
    showRouteCalc(inputRoute.value);
    closeSearchModalForInfoTransition();
  };

  const calcTransferAndClose = () => {
    if (params.isTrainsReady?.() === false) return;
    rememberSearchPanelBeforeInfoTransition();
    calcTransfer();
    closeSearchModalForInfoTransition();
  };

  const handleShowRandomTrain = () => {
    if (params.isTrainsReady?.() === false) return;
    rememberSearchPanelBeforeInfoTransition();
    const result = showRandomTrain();
    if (showSearchModal.value) {
      closeSearchModalForInfoTransition();
    }
    return result;
  };

  const selectStatisticsTrain = (trainId: string) => {
    if (params.isTrainsReady?.() === false) return;
    rememberSearchPanelBeforeInfoTransition();
    const result = params.showStatisticsTrain?.(trainId);
    if (showSearchModal.value) {
      closeSearchModalForInfoTransition();
    }
    return result;
  };

  const selectStatisticsStation = (stationId: string) => {
    if (params.isTrainsReady?.() === false) return;
    rememberSearchPanelBeforeInfoTransition();
    params.showStatisticsStation?.(stationId);
    if (showSearchModal.value) {
      closeSearchModalForInfoTransition();
    }
  };

  const hoverStatisticsTrain = (trainId: string) => {
    if (params.isTrainsReady?.() === false) return;
    params.hoverStatisticsTrain?.(trainId);
  };

  const hoverStatisticsStation = (stationId: string) => {
    if (params.isTrainsReady?.() === false) return;
    params.hoverStatisticsStation?.(stationId);
  };

  const clearStatisticsHover = () => {
    params.clearStatisticsHover?.();
  };

  return {
    openSearchModal: handleOpenSearchModal,
    closeSearchModal: handleCloseSearchModal,
    showRandomTrain: handleShowRandomTrain,
    selectStatisticsTrain,
    selectStatisticsStation,
    hoverStatisticsTrain,
    hoverStatisticsStation,
    clearStatisticsHover,
    handleUnifiedSearch,
    fillUnifiedSearchInput,
    showRouteByInput,
    calcTransferAndClose,
    calcArrivalTime: () => { if (params.isTrainsReady?.() !== false) return params.calcArrivalTime?.(); },
    cancelArrivalTime: () => params.cancelArrivalTime?.(),
    setSearchTab,
    setInputUnifiedSearch,
    setInputRoute,
    setRouteCalcLevel,
    setInputTransferFromStation,
    setInputTransferToStation,
    setInputTransferStartTime,
    setInputTransferCalcWidth,
    setInputTransferTime,
    setInputTransferCrossStationSpeedKmh,
    setInputTransferCrossStationEnabled,
    setInputTransferRouteIdMode,
    toggleRandomTrainFilterKey,
    toggleTransferCalcTrainFilterKey,
    bindUnifiedSearchInputRef,
  };
}

export type SearchPanelActions = ReturnType<typeof useSearchPanelModel>;
