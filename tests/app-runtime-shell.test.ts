/** 应用装配、图层控制、定位适配与 Service Worker 更新生命周期。 */
import type { RuntimeConfig } from '../src/map/config/runtimeConfig.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import { getEventListeners } from 'node:events';
import { createRenderer, nextTick, ref } from 'vue';
import { createFixtureCore } from './helpers/core.ts';
import { useAppRuntimeShell } from '../src/app/composables/useAppRuntimeShell.ts';
import { createAppServices } from '../src/app/services/appServices.ts';
import { MapStyleFactory } from '../src/map/styles/styleFactory.ts';
import type { OLMap } from '../src/map/OpenLayersMap.ts';
import type { DataLoader } from '../src/data/DataLoader.ts';
import { useLayerControlsModel } from '../src/features/layer-controls/useLayerControlsModel.ts';
import type { ColorLegendEntry, LocationControllerState } from '../src/map/ports.ts';
import { createBrowserGeolocationAdapter } from '../src/platform/browser/geolocation.ts';
import {
  resolveServiceWorkerScopeUrl,
  shouldNotifyServiceWorkerUpdate,
} from '../src/platform/service-worker/registerServiceWorker.ts';
import {
  DATA_MANIFEST_VERSION_STORAGE_KEY,
  buildDataManifestAssetVersions,
  detectAndRememberDataManifestUpdate,
  consumeApplicationUpdateReload,
  markApplicationUpdateReload,
} from '../src/platform/service-worker/updateDetection.ts';

// 启动与销毁
interface HostNode {
  parent: HostNode | null;
  children: HostNode[];
}

/** 构造无需浏览器 DOM 的 Vue 宿主，真实触发组合函数的 mounted/unmounted 钩子。 */
function createHostRenderer() {
  const createNode = (): HostNode => ({ parent: null, children: [] });
  return createRenderer<HostNode, HostNode>({
    createElement: createNode, createText: createNode, createComment: createNode,
    insert: (node, parent) => { node.parent = parent; parent.children.push(node); },
    remove: (node) => { if (node.parent) node.parent.children = node.parent.children.filter((child) => child !== node); },
    setText: () => undefined, setElementText: () => undefined, patchProp: () => undefined,
    parentNode: (node) => node.parent, nextSibling: () => null,
  });
}

/** 让 Vue watcher、启动 catch/finally 与顺序清理的微任务完成，不推进浏览器绘制帧。 */
async function flushMicrotasks(): Promise<void> {
  for (let index = 0; index < 64; index += 1) await Promise.resolve();
  await nextTick();
}

