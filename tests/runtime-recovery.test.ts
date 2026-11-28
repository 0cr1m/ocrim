import type { RuntimeConfig } from '../src/map/config/runtimeConfig.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import { getEventListeners } from 'node:events';

import { MapStyleFactory } from '../src/map/styles/styleFactory.ts';
import {
  LocationController,
} from '../src/map/controllers/locationController.ts';
import {
  GeolocationAdapterError,
  type GeolocationAdapter,
  type LocationPosition,
} from '../src/platform/geolocationContracts.ts';
import { createColorSchemeRuntime } from '../src/map/runtime/colorSchemeRuntime.ts';
import { createStyleLayerRuntime } from '../src/map/runtime/styleLayerRuntime.ts';
import { createLayerRuntime } from '../src/map/layers/layerRuntime.ts';
import {
  retryBootstrapAfterCleanup,
  runBestEffortRuntimeCleanup,
  waitForNextPaint,
} from '../src/map/useMapRuntime.ts';
import { createColorScheme } from '../src/map/styles/colorScheme.ts';
import type OLMap from 'ol/Map.js';
import type VectorLayer from 'ol/layer/Vector.js';
import type { LayerRuntimeState } from '../src/map/layers/layerTypes.ts';
import { createCoreFromOsmData } from '../core/rail.ts';
import type { ColorLegendEntry } from '../src/map/ports.ts';

test('paint waits allow background startup and release pending frames when visibility changes', async () => {
  const originalWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
  const originalDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
  const frames = new Map<number, FrameRequestCallback>();
  let nextFrameId = 0;
  const page = Object.assign(new EventTarget(), { hidden: true });
  Object.defineProperty(globalThis, 'document', { value: page, configurable: true });
  Object.defineProperty(globalThis, 'window', { configurable: true, value: {
    requestAnimationFrame: (callback: FrameRequestCallback) => {
      frames.set(++nextFrameId, callback);
      return nextFrameId;
    },
    cancelAnimationFrame: (id: number) => { frames.delete(id); },
  } });
  try {
    await waitForNextPaint();
    assert.equal(frames.size, 0);

    page.hidden = false;
    let completed = false;
    const visiblePaint = waitForNextPaint().then(() => { completed = true; });
    const firstFrame = frames.entries().next().value;
    assert.ok(firstFrame);
    frames.delete(firstFrame[0]);
    firstFrame[1](0);
    await Promise.resolve();
    assert.equal(completed, false, 'a visible page must have a paint opportunity before continuing');
    const secondFrame = frames.entries().next().value;
    assert.ok(secondFrame);
    frames.delete(secondFrame[0]);
    secondFrame[1](16);
    await visiblePaint;

    const interruptedPaint = waitForNextPaint();
    page.hidden = true;
    page.dispatchEvent(new Event('visibilitychange'));
    await interruptedPaint;
    assert.equal(frames.size, 0, 'hidden pages must finish without a pending animation frame');

    page.hidden = false;
    const controller = new AbortController();
    const cancelledPaint = waitForNextPaint(controller.signal);
    const staleFrames = [...frames.values()];
    controller.abort();
    await assert.rejects(cancelledPaint, { name: 'AbortError' });
    assert.equal(frames.size, 0);
    assert.equal(getEventListeners(page, 'visibilitychange').length, 0);
    assert.equal(getEventListeners(controller.signal, 'abort').length, 0);
    staleFrames.forEach((callback) => callback(0));
    assert.equal(frames.size, 0, 'already extracted callbacks must not start a second frame after cancellation');
    await assert.rejects(waitForNextPaint(controller.signal), { name: 'AbortError' });
  } finally {
    if (originalWindow) Object.defineProperty(globalThis, 'window', originalWindow);
    else Reflect.deleteProperty(globalThis, 'window');
    if (originalDocument) Object.defineProperty(globalThis, 'document', originalDocument);
    else Reflect.deleteProperty(globalThis, 'document');
  }
});

function createRuntimeConfig(colorScheme = 'default'): RuntimeConfig & { colorScheme: string } {
  return {
    colorScheme,
    showBridgeAndTunnel: true,
    showNonPassengerRailwayPoints: true,
    simplifiedLayerEnableZoomLevel: 9,
    lineWidth: 2,
    highlightcolors: {
      line: '#1d4ed8',
      point: { fill: 'white', stroke: '#1d4ed8' },
      text: { fill: 'black', stroke: 'white' },
    },
    pointcolors: {
      node: 'black',
      station: { fill: 'blue', stroke: 'white' },
      text: { fill: 'black', stroke: 'white' },
    },
  };
}

