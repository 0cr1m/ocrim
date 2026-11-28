import { computed, getCurrentScope, onScopeDispose, ref } from 'vue';
import type {
  ColorLegendEntry,
  LocationControllerState,
  LocationErrorState,
  LocationMode,
} from '../../map/ports.ts';

type RefLike<T> = { value: T };
type ServiceSlot<T> = { get: () => T | null };
type ColorSchemeOption = { value: string, label: string };
type LocationControllerLike = {
  toggle?: () => Promise<boolean>;
  getState?: () => LocationControllerState;
  getLastError?: () => LocationErrorState | null;
  subscribeState?: (listener: (state: LocationControllerState) => void) => () => void;
};

const FALLBACK_COLOR_SCHEME_OPTION: ColorSchemeOption = { value: 'default', label: '默认' };

interface QuickActionStates {
  locate: boolean;
  train: boolean;
  legend: boolean;
}

interface LayerControlsModelParams {
  trainsReady?: RefLike<boolean>;
  appShellState: {
    quickActionStates: RefLike<QuickActionStates>;
    isMobile: RefLike<boolean>;
  };
  runtimeShellState: {
    showLayerPicker: RefLike<boolean>;
    isSwitchingColorScheme: RefLike<boolean>;
  };
  searchSession: {
    showSearchModal: RefLike<boolean>;
  };
  jsonConfig: RefLike<{ colorScheme: string, showBridgeAndTunnel?: boolean, showNonPassengerRailwayPoints?: boolean }>;
  hasInfoContent: RefLike<boolean>;
  locationService: ServiceSlot<LocationControllerLike>;
  trainLayerService: ServiceSlot<{ toggleVisibility?: () => boolean }>;
  mapService: ServiceSlot<{ refresh?: () => void, refreshLineStyles?: () => void }>;
  legendEntries: RefLike<ColorLegendEntry[]>;
  colorSchemeOptions: ColorSchemeOption[];
  colorSchemeOptionMap: Map<string, ColorSchemeOption>;
  setInfoText: (text: string) => void;
}

/**
 * 功能：封装图层控制面板与图例面板的派生状态和交互动作。
 * 副作用：
 * - 可能切换定位、火车图层、图例、桥隧样式与非客运点位显示；
 * - 可能刷新地图实例；
 * - 可能修改图层切换文案。
 * @param {{
 *   appShellState: {
 *     quickActionStates: { value: { locate: boolean, train: boolean, legend: boolean } },
 *     isMobile: { value: boolean },
 *   },
 *   runtimeShellState: {
 *     showLayerPicker: { value: boolean },
 *     isSwitchingColorScheme: { value: boolean },
 *   },
 *   searchSession: {
 *     showSearchModal: { value: boolean },
 *   },
 *   jsonConfig: { value: { colorScheme: string, showBridgeAndTunnel?: boolean, showNonPassengerRailwayPoints?: boolean } },
 *   hasInfoContent: { value: boolean },
 *   locationService: { get: () => { toggle?: () => Promise<boolean> } | null },
 *   trainLayerService: { get: () => { toggleVisibility?: () => boolean } | null },
 *   mapService: { get: () => { refresh?: () => void, refreshLineStyles?: () => void } | null },
 *   colorSchemeOptions: Array<{ value: string, label: string }>,
 *   colorSchemeOptionMap: Map<string, { value: string, label: string }>,
 * }} params
 */