/** 装配真实应用壳与可控绘制帧，启动故障避免创建 DOM 地图，后续动作使用内存地图端口。 */
function createShellHarness(startupError: Error = new Error('测试启动故障'), serviceWorker?: object, sessionStorage = createMemoryStorage()) {
  const animationFrames: FrameRequestCallback[] = [];
  const frameCallbacks = new Map<number, FrameRequestCallback>();
  let frameId = 0;
  let reloads = 0;
  let startupAttempts = 0;
  let activeConfig: MapStyleFactory | null = null;
  const listeners = new Set<EventListenerOrEventListenerObject>();
  const visibilityListeners = new Set<EventListenerOrEventListenerObject>();
  const timers = new Map<number, () => void>();
  let nextTimerId = 0;
  const fakeWindow = {
    sessionStorage,
    innerWidth: 1000, innerHeight: 800,
    requestAnimationFrame: (callback: FrameRequestCallback) => {
      animationFrames.push(callback); frameCallbacks.set(++frameId, callback); return frameId;
    },
    cancelAnimationFrame: (id: number) => {
      const callback = frameCallbacks.get(id);
      const index = callback ? animationFrames.indexOf(callback) : -1;
      if (index >= 0) animationFrames.splice(index, 1);
      frameCallbacks.delete(id);
    },
    location: { href: 'http://localhost/', reload: () => { reloads += 1; } },
    setTimeout: (callback: () => void) => { const id = ++nextTimerId; timers.set(id, callback); return id; },
    clearTimeout: (id: number) => { timers.delete(id); },
  };
  const fakeDocument = {
    activeElement: null,
    readyState: 'complete',
    addEventListener: (event: string, listener: EventListenerOrEventListenerObject) => {
      (event === 'visibilitychange' ? visibilityListeners : listeners).add(listener);
    },
    removeEventListener: (event: string, listener: EventListenerOrEventListenerObject) => {
      (event === 'visibilitychange' ? visibilityListeners : listeners).delete(listener);
    },
  };
  const originalWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
  const originalDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
  const originalElement = Object.getOwnPropertyDescriptor(globalThis, 'HTMLElement');
  const originalNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const originalNodeEnvironment = process.env.NODE_ENV;
  Object.defineProperty(globalThis, 'window', { configurable: true, value: fakeWindow });
  Object.defineProperty(globalThis, 'document', { configurable: true, value: fakeDocument });
  Object.defineProperty(globalThis, 'HTMLElement', { configurable: true, value: class {} });
  if (serviceWorker) {
    Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { serviceWorker } });
    process.env.NODE_ENV = 'production';
  }
  const services = createAppServices();
  const configService = {
    get: () => activeConfig,
    set: (_config: MapStyleFactory): MapStyleFactory => { startupAttempts += 1; throw startupError; },
    clear: () => { activeConfig = null; },
  };
  const runtimeConfig: RuntimeConfig & { colorScheme: string } = {
    colorScheme: 'default', showBridgeAndTunnel: true, simplifiedLayerEnableZoomLevel: 9, lineWidth: 2,
    highlightcolors: { line: 'blue', point: { fill: 'white', stroke: 'blue' }, text: { fill: 'black', stroke: 'white' } },
    pointcolors: { node: 'black', station: { fill: 'blue', stroke: 'white' }, text: { fill: 'black', stroke: 'white' } },
  };
  let shell!: ReturnType<typeof useAppRuntimeShell>;
  const app = createHostRenderer().createApp({
    setup() {
      shell = useAppRuntimeShell({
        configService, dataLoaderService: services.dataLoader, mapService: services.map,
        coreService: services.core, layerStateService: services.layerState,
        trainLayerService: services.trainLayer, locationService: services.location,
        colorSchemeOptionMap: new Map([['default', { label: '默认' }], ['maxspeed', { label: '最高速度' }]]),
        jsonConfig: ref(runtimeConfig), isMobile: ref(false),
        handleMapAction: () => false, setInfoText: () => undefined,
      });
      return () => null;
    },
  });
  const root: HostNode = { parent: null, children: [] };
  const restoreGlobal = (name: string, descriptor: PropertyDescriptor | undefined): void => {
    if (descriptor) Object.defineProperty(globalThis, name, descriptor);
    else Reflect.deleteProperty(globalThis, name);
  };
  return {
    app, shell: () => shell, services, listeners, visibilityListeners, timers,
    mount: () => app.mount(root),
    setConfig: (config: MapStyleFactory) => { activeConfig = config; },
    runtimeConfig, animationFrames,
    nextFrame: async () => { animationFrames.shift()?.(0); await flushMicrotasks(); },
    getReloads: () => reloads, getStartupAttempts: () => startupAttempts,
    restore: () => {
      restoreGlobal('window', originalWindow); restoreGlobal('document', originalDocument); restoreGlobal('HTMLElement', originalElement);
      restoreGlobal('navigator', originalNavigator);
      if (originalNodeEnvironment === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = originalNodeEnvironment;
    },
  };
}