test('failed startup can retry after best-effort cleanup and complete', async () => {
  let bootstrapAttempts = 0;
  let cleanupError: unknown = null;
  const bootstrap = async () => {
    bootstrapAttempts += 1;
    if (bootstrapAttempts === 1) throw new Error('initial data failure');
  };

  await assert.rejects(bootstrap(), /initial data failure/);
  await retryBootstrapAfterCleanup({
    teardown: () => runBestEffortRuntimeCleanup([{
      label: 'old non-critical cache cleanup',
      action: () => { throw new Error('old cache cleanup failed'); },
    }]),
    bootstrap,
    onCleanupError: (error) => {
      cleanupError = error;
    },
  });

  assert.equal(bootstrapAttempts, 2);
  assert.ok(cleanupError instanceof AggregateError);
});

test('failed startup does not retry when a critical cleanup step cannot finish', async () => {
  let bootstrapAttempts = 0;

  await assert.rejects(
    retryBootstrapAfterCleanup({
      teardown: () => runBestEffortRuntimeCleanup([{
        label: 'map target detach',
        critical: true,
        action: () => { throw new Error('target is still attached'); },
      }]),
      bootstrap: async () => { bootstrapAttempts += 1; },
    }),
    /已停止重建以避免产生重复地图实例/
  );

  assert.equal(bootstrapAttempts, 0);
});

test('best-effort cleanup continues after an earlier teardown step fails', async () => {
  const completedSteps: string[] = [];

  await assert.rejects(
    runBestEffortRuntimeCleanup([
      {
        label: 'window listener cleanup',
        action: () => {
          completedSteps.push('window');
          throw new Error('listener cleanup failed');
        },
      },
      {
        label: 'service cleanup',
        action: () => {
          completedSteps.push('services');
        },
      },
    ]),
    AggregateError
  );

  assert.deepEqual(completedSteps, ['window', 'services']);
});

test('partially mounted style layers remain tracked and can be disposed after failure', async () => {
  const mountedLayers = new Set<unknown>();
  const fakeOlMap = {
    addLayer: (layer: unknown) => { mountedLayers.add(layer); },
    removeLayer: (layer: unknown) => { mountedLayers.delete(layer); },
  } as unknown as OLMap;
  const mapRuntime = {
    olmap: fakeOlMap,
    compressed_Linelayers: null as VectorLayer[] | null,
    Pointlayers: null as VectorLayer[] | null,
    nonPassengerRailwayPointLayer: null as VectorLayer | null,
    layerState: null as LayerRuntimeState | null,
    resetHighlight: () => undefined,
    clearStyleLayerRefs: (): void => {
      mapRuntime.compressed_Linelayers = null;
      mapRuntime.Pointlayers = [];
      mapRuntime.nonPassengerRailwayPointLayer = null;
    },
    setLineLayers: (layers: VectorLayer[] | null): void => { mapRuntime.compressed_Linelayers = layers; },
    setPointLayers: (layers: VectorLayer[] | null): void => { mapRuntime.Pointlayers = layers; },
    setNonPassengerRailwayPointLayer: (layer: VectorLayer | null): void => { mapRuntime.nonPassengerRailwayPointLayer = layer; },
    attachLayerState: (state: LayerRuntimeState): void => { mapRuntime.layerState = state; },
  };
  const layerState = createLayerRuntime();
  const config = new MapStyleFactory(createRuntimeConfig());
  const core = {
    rail: {
      data: { ways: [] },
      waysMap: new Map(),
      nodesArray: [],
      stationsById: new Map(),
      nonPassengerRailwayPoints: {},
    },
  };
  let paintCount = 0;
  const runtime = createStyleLayerRuntime({
    configService: { get: () => config },
    mapService: { get: () => mapRuntime },
    coreService: { get: () => core },
    layerStateService: {
      get: () => layerState,
      set: (value) => value,
    },
    updateLoadingStatusText: () => undefined,
    waitForNextPaint: async () => {
      paintCount += 1;
      if (paintCount === 1) throw new Error('paint interrupted after simplified layer mount');
    },
    logElapsed: () => undefined,
  });

  await assert.rejects(runtime.mountStyleLayers(), /paint interrupted/);
  assert.equal(mountedLayers.size, 1);
  assert.equal(mapRuntime.compressed_Linelayers, null);

  runtime.disposeMountedStyleLayers();
  assert.equal(mountedLayers.size, 0);
});