export function useLayerControlsModel(params: LayerControlsModelParams) {
  const {
    appShellState,
    runtimeShellState,
    searchSession,
    jsonConfig,
    hasInfoContent,
    locationService,
    trainLayerService,
    mapService,
    legendEntries,
    colorSchemeOptions,
    colorSchemeOptionMap,
    setInfoText,
  } = params;
  const { quickActionStates, isMobile } = appShellState;
  const { showLayerPicker, isSwitchingColorScheme } = runtimeShellState;
  const { showSearchModal } = searchSession;

  const colorLegendEntries = computed(() => legendEntries.value);

  const currentColorSchemeOption = computed<ColorSchemeOption>(() => (
    colorSchemeOptionMap.get(jsonConfig.value.colorScheme) || colorSchemeOptions[0] || FALLBACK_COLOR_SCHEME_OPTION
  ));
  const colorLegendTitle = computed(() => `图例 · ${currentColorSchemeOption.value?.label || ''}`);
  const isColorLegendEnabled = computed(() => quickActionStates.value.legend !== false);
  const isColorLegendHiddenByMobileInfo = computed(() => (
    isMobile.value && hasInfoContent.value && !showSearchModal.value
  ));
  const showColorLegend = computed(() => (
    isColorLegendEnabled.value && !isColorLegendHiddenByMobileInfo.value
  ));
  const showBridgeAndTunnel = computed(() => (
    jsonConfig.value.showBridgeAndTunnel !== false
  ));
  const showNonPassengerRailwayPoints = computed(() => (
    jsonConfig.value.showNonPassengerRailwayPoints !== false
  ));
  const locationMode = ref<LocationMode>('off');
  const locationActionLabel = computed(() => {
    if (locationMode.value === 'tracking') return '取消定位';
    if (locationMode.value === 'free') return '恢复位置追踪';
    return '开启定位并追踪';
  });

  let subscribedLocationController: LocationControllerLike | null = null;
  let unsubscribeLocationState: (() => void) | null = null;
  let lastReportedLocationErrorKey = '';

  /** 功能：同步定位 controller 状态到快捷按钮，并展示异步定位错误。 */
  const handleLocationState = (state: LocationControllerState): void => {
    quickActionStates.value.locate = state.isLocating;
    locationMode.value = state.mode;
    if (!state.lastError) {
      lastReportedLocationErrorKey = '';
      return;
    }
    const errorKey = [
      state.lastError.occurredAt,
      state.lastError.code,
      state.lastError.message,
    ].join(':');
    if (errorKey === lastReportedLocationErrorKey) return;
    lastReportedLocationErrorKey = errorKey;
    setInfoText(`定位失败：${state.lastError.message}`);
  };

  /** 功能：按 controller 对象身份重绑定状态订阅，适配运行时重试后的 controller 替换。 */
  const bindLocationState = (controller: LocationControllerLike | null): void => {
    if (controller === subscribedLocationController) return;
    unsubscribeLocationState?.();
    unsubscribeLocationState = null;
    subscribedLocationController = controller;
    lastReportedLocationErrorKey = '';

    if (!controller) {
      quickActionStates.value.locate = false;
      locationMode.value = 'off';
      return;
    }
    if (controller.subscribeState) {
      unsubscribeLocationState = controller.subscribeState((state) => {
        if (subscribedLocationController !== controller) return;
        handleLocationState(state);
      });
      return;
    }
    const state = controller.getState?.();
    if (state) handleLocationState(state);
  };

  if (getCurrentScope()) {
    onScopeDispose(() => {
      unsubscribeLocationState?.();
      unsubscribeLocationState = null;
      subscribedLocationController = null;
    });
  }

  const toggleLocateVisibility = async (): Promise<void> => {
    const locationController = locationService.get();
    bindLocationState(locationController);
    if (!locationController?.toggle) {
      quickActionStates.value.locate = false;
      setInfoText('定位失败：定位服务尚未准备好');
      return;
    }

    try {
      const isLocating = await locationController.toggle();
      quickActionStates.value.locate = isLocating;
      const currentState = locationController.getState?.();
      if (currentState) {
        handleLocationState(currentState);
      } else {
        locationMode.value = isLocating ? 'tracking' : 'off';
      }
    } catch (error) {
      quickActionStates.value.locate = false;
      locationMode.value = 'off';
      const structuredError = locationController.getLastError?.();
      if (structuredError) {
        handleLocationState({
          isLocating: false,
          isTracking: false,
          mode: 'off',
          lastError: structuredError,
        });
        return;
      }
      const message = error instanceof Error ? error.message : String(error);
      setInfoText(`定位失败：${message}`);
    }
  };

  const toggleTrainLayerVisibility = () => {
    if (params.trainsReady?.value === false) return;
    const trainLayer = trainLayerService.get();
    if (trainLayer?.toggleVisibility) {
      quickActionStates.value.train = trainLayer.toggleVisibility();
    }
  };

  const toggleColorLegend = () => {
    quickActionStates.value.legend = !isColorLegendEnabled.value;
  };

  /**
   * 功能：切换桥梁描边与隧道虚线显示，无参数、无返回值。
   * 副作用与边界：同步配置文本并刷新线路样式；地图未就绪时仅更新配置。
   */
  const toggleBridgeAndTunnel = () => {
    jsonConfig.value.showBridgeAndTunnel = !showBridgeAndTunnel.value;
    mapService.get()?.refreshLineStyles?.();
  };

  const toggleNonPassengerRailwayPoints = () => {
    jsonConfig.value.showNonPassengerRailwayPoints = !showNonPassengerRailwayPoints.value;
    mapService.get()?.refresh?.();
  };

  return {
    trainsReady: computed(() => params.trainsReady?.value ?? true),
    colorLegendEntries,
    currentColorSchemeOption,
    colorLegendTitle,
    isColorLegendEnabled,
    showColorLegend,
    showBridgeAndTunnel,
    showNonPassengerRailwayPoints,
    locationMode,
    locationActionLabel,
    toggleLocateVisibility,
    toggleTrainLayerVisibility,
    toggleColorLegend,
    toggleBridgeAndTunnel,
    toggleNonPassengerRailwayPoints,
    quickActionStates,
    showLayerPicker,
    isSwitchingColorScheme,
  };
}
