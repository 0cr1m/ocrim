/** 搜索会话拥有表单状态与快照，不依赖详情历史或地图。 */
import { ref, nextTick } from 'vue';
import type { TransferRouteIdMode } from '../../../core/index.ts';
import { createNetworkTrainTypeFilterPreset } from './filterPresets.ts';

export interface SearchSnapshot {
  searchTab: string;
  inputUnifiedSearch: string;
  inputRoute: string;
  routeCalcLevel: string;
  inputTransferFromStation: string;
  inputTransferToStation: string;
  inputTransferStartTime: number;
  inputTransferCalcWidth: number | string;
  inputTransferTime: number | string;
  inputTransferCrossStationSpeedKmh: number | string;
  inputTransferCrossStationEnabled: boolean;
  inputTransferRouteIdMode: TransferRouteIdMode;
}

/** 功能：创建独立搜索会话；输出表单引用、面板动作和快照操作，无启动副作用。 */
export function useSearchSession() {
  const inputRoute = ref('');
  const showSearchModal = ref(false);
  const unifiedSearchInputRef = ref<HTMLInputElement | null>(null);
  const inputUnifiedSearch = ref('');
  const unifiedSearchError = ref('');
  const searchTab = ref('search');

  /** 功能：显示指定搜索页签并在 DOM 更新后聚焦；副作用为修改本会话状态。 */
  const openSearchModal = async (initialTab = 'search'): Promise<void> => {
    searchTab.value = initialTab;
    showSearchModal.value = true;
    await nextTick();
    if (initialTab === 'search') {
      unifiedSearchInputRef.value?.focus();
    }
  };

  /** 功能：关闭搜索面板；保留草稿，副作用为修改可见状态。 */
  const closeSearchModal = (): void => {
    showSearchModal.value = false;
  };

  const routeCalcLevel = ref('DC');

  const randomTrainFliter = ref(createNetworkTrainTypeFilterPreset());
  const transferCalcTrainLevel = ref(createNetworkTrainTypeFilterPreset());

  const inputTransferFromStation = ref('');
  const inputTransferToStation = ref('');
  const inputTransferStartTime = ref(8 * 60);
  const inputTransferCalcWidth = ref<number | string>(3);
  const inputTransferTime = ref<number | string>(15);
  const inputTransferCrossStationSpeedKmh = ref<number | string>(30);
  const inputTransferCrossStationEnabled = ref(true);
  const inputTransferRouteIdMode = ref<TransferRouteIdMode>('city');

  /** 功能：捕获当前表单草稿；返回独立的普通值快照，无副作用。 */
  const captureSnapshot = (): SearchSnapshot => ({
    searchTab: searchTab.value,
    inputUnifiedSearch: inputUnifiedSearch.value,
    inputRoute: inputRoute.value,
    routeCalcLevel: routeCalcLevel.value,
    inputTransferFromStation: inputTransferFromStation.value,
    inputTransferToStation: inputTransferToStation.value,
    inputTransferStartTime: inputTransferStartTime.value,
    inputTransferCalcWidth: inputTransferCalcWidth.value,
    inputTransferTime: inputTransferTime.value,
    inputTransferCrossStationSpeedKmh: inputTransferCrossStationSpeedKmh.value,
    inputTransferCrossStationEnabled: inputTransferCrossStationEnabled.value,
    inputTransferRouteIdMode: inputTransferRouteIdMode.value,
  });

  /** 功能：恢复表单草稿；修改本会话字段并清空上一轮错误，不改变面板可见状态。 */
  const restoreSnapshot = (snapshot: SearchSnapshot): void => {
    searchTab.value = snapshot.searchTab;
    inputUnifiedSearch.value = snapshot.inputUnifiedSearch;
    inputRoute.value = snapshot.inputRoute;
    routeCalcLevel.value = snapshot.routeCalcLevel;
    inputTransferFromStation.value = snapshot.inputTransferFromStation;
    inputTransferToStation.value = snapshot.inputTransferToStation;
    inputTransferStartTime.value = snapshot.inputTransferStartTime;
    inputTransferCalcWidth.value = snapshot.inputTransferCalcWidth;
    inputTransferTime.value = snapshot.inputTransferTime;
    inputTransferCrossStationSpeedKmh.value = snapshot.inputTransferCrossStationSpeedKmh;
    inputTransferCrossStationEnabled.value = snapshot.inputTransferCrossStationEnabled;
    inputTransferRouteIdMode.value = snapshot.inputTransferRouteIdMode;
    unifiedSearchError.value = '';
  };

  /** 功能：比较两份表单快照；所有快照字段均为原始值，无副作用。 */
  const areSnapshotsEqual = (left: SearchSnapshot, right: SearchSnapshot): boolean => (
    (Object.keys(left) as Array<keyof SearchSnapshot>).every((key) => left[key] === right[key])
  );

  /** 功能：在面板显示后的下一次 DOM 更新聚焦搜索框；未挂载输入框时忽略。 */
  const focusInput = async (): Promise<void> => {
    await nextTick();
    unifiedSearchInputRef.value?.focus();
  };

  return {
    captureSnapshot, restoreSnapshot, areSnapshotsEqual, focusInput,
    showSearchModal,
    unifiedSearchInputRef,
    inputUnifiedSearch,
    unifiedSearchError,
    searchTab,
    openSearchModal,
    closeSearchModal,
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
  };
}