test('failed color scheme rebuild restores config, layer visibility, and ticker', async () => {
  const jsonConfig = { value: createRuntimeConfig('default') };
  const previousConfigReference = jsonConfig.value;
  const previousColorScheme = createColorScheme('default');
  const config = {
    config: previousConfigReference,
    colorScheme: previousColorScheme,
  } as MapStyleFactory;
  let detailedVisible = true;
  let simplifiedVisible = false;
  let tickerRunning = true;
  let rebuildAttempts = 0;
  let refreshCount = 0;
  const publishedLegends: ColorLegendEntry[][] = [];
  const mapRuntime = {
    compressed_Linelayers: [
      {
        getVisible: () => detailedVisible,
        setVisible: (visible: boolean) => { detailedVisible = visible; },
      },
      {
        getVisible: () => simplifiedVisible,
        setVisible: (visible: boolean) => { simplifiedVisible = visible; },
      },
    ],
    isRebuildingStyleLayers: false,
    refresh: () => { refreshCount += 1; },
  };
  const core = createCoreFromOsmData({ ways: [], stations: {} });
  const runtime = createColorSchemeRuntime({
    configService: { get: () => config },
    mapService: { get: () => mapRuntime },
    coreService: { get: () => core },
    dataLoaderService: { get: () => ({ fetchTrainData: async () => ({}) }) },
    jsonConfig,
    updateLoadingStatusText: () => undefined,
    waitForNextPaint: async () => undefined,
    rebuildStyleLayers: async () => {
      rebuildAttempts += 1;
      if (rebuildAttempts === 1) throw new Error('new layer render failed');
    },
    stopTrainLayerTicker: () => { tickerRunning = false; },
    resumeTrainLayerTicker: () => { tickerRunning = true; },
    isTrainLayerTickerRunning: () => tickerRunning,
    publishLegend: (entries) => { publishedLegends.push(entries); },
  });

  previousColorScheme.init = async () => {
    previousColorScheme.legendMap.active = '已初始化图例';
    previousColorScheme.colorMap.active = '#123456';
  };
  await runtime.prepareInitialColorScheme('default');
  const initialLegend = publishedLegends[0];
  assert.ok(initialLegend?.some((entry) => entry.lineType === 'active' && entry.color === '#123456'));

  await assert.rejects(
    runtime.switchColorScheme('direct'),
    /图层切换失败，已恢复原图层/
  );

  assert.equal(rebuildAttempts, 2);
  assert.equal(jsonConfig.value.colorScheme, 'default');
  assert.equal(config.config, previousConfigReference);
  assert.equal(config.colorScheme, previousColorScheme);
  assert.equal(detailedVisible, true);
  assert.equal(simplifiedVisible, false);
  assert.equal(mapRuntime.isRebuildingStyleLayers, false);
  assert.equal(tickerRunning, true);
  assert.ok(refreshCount > 0);
  assert.deepEqual(publishedLegends.at(-1), initialLegend, 'failed rebuild must restore the initialized legend');

  await runtime.switchColorScheme('direct');
  assert.equal(jsonConfig.value.colorScheme, 'direct');
  assert.deepEqual(publishedLegends.at(-1), Object.entries(config.colorScheme.legendMap).map(([lineType, description]) => ({
    lineType, description, color: config.colorScheme.colorMap[lineType] || config.colorScheme.colorMap.unnamed || '#aaa',
  })));
});

test('location startup errors are rethrown and exposed as structured state', async () => {
  const adapter: GeolocationAdapter = {
    watchPosition: async () => {
      throw new GeolocationAdapterError(
        'permission-denied',
        '定位权限被拒绝，请允许位置访问'
      );
    },
    clearWatch: async () => undefined,
  };
  const controller = new LocationController({
    CF: { locationStyle: () => undefined } as unknown as MapStyleFactory,
    geolocationAdapter: adapter,
  });
  const states = [controller.getState()];
  const unsubscribe = controller.subscribeState((state) => states.push(state));

  await assert.rejects(controller.toggle(), /定位权限被拒绝/);

  assert.equal(controller.isLocating, false);
  assert.equal(controller.getLastError()?.code, 'permission-denied');
  assert.equal(states.at(-1)?.isLocating, false);
  assert.equal(states.at(-1)?.lastError?.code, 'permission-denied');
  unsubscribe();
  await controller.destroy();
});