test('unmount cancels an in-flight style rebuild and releases services without advancing paint', async () => {
  const harness = createShellHarness();
  let switching: Promise<void> | null = null;
  let unmounted = false;
  try {
    harness.mount();
    await flushMicrotasks();
    const core = createFixtureCore({ data: { ways: [], stations: {} }, nodesArray: [], waysMap: new Map(), stationsById: new Map(), trains: { trainsMap: new Map(), trainIdsByName: new Map() } });
    harness.services.core.set(core);
    harness.setConfig(new MapStyleFactory(harness.runtimeConfig));
    harness.services.dataLoader.set({ fetchTrainData: async () => null } as unknown as DataLoader);
    let destroyed = false;
    let refreshAfterDestroy = 0;
    let layersAfterDestroy = 0;
    const map = {
      olmap: {
        addLayer: () => { if (destroyed) layersAfterDestroy += 1; },
        removeLayer: () => undefined, getView: () => ({ getZoom: () => 6 }), setTarget: () => undefined,
      },
      resetHighlight: () => undefined,
      compressed_Linelayers: null, Pointlayers: null, nonPassengerRailwayPointLayer: null,
      clearStyleLayerRefs: () => undefined,
      setLineLayers: () => undefined, setPointLayers: () => undefined, setNonPassengerRailwayPointLayer: () => undefined,
      attachLayerState: () => undefined,
      refresh: () => { if (destroyed) refreshAfterDestroy += 1; },
      destroy: () => { destroyed = true; },
    };
    harness.services.map.set(map as unknown as OLMap);
    harness.shell().initializationError.value = null;
    harness.shell().trainLoadingState.value = { status: 'ready', message: '' };
    switching = harness.shell().selectColorScheme('maxspeed');
    // 配色预热、配置变更前后各让出一次 paint；第 4 次 paint 是旧样式释放后的重建等待。
    for (let frame = 0; frame < 6; frame += 1) await harness.nextFrame();
    assert.ok(harness.animationFrames.length > 0);
    const staleFrames = [...harness.animationFrames];
    harness.app.unmount(); unmounted = true;
    await flushMicrotasks();
    assert.equal(harness.animationFrames.length, 0);
    staleFrames.forEach((callback) => callback(0));
    assert.equal(harness.listeners.size, 0, 'application click listeners are removed immediately');
    assert.equal(harness.services.map.get(), null, 'cancelled layer work must settle without a paint opportunity');
    for (let frame = 0; frame < 40 && harness.animationFrames.length > 0; frame += 1) await harness.nextFrame();
    await switching;
    await flushMicrotasks();
    assert.equal(harness.visibilityListeners.size, 0, 'pending paint listeners are released after the in-flight rebuild settles');
    assert.equal(harness.services.map.get(), null);
    assert.equal(harness.services.layerState.get(), null, 'a late continuation must not reinstall layer state after teardown');
    assert.equal(refreshAfterDestroy, 0);
    assert.equal(layersAfterDestroy, 0);
    assert.equal(destroyed, true);
  } finally {
    if (!unmounted) harness.app.unmount();
    for (let frame = 0; frame < 40 && harness.animationFrames.length > 0; frame += 1) await harness.nextFrame();
    await switching;
    await flushMicrotasks();
    harness.restore();
  }
});

test('service-worker activation is single-flight and unmount removes its pending reload listener', async () => {
  let skipWaitingMessages = 0;
  const waitingWorker = {
    state: 'installed',
    postMessage: () => { skipWaitingMessages += 1; },
  };
  const registration = Object.assign(new EventTarget(), {
    waiting: waitingWorker, installing: null, update: async () => undefined,
  });
  const serviceWorker = Object.assign(new EventTarget(), {
    controller: {}, register: async () => registration,
  });
  const harness = createShellHarness(new Error('测试启动故障'), serviceWorker);
  let unmounted = false;
  try {
    harness.mount(); await flushMicrotasks();
    harness.shell().initializationError.value = null;
    harness.shell().trainLoadingState.value = { status: 'ready', message: '' };
    assert.equal(harness.shell().globalLoadingActionLabel.value, '立即更新');
    assert.equal(harness.shell().showInitialLoadingSources.value, false);
    harness.shell().handleLoadingUpdateAction();
    harness.shell().handleLoadingUpdateAction();
    assert.equal(skipWaitingMessages, 1, 'repeated clicks must not schedule duplicate activations');
    assert.equal(getEventListeners(serviceWorker, 'controllerchange').length, 1);
    assert.equal(harness.timers.size, 1);
    assert.equal(harness.shell().globalLoadingActionLabel.value, '');
    assert.equal(harness.shell().globalLoadingDismissLabel.value, '');
    assert.equal(harness.shell().showInitialLoadingSources.value, false);
    harness.app.unmount(); unmounted = true;
    await flushMicrotasks();
    assert.equal(harness.timers.size, 0);
    assert.equal(getEventListeners(serviceWorker, 'controllerchange').length, 0);
    serviceWorker.dispatchEvent(new Event('controllerchange'));
    assert.equal(harness.getReloads(), 0, 'controller changes after unmount must not reload an unrelated app state');
  } finally {
    if (!unmounted) harness.app.unmount();
    await flushMicrotasks(); harness.restore();
  }
});