test('temporary location errors keep the live watch active and recover on the next position', async () => {
  let positionCallback: ((position: LocationPosition | null, error?: Error) => void) | null = null;
  const clearedWatchIds: string[] = [];
  const adapter: GeolocationAdapter = {
    watchPosition: async (_options, callback) => {
      positionCallback = callback;
      return 'watch-42';
    },
    clearWatch: async (watchId) => {
      clearedWatchIds.push(watchId);
    },
  };
  const controller = new LocationController({
    CF: { locationStyle: () => undefined } as unknown as MapStyleFactory,
    geolocationAdapter: adapter,
  });
  const states: Array<{ isLocating: boolean; errorCode: string | null }> = [];
  controller.subscribeState((state) => {
    states.push({
      isLocating: state.isLocating,
      errorCode: state.lastError?.code || null,
    });
  });

  assert.equal(await controller.toggle(), true);
  assert.ok(positionCallback);
  const callback = positionCallback as (position: LocationPosition | null, error?: Error) => void;
  callback(null, new GeolocationAdapterError('timeout', '获取位置超时，请重试'));
  await Promise.resolve();

  assert.equal(controller.isLocating, true);
  assert.deepEqual(clearedWatchIds, []);
  assert.equal(controller.getLastError()?.code, 'timeout');
  assert.deepEqual(states.at(-1), {
    isLocating: true,
    errorCode: 'timeout',
  });

  callback({ coords: { latitude: 31.2, longitude: 121.5, accuracy: 8 } });
  assert.equal(controller.getLastError(), null);
  assert.equal(controller.getLayer().getVisible(), true);
  await controller.destroy();
  assert.deepEqual(clearedWatchIds, ['watch-42']);
});

test('asynchronous permission errors still stop and clear the live location watch', async () => {
  let positionCallback: ((position: LocationPosition | null, error?: Error) => void) | null = null;
  const clearedWatchIds: string[] = [];
  const controller = new LocationController({
    CF: { locationStyle: () => undefined } as unknown as MapStyleFactory,
    geolocationAdapter: {
      watchPosition: async (_options, callback) => {
        positionCallback = callback;
        return 'watch-denied';
      },
      clearWatch: async (watchId) => {
        clearedWatchIds.push(watchId);
      },
    },
  });

  assert.equal(await controller.toggle(), true);
  assert.ok(positionCallback);
  const callback = positionCallback as (position: LocationPosition | null, error?: Error) => void;
  callback(null, new GeolocationAdapterError('permission-denied', '定位权限已被撤销'));
  await Promise.resolve();

  assert.equal(controller.isLocating, false);
  assert.equal(controller.getLastError()?.code, 'permission-denied');
  assert.deepEqual(clearedWatchIds, ['watch-denied']);
  await controller.destroy();
});

test('live location tracking follows until drag, resumes on click, and stops on the next click', async () => {
  let positionCallback: ((position: LocationPosition | null, error?: Error) => void) | null = null;
  let pointerDragHandler: (() => void) | null = null;
  let receivedOptions: Parameters<GeolocationAdapter['watchPosition']>[0] | null = null;
  const receivedHeadings: Array<number | null | undefined> = [];
  const receivedSpeeds: Array<number | null | undefined> = [];
  const centeredCoordinates: number[][] = [];
  const zoomLevels: number[] = [];
  const clearedWatchIds: string[] = [];
  let zoom = 6;
  const adapter: GeolocationAdapter = {
    watchPosition: async (options, callback) => {
      receivedOptions = options;
      positionCallback = callback;
      return 'watch-live';
    },
    clearWatch: async (watchId) => { clearedWatchIds.push(watchId); },
  };
  const controller = new LocationController({
    CF: {
      locationStyle: (heading?: number | null, speedKmh?: number | null) => {
        receivedHeadings.push(heading);
        receivedSpeeds.push(speedKmh);
        return undefined;
      },
    } as unknown as MapStyleFactory,
    geolocationAdapter: adapter,
  });
  controller.attachToMap({
    on: (_eventName: string, listener: () => void) => {
      pointerDragHandler = listener;
      return undefined;
    },
    un: () => undefined,
    getView: () => ({
      getZoom: () => zoom,
      setCenter: (coordinates: number[]) => { centeredCoordinates.push(coordinates); },
      setZoom: (nextZoom: number) => {
        zoom = nextZoom;
        zoomLevels.push(nextZoom);
      },
    }),
  } as unknown as OLMap);

  assert.equal(await controller.toggle(), true);
  assert.deepEqual(receivedOptions, {
    enableHighAccuracy: true,
    maximumAge: 0,
  });
  assert.ok(positionCallback);
  const callback = positionCallback as (position: LocationPosition | null, error?: Error) => void;
  callback({
    coords: { latitude: 31.2, longitude: 121.5, accuracy: 6, heading: null, speed: null },
    timestamp: 1000,
  });
  zoom = 5;
  callback({
    coords: { latitude: 31.2, longitude: 121.501, accuracy: 6, heading: null, speed: null },
    timestamp: 2000,
  });
  assert.ok(pointerDragHandler);
  const dragMap = pointerDragHandler as () => void;
  dragMap();
  assert.equal(controller.getState().mode, 'free');
  callback({
    coords: { latitude: 31.2, longitude: 121.502, accuracy: 6, heading: 90, speed: 10 },
    timestamp: 3000,
  });

  assert.equal(receivedHeadings[0], null);
  assert.ok(typeof receivedHeadings[1] === 'number');
  assert.ok(Math.abs((receivedHeadings[1] as number) - 90) < 0.01);
  assert.equal(receivedHeadings[2], 90);
  assert.equal(receivedSpeeds[0], null);
  assert.ok((receivedSpeeds[1] || 0) > 300);
  assert.equal(receivedSpeeds[2], 36);
  assert.equal(centeredCoordinates.length, 2);
  assert.deepEqual(zoomLevels, [12]);
  assert.equal(controller.getLayer().getVisible(), true);

  assert.equal(await controller.toggle(), true);
  assert.equal(controller.getState().mode, 'tracking');
  assert.equal(centeredCoordinates.length, 3);
  assert.deepEqual(clearedWatchIds, []);

  assert.equal(await controller.toggle(), false);
  assert.equal(controller.getState().mode, 'off');
  assert.deepEqual(clearedWatchIds, ['watch-live']);
  await controller.destroy();
});