test('offline registration waits for startup to settle and is not repeated after retry', async () => {
  let registrations = 0;
  const registration = Object.assign(new EventTarget(), {
    waiting: null, installing: null, update: async () => undefined,
  });
  const serviceWorker = Object.assign(new EventTarget(), {
    controller: null,
    register: async () => { registrations += 1; return registration; },
  });
  const harness = createShellHarness(new Error('测试启动故障'), serviceWorker);
  try {
    harness.mount();
    assert.equal(harness.shell().isInitialLoading.value, true);
    assert.equal(registrations, 0, 'offline precaching must not compete with initial startup');

    await flushMicrotasks();
    assert.equal(harness.shell().isInitialLoading.value, false);
    assert.equal(harness.shell().initializationError.value, '测试启动故障');
    assert.equal(registrations, 1, 'a startup failure must still enable offline caching and update detection');

    await harness.shell().retryRuntime();
    await flushMicrotasks();
    assert.equal(harness.getStartupAttempts(), 2);
    assert.equal(registrations, 1, 'runtime retries must preserve a single worker registration and its listeners');
    assert.equal(getEventListeners(registration, 'updatefound').length, 1);
  } finally {
    harness.app.unmount();
    await flushMicrotasks();
    harness.restore();
  }
  assert.equal(getEventListeners(registration, 'updatefound').length, 0);
});

test('unmount before startup settles prevents late offline registration', async () => {
  let registrations = 0;
  const serviceWorker = Object.assign(new EventTarget(), {
    controller: null,
    register: async () => { registrations += 1; throw new Error('unmounted startup must not register'); },
  });
  const harness = createShellHarness(new Error('测试启动故障'), serviceWorker);
  try {
    harness.mount();
    assert.equal(registrations, 0);
    harness.app.unmount();
    await flushMicrotasks();
    assert.equal(registrations, 0, 'settled work must not restart browser resources after unmount');
    assert.equal(harness.listeners.size, 0);
    assert.equal(harness.services.map.get(), null);
  } finally {
    await flushMicrotasks();
    harness.restore();
  }
});

test('custom data-source recovery metadata refreshes the page without depending on browser exception classes', async () => {
  const error = Object.assign(new Error('自定义数据源要求刷新'), { recovery: 'reload' as const });
  const harness = createShellHarness(error);
  try {
    harness.mount();
    await flushMicrotasks();
    assert.equal(harness.shell().globalLoadingRetryLabel.value, '刷新重试');
    assert.equal(harness.getStartupAttempts(), 1);
    await harness.shell().retryRuntime();
    assert.equal(harness.getReloads(), 1);
    assert.equal(harness.getStartupAttempts(), 1, 'same-page bootstrap cannot recover a cached rejected module import');
  } finally {
    harness.app.unmount(); await flushMicrotasks(); harness.restore();
  }
});

test('ordinary data failures retry in place, independently of their message text', async () => {
  const error = Object.assign(new Error('刷新页面后重试'), { recovery: 'retry' as const });
  const harness = createShellHarness(error);
  try {
    harness.mount();
    await flushMicrotasks();
    assert.equal(harness.shell().globalLoadingRetryLabel.value, '重试');
    await harness.shell().retryRuntime();
    assert.equal(harness.getReloads(), 0);
    assert.equal(harness.getStartupAttempts(), 2);
  } finally {
    harness.app.unmount(); await flushMicrotasks(); harness.restore();
  }
});

test('a background module failure uses page reload without reopening the map loading overlay', async () => {
  const harness = createShellHarness();
  try {
    harness.mount();
    await flushMicrotasks();
    const shell = harness.shell();
    shell.initializationError.value = null;
    shell.trainLoadingState.value = { status: 'error', message: '车次解码模块下载失败', recovery: 'reload' };
    assert.equal(shell.showGlobalLoadingOverlay.value, false);
    assert.equal(shell.trainsReady.value, false);
    await shell.retryTrains();
    assert.equal(harness.getReloads(), 1);
    assert.equal(harness.getStartupAttempts(), 1);
  } finally {
    harness.app.unmount(); await flushMicrotasks(); harness.restore();
  }
});

// 图层控件
test('useLayerControlsModel toggles legend and non-passenger points while syncing runtime services', async () => {
  let refreshCount = 0;
  const quickActionStates = ref({
    locate: false,
    train: false,
    legend: false,
  });
  const jsonConfig = ref({
    colorScheme: 'default',
    showNonPassengerRailwayPoints: true,
  });
  const hasInfoContent = ref(true);
  const legendEntries = ref<ColorLegendEntry[]>([{ lineType: 'active', description: '当前方案', color: '#123456' }]);

  const model = useLayerControlsModel({
    appShellState: {
      quickActionStates,
      isMobile: ref(true),
    },
    runtimeShellState: {
      showLayerPicker: ref(false),
      isSwitchingColorScheme: ref(false),
    },
    searchSession: {
      showSearchModal: ref(false),
    },
    jsonConfig,
    hasInfoContent,
    locationService: {
      get: () => ({
        toggle: async () => true,
      }),
    },
    trainLayerService: {
      get: () => ({
        toggleVisibility: () => true,
      }),
    },
    mapService: {
      get: () => ({
        refresh: () => { refreshCount += 1; },
      }),
    },
    setInfoText: () => undefined,
    legendEntries,
    colorSchemeOptions: [
      { value: 'default', label: '默认' },
    ],
    colorSchemeOptionMap: new Map([
      ['default', { value: 'default', label: '默认' }],
    ]),
  });

  assert.equal(model.showColorLegend.value, false);
  assert.deepEqual(model.colorLegendEntries.value, legendEntries.value);
  legendEntries.value = [{ lineType: 'updated', description: '切换后方案', color: '#654321' }];
  assert.deepEqual(model.colorLegendEntries.value, legendEntries.value);

  model.toggleColorLegend();
  assert.equal(model.isColorLegendEnabled.value, true);
  assert.equal(model.showColorLegend.value, false);

  hasInfoContent.value = false;
  assert.equal(model.showColorLegend.value, true);

  await model.toggleLocateVisibility();
  assert.equal(quickActionStates.value.locate, true);
  assert.equal(model.locationMode.value, 'tracking');
  assert.equal(model.locationActionLabel.value, '取消定位');

  model.toggleTrainLayerVisibility();
  assert.equal(quickActionStates.value.train, true);

  model.toggleNonPassengerRailwayPoints();
  assert.equal(model.showNonPassengerRailwayPoints.value, false);
  assert.equal(refreshCount, 1);
});