test('location style renders direction and speed below the marker', () => {
  const config = new MapStyleFactory(createRuntimeConfig());
  const northStyles = config.locationStyle(0, 36.4);
  const eastStyles = config.locationStyle(90);
  const stationaryStyles = config.locationStyle(null, 5);

  assert.ok(Array.isArray(stationaryStyles));
  assert.ok(Array.isArray(northStyles));
  assert.ok(Array.isArray(eastStyles));
  assert.equal(northStyles[2]?.getImage()?.getRotation(), 0);
  assert.equal(eastStyles[2]?.getImage()?.getRotation(), Math.PI / 2);

  const renderedTexts: Array<{ text: string; x: number; y: number }> = [];
  let roundedCornerCount = 0;
  const context = {
    save: () => undefined,
    beginPath: () => undefined,
    moveTo: () => undefined,
    lineTo: () => undefined,
    quadraticCurveTo: () => { roundedCornerCount += 1; },
    closePath: () => undefined,
    fill: () => undefined,
    stroke: () => undefined,
    fillText: (text: string, x: number, y: number) => {
      renderedTexts.push({ text, x, y });
    },
    restore: () => undefined,
  } as unknown as CanvasRenderingContext2D;
  const movingBadgeRenderer = northStyles[1]?.getRenderer();
  const stationaryBadgeRenderer = stationaryStyles[1]?.getRenderer();

  assert.ok(movingBadgeRenderer);
  assert.ok(stationaryBadgeRenderer);
  movingBadgeRenderer([100, 100], { context, pixelRatio: 1 } as never);
  stationaryBadgeRenderer([100, 100], { context, pixelRatio: 1 } as never);
  assert.equal(roundedCornerCount, 8);
  assert.deepEqual(renderedTexts, [
    { text: '36 km/h', x: 100, y: 123 },
    { text: '5.0 km/h', x: 100, y: 123 },
  ]);
});

test('stale location callbacks cannot mutate a stopped or replacement watch', async () => {
  const callbacks: Array<(position: LocationPosition | null, error?: Error) => void> = [];
  const clearedWatchIds: string[] = [];
  let watchSequence = 0;
  const adapter: GeolocationAdapter = {
    watchPosition: async (_options, callback) => {
      callbacks.push(callback);
      watchSequence += 1;
      return `watch-${watchSequence}`;
    },
    clearWatch: async (watchId) => {
      clearedWatchIds.push(watchId);
    },
  };
  const controller = new LocationController({
    CF: { locationStyle: () => undefined } as unknown as MapStyleFactory,
    geolocationAdapter: adapter,
  });

  assert.equal(await controller.toggle(), true);
  await controller.stop();
  assert.equal(await controller.toggle(), true);

  callbacks[0]?.(null, new GeolocationAdapterError('timeout', '旧监听超时'));
  callbacks[0]?.({ coords: { latitude: 31.2, longitude: 121.5 } });
  await Promise.resolve();

  assert.equal(controller.isLocating, true);
  assert.equal(controller.watchId, 'watch-2');
  assert.equal(controller.getLastError(), null);
  assert.equal(controller.getLayer().getVisible(), false);
  assert.deepEqual(clearedWatchIds, ['watch-1']);

  await controller.destroy();
  assert.deepEqual(clearedWatchIds, ['watch-1', 'watch-2']);
});