test('useLayerControlsModel handles async location errors and rebinds replacement controllers', async () => {
  const quickActionStates = ref({ locate: false, train: false, legend: true });
  const messages: string[] = [];
  type StateListener = (state: LocationControllerState) => void;
  const listeners = new Set<StateListener>();
  let activeController = {
    toggle: async () => true,
    getLastError: () => null,
    subscribeState: (listener: StateListener) => {
      listeners.add(listener);
      listener({ isLocating: false, isTracking: false, mode: 'off', lastError: null });
      return () => listeners.delete(listener);
    },
  };
  const createModel = () => useLayerControlsModel({
    appShellState: {
      quickActionStates,
      isMobile: ref(false),
    },
    runtimeShellState: {
      showLayerPicker: ref(false),
      isSwitchingColorScheme: ref(false),
    },
    searchSession: { showSearchModal: ref(false) },
    jsonConfig: ref({
      colorScheme: 'default',
      showNonPassengerRailwayPoints: true,
    }),
    hasInfoContent: ref(false),
    locationService: { get: () => activeController },
    trainLayerService: { get: () => null },
    mapService: { get: () => null },
    setInfoText: (text) => messages.push(text),
    legendEntries: ref([]),
    colorSchemeOptions: [{ value: 'default', label: '默认' }],
    colorSchemeOptionMap: new Map([
      ['default', { value: 'default', label: '默认' }],
    ]),
  });
  const model = createModel();

  await model.toggleLocateVisibility();
  assert.equal(quickActionStates.value.locate, true);
  assert.equal(model.locationMode.value, 'tracking');

  listeners.forEach((listener) => listener({
    isLocating: true,
    isTracking: false,
    mode: 'free',
    lastError: null,
  }));
  assert.equal(quickActionStates.value.locate, true);
  assert.equal(model.locationMode.value, 'free');
  assert.equal(model.locationActionLabel.value, '恢复位置追踪');

  listeners.forEach((listener) => listener({
    isLocating: false,
    isTracking: false,
    mode: 'off',
    lastError: {
      code: 'timeout',
      message: '获取位置超时，请重试',
      occurredAt: 1,
    },
  }));
  assert.equal(quickActionStates.value.locate, false);
  assert.equal(messages.at(-1), '定位失败：获取位置超时，请重试');

  const oldListeners = new Set(listeners);
  const replacementListeners = new Set<StateListener>();
  activeController = {
    toggle: async () => true,
    getLastError: () => null,
    subscribeState: (listener: StateListener) => {
      replacementListeners.add(listener);
      listener({ isLocating: false, isTracking: false, mode: 'off', lastError: null });
      return () => replacementListeners.delete(listener);
    },
  };
  await model.toggleLocateVisibility();
  assert.equal(listeners.size, 0);
  assert.equal(replacementListeners.size, 1);
  assert.equal(quickActionStates.value.locate, true);

  oldListeners.forEach((listener) => listener({
    isLocating: false,
    isTracking: false,
    mode: 'off',
    lastError: {
      code: 'timeout',
      message: '旧 controller 错误',
      occurredAt: 2,
    },
  }));
  assert.equal(quickActionStates.value.locate, true);
  assert.notEqual(messages.at(-1), '定位失败：旧 controller 错误');
});

test('useLayerControlsModel catches rejected location toggles without leaking active state', async () => {
  const quickActionStates = ref({ locate: false, train: false, legend: true });
  const messages: string[] = [];
  const model = useLayerControlsModel({
    appShellState: { quickActionStates, isMobile: ref(false) },
    runtimeShellState: {
      showLayerPicker: ref(false),
      isSwitchingColorScheme: ref(false),
    },
    searchSession: { showSearchModal: ref(false) },
    jsonConfig: ref({ colorScheme: 'default' }),
    hasInfoContent: ref(false),
    locationService: {
      get: () => ({
        toggle: async () => { throw new Error('权限被拒绝'); },
      }),
    },
    trainLayerService: { get: () => null },
    mapService: { get: () => null },
    setInfoText: (text) => messages.push(text),
    legendEntries: ref([]),
    colorSchemeOptions: [{ value: 'default', label: '默认' }],
    colorSchemeOptionMap: new Map([
      ['default', { value: 'default', label: '默认' }],
    ]),
  });

  await model.toggleLocateVisibility();

  assert.equal(quickActionStates.value.locate, false);
  assert.equal(messages.at(-1), '定位失败：权限被拒绝');
});

// 浏览器定位与离线更新
test('browser geolocation adapter converts numeric watch ids and supported options', async () => {
  let receivedOptions: PositionOptions | undefined;
  let clearedWatchId: number | undefined;
  const geolocation: Pick<Geolocation, 'watchPosition' | 'clearWatch'> = {
    watchPosition: (_onSuccess, _onError, options) => {
      receivedOptions = options;
      return 17;
    },
    clearWatch: (watchId) => {
      clearedWatchId = watchId;
    },
  };
  const adapter = createBrowserGeolocationAdapter(geolocation);

  const watchId = await adapter.watchPosition({
    enableHighAccuracy: true,
    maximumAge: 5000,
    timeout: 10000,
  }, () => undefined);
  await adapter.clearWatch(watchId);

  assert.equal(watchId, '17');
  assert.deepEqual(receivedOptions, {
    enableHighAccuracy: true,
    maximumAge: 5000,
    timeout: 10000,
  });
  assert.equal(clearedWatchId, 17);
});

test('browser geolocation adapter reports unsupported environments', async () => {
  const adapter = createBrowserGeolocationAdapter(undefined);
  await assert.rejects(
    adapter.watchPosition({}, () => undefined),
    /不支持定位功能/
  );
});

test('browser geolocation adapter explains site permission separately from app permission', async () => {
  const geolocation: Pick<Geolocation, 'watchPosition' | 'clearWatch'> = {
    watchPosition: (_onSuccess, onError) => {
      onError?.({
        code: 1,
        message: 'User denied Geolocation',
        PERMISSION_DENIED: 1,
        POSITION_UNAVAILABLE: 2,
        TIMEOUT: 3,
      });
      return 23;
    },
    clearWatch: () => undefined,
  };
  const adapter = createBrowserGeolocationAdapter(geolocation);
  const normalizedError = new Promise<Error>((resolve, reject) => {
    void adapter.watchPosition({}, (_position, error) => {
      if (error) resolve(error);
      else reject(new Error('预期收到定位权限错误'));
    }).catch(reject);
  });

  const error = await normalizedError;
  assert.match(error.message, /网站.*权限/);
  assert.doesNotMatch(error.message, /User denied Geolocation/);
});

test('Service Worker scope resolution supports GitHub Pages subpaths', () => {
  assert.equal(
    resolveServiceWorkerScopeUrl('/ocrim-pages/', 'https://example.github.io/other/page').href,
    'https://example.github.io/ocrim-pages/'
  );
  assert.equal(
    resolveServiceWorkerScopeUrl('./', 'https://example.github.io/ocrim-pages/').href,
    'https://example.github.io/ocrim-pages/'
  );
});

test('Service Worker update notification only fires for an installed replacement worker', () => {
  assert.equal(shouldNotifyServiceWorkerUpdate('installed', true), true);
  assert.equal(shouldNotifyServiceWorkerUpdate('installing', true), false);
  assert.equal(shouldNotifyServiceWorkerUpdate('installed', false), false);
});

// 数据版本更新
function createMemoryStorage(): {
  getItem: (key: string) => string | null;
  setItem: (key: string, value: string) => void;
  removeItem: (key: string) => void;
} {
  const values = new Map<string, string>();
  return {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => { values.set(key, value); },
    removeItem: (key) => { values.delete(key); },
  };
}

test('application update reload markers are consumed once and isolated by deployment base', () => {
  const storage = createMemoryStorage();
  markApplicationUpdateReload(storage, '/one/');
  assert.equal(consumeApplicationUpdateReload(storage, '/two/'), false);
  assert.equal(consumeApplicationUpdateReload(storage, '/one/'), true);
  assert.equal(consumeApplicationUpdateReload(storage, '/one/'), false);
  const unavailable = {
    getItem: () => { throw new Error('blocked'); },
    setItem: () => { throw new Error('blocked'); },
    removeItem: () => { throw new Error('blocked'); },
  };
  assert.doesNotThrow(() => markApplicationUpdateReload(unavailable, '/'));
  assert.equal(consumeApplicationUpdateReload(unavailable, '/'), false);
  assert.equal(consumeApplicationUpdateReload(null, '/'), false);
});

test('an update reload hides initial declarations once while a later ordinary startup keeps them', async () => {
  const storage = createMemoryStorage();
  markApplicationUpdateReload(storage, process.env.BASE_URL || '/');
  for (const expected of [false, true]) {
    const harness = createShellHarness(new Error('测试启动故障'), undefined, storage);
    try {
      harness.mount();
      assert.equal(harness.shell().isInitialLoading.value, true);
      assert.equal(harness.shell().showInitialLoadingSources.value, expected);
      await flushMicrotasks();
      assert.equal(harness.shell().showInitialLoadingSources.value, false);
    } finally {
      harness.app.unmount();
      await flushMicrotasks();
      harness.restore();
    }
  }
});

test('data manifest versions are stable across asset and metadata key ordering', () => {
  const left = buildDataManifestAssetVersions({
    'trains.json': {
      path: 'data/trains.abc.json.br',
      metadata: { trainScheduleDate: '2026-08-08', dataFetchDate: '2026-08-08' },
    },
    'OSM.json': 'data/OSM.abc.json.br',
  });
  const right = buildDataManifestAssetVersions({
    'OSM.json': 'data/OSM.abc.json.br',
    'trains.json': {
      metadata: { dataFetchDate: '2026-08-08', trainScheduleDate: '2026-08-08' },
      path: 'data/trains.abc.json.br',
    },
  });

  assert.deepEqual(left, right);
});

test('data manifest update detection remembers the first version and reports changed assets', () => {
  const storage = createMemoryStorage();
  const firstManifest = {
    'OSM.json': 'data/OSM.old.json.br',
    'trains.json': 'data/trains.old.json.br',
  };

  assert.deepEqual(
    detectAndRememberDataManifestUpdate(firstManifest, storage),
    { changedAssets: [], isUpdate: false },
  );
  assert.ok(storage.getItem(DATA_MANIFEST_VERSION_STORAGE_KEY));
  assert.deepEqual(
    detectAndRememberDataManifestUpdate(firstManifest, storage),
    { changedAssets: [], isUpdate: false },
  );
  assert.deepEqual(
    detectAndRememberDataManifestUpdate({
      ...firstManifest,
      'trains.json': 'data/trains.new.json.br',
    }, storage),
    { changedAssets: ['trains.json'], isUpdate: true },
  );
});

test('data manifest update detection safely ignores unavailable storage', () => {
  const storage = {
    getItem: () => { throw new Error('blocked'); },
    setItem: () => { throw new Error('blocked'); },
  };

  assert.deepEqual(
    detectAndRememberDataManifestUpdate({
      'OSM.json': 'data/OSM.hash.json.br',
    }, storage),
    { changedAssets: [], isUpdate: false },
  );
});

test('runtime shell keeps layer picker and date picker mutually exclusive and guards date switch before trains ready', async () => {
  const harness = createShellHarness();
  try {
    harness.mount();
    await flushMicrotasks();
    const shell = harness.shell();

    // 车次未就绪时日期面板不可打开，切换日期直接忽略
    assert.equal(shell.trainsReady.value, false);
    shell.toggleDatePicker();
    assert.equal(shell.showDatePicker.value, false);

    // 图层面板正常打开，关闭时归零
    shell.toggleLayerPicker();
    assert.equal(shell.showLayerPicker.value, true);
    shell.closeLayerPicker();
    assert.equal(shell.showLayerPicker.value, false);

    // 模拟车次就绪与可选日期后，图层面板与日期面板互斥，且支持按入口锚点切换与单步增减
    shell.initializationError.value = null;
    shell.trainLoadingState.value = { status: 'ready', message: '' };
    shell.availableTrainDates.value = ['2026-10-01', '2026-10-02', '2026-10-03'];
    shell.activeTrainDate.value = '2026-10-01';
    shell.defaultTrainDate.value = '2026-10-01';
    assert.equal(shell.canStepTrainDatePrev.value, false);
    assert.equal(shell.canStepTrainDateNext.value, true);

    shell.toggleLayerPicker();
    assert.equal(shell.showLayerPicker.value, true);
    assert.equal(shell.showDatePicker.value, false);

    shell.toggleDatePicker('layer');
    assert.equal(shell.showDatePicker.value, true);
    assert.equal(shell.datePickerAnchor.value, 'layer');
    assert.equal(shell.showLayerPicker.value, false);

    // 换一个入口锚点再次调用应保持展开并迁移锚点，同锚点再点一次关闭
    shell.toggleDatePicker('search');
    assert.equal(shell.showDatePicker.value, true);
    assert.equal(shell.datePickerAnchor.value, 'search');
    shell.toggleDatePicker('search');
    assert.equal(shell.showDatePicker.value, false);

    shell.toggleLayerPicker();
    assert.equal(shell.showLayerPicker.value, true);
    assert.equal(shell.showDatePicker.value, false);

    // 选择当前已激活日期只关闭日期面板而不进入加载态，且切日永不弹出全局加载遮罩
    shell.toggleDatePicker('train');
    assert.equal(shell.showDatePicker.value, true);
    assert.equal(shell.datePickerAnchor.value, 'train');
    await shell.selectTrainDate('2026-10-01');
    assert.equal(shell.showDatePicker.value, false);
    assert.equal(shell.isSwitchingTrainDate.value, false);
    assert.equal(shell.showGlobalLoadingOverlay.value, false);
  } finally {
    harness.app.unmount();
    await flushMicrotasks();
    harness.restore();
  }
});
