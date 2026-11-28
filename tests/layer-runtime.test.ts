import type { RuntimeConfig } from '../src/map/config/runtimeConfig.ts';
import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import Polygon from 'ol/geom/Polygon.js';
import Point from 'ol/geom/Point.js';
import LineString from 'ol/geom/LineString.js';
import MultiLineString from 'ol/geom/MultiLineString.js';
import Style from 'ol/style/Style.js';
import Circle from 'ol/style/Circle.js';
import View from 'ol/View.js';
import Feature from 'ol/Feature.js';
import type OLMap from 'ol/Map.js';
import type VectorLayer from 'ol/layer/Vector.js';

import {
  buildCartoBasemapUrl,
  MapStyleFactory,
} from '../src/map/styles/styleFactory.ts';
import {
  createStationPointLayerRuntime,
} from '../src/map/layers/stationPointLayers.ts';
import {
  createLayerRuntime,
  ensureDetailedLineFeaturesForExtent,
  getDetailedLineLayer,
  resetDetailedLineLayerBuildState,
} from '../src/map/layers/layerRuntime.ts';
import { getSimplifiedLineLayer } from '../src/map/layers/simplifiedLineLayer.ts';
import type { LayerCoreRuntime, LayerRuntimeState } from '../src/map/layers/layerTypes.ts';
import { createStyleLayerRuntime } from '../src/map/runtime/styleLayerRuntime.ts';

/** 功能：让原有客运几何/样式测试立即生成全部细节，仅适配测试调用。 */
function getPointLayer(core: LayerCoreRuntime, state: LayerRuntimeState, config: MapStyleFactory): VectorLayer[] {
  return createStationPointLayerRuntime(core, state, config, { includeNonPassengerPoints: false }).pointLayers;
}

/** 功能：用默认 eager runtime 验证非客运点，不保留生产中的重复工厂。 */
function getNonPassengerRailwayPointLayer(core: LayerCoreRuntime, config: MapStyleFactory): VectorLayer {
  return createStationPointLayerRuntime(core, createLayerRuntime(), config).nonPassengerLayer;
}

/** 功能：以可手动推进的帧队列检查懒构建、取消和卸载；测试结束恢复原 window。 */
function stubPointBuildFrames(context: TestContext) {
  const previousWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
  const frames = new Map<number, FrameRequestCallback>();
  let nextFrameId = 0;
  Object.defineProperty(globalThis, 'window', { configurable: true, value: {
    requestAnimationFrame: (callback: FrameRequestCallback) => {
      frames.set(++nextFrameId, callback);
      return nextFrameId;
    },
    cancelAnimationFrame: (id: number) => frames.delete(id),
  } });
  context.after(() => {
    if (previousWindow) Object.defineProperty(globalThis, 'window', previousWindow);
    else Reflect.deleteProperty(globalThis, 'window');
  });
  const runNext = (): void => {
    const [id, callback] = frames.entries().next().value || [];
    assert.ok(callback);
    frames.delete(id!);
    callback(0);
  };
  const drain = (): void => {
    let count = 0;
    while (frames.size) { assert.ok(++count < 200, 'point construction must finish'); runNext(); }
  };
  return { frames, runNext, drain };
}

/** 功能：创建超过单批上限的站区数据；甲站在高铁范围排除，乙站在高铁范围提升层级。 */
function createLazyPointCore(): LayerCoreRuntime {
  return { rail: {
    data: { ways: [] }, waysMap: new Map(), nodesArray: [[0, 0], [100, 0]],
    stationsById: new Map([
      ['CR:甲站', {
        id: 'CR:甲站', name: '甲站', pos: [0, 0], nodes: [0], display_all: 0, display_highspeed: -1,
        platformOutlines: Array.from({ length: 900 }, (_, index) => [[index, 0], [index, 10]]),
      }],
      ['CR:乙站', {
        id: 'CR:乙站', name: '乙站', pos: [100, 0], nodes: [1], display_all: 200, display_highspeed: 400,
        buildingOutline: [[100, 0], [110, 0], [110, 10], [100, 0]],
      }],
      ['CR:隐藏站', { id: 'CR:隐藏站', name: '隐藏站', pos: [200, 0], display_all: -1, display_highspeed: -1 }],
    ]),
    nonPassengerRailwayPoints: Object.fromEntries(Array.from({ length: 600 }, (_, index) => [
      `OSM:${index}`, { id: `OSM:${index}`, name: `测试所${index}`, pos: [index, 100] as [number, number] },
    ])),
  } };
}

function createRuntimeConfig(): RuntimeConfig {
  return {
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
      stationOutline: {
        fill: 'rgba(37, 99, 235, 0.12)',
        stroke: 'rgba(29, 78, 216, 0.72)',
      },
      trainStationBuildingOutline: {
        fill: 'rgba(234, 88, 12, 0.16)',
        stroke: 'rgba(194, 65, 12, 0.76)',
      },
      text: { fill: 'black', stroke: 'white' },
    },
  };
}

test('CARTO basemap URL appends and encodes the configured API key', () => {
  assert.equal(
    buildCartoBasemapUrl('  key with spaces  '),
    'https://basemaps.cartocdn.com/light_nolabels/{z}/{x}/{y}.png?key=key%20with%20spaces',
  );
  assert.equal(
    buildCartoBasemapUrl('   '),
    'https://basemaps.cartocdn.com/light_nolabels/{z}/{x}/{y}.png',
  );
});

test('detailed line construction deduplicates viewport requests and cancels stale queued work', (context) => {
  const previousWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
  const frames = new Map<number, FrameRequestCallback>();
  let nextFrameId = 0;
  Object.defineProperty(globalThis, 'window', { configurable: true, value: {
    requestAnimationFrame: (callback: FrameRequestCallback) => {
      frames.set(++nextFrameId, callback);
      return nextFrameId;
    },
    cancelAnimationFrame: (frameId: number) => frames.delete(frameId),
  } });
  context.after(() => {
    if (previousWindow) Object.defineProperty(globalThis, 'window', previousWindow);
    else Reflect.deleteProperty(globalThis, 'window');
  });
  const ways: LayerCoreRuntime['rail']['data']['ways'] = [0, 1_000_000].map((x, index) => ({
    tags: { name: `测试线${index}`, usage: 'main' },
    len: 10,
    endpos: [[index * 2, 0], [index * 2 + 1, 180]],
    ways: [{ nodes: [[x, 0], [x + 10, 0]], tag: 'N' }],
  }));
  const core: LayerCoreRuntime = { rail: {
    data: { ways }, waysMap: new Map(ways.map((way, index) => [index, way])),
    nodesArray: [], stationsById: new Map(),
  } };
  const state = createLayerRuntime();
  const config = new MapStyleFactory(createRuntimeConfig());
  const simplifiedLayer = getSimplifiedLineLayer(core, state, config);
  assert.equal(simplifiedLayer.getSource()?.getFeatures().length, 2);
  const detailedLayer = getDetailedLineLayer(state);
  let batchCount = 0;
  const onBatch = (): void => { batchCount += 1; };
  const extent: [number, number, number, number] = [-10, -10, 20, 10];
  assert.deepEqual(ensureDetailedLineFeaturesForExtent(core, state, config, extent, { onBatch }), {
    queuedCount: 1, pendingCount: 1,
  });
  assert.deepEqual(ensureDetailedLineFeaturesForExtent(core, state, config, extent, { onBatch }), {
    queuedCount: 0, pendingCount: 1,
  });
  assert.equal(frames.size, 1);
  const frame = [...frames.values()][0];
  frames.clear();
  assert.ok(frame);
  frame(0);
  assert.equal(detailedLayer.getSource()?.getFeatures().length, 1);
  assert.equal(state.featureMap.DL.get(0)?.length, 1);
  assert.equal(batchCount, 1);
  assert.deepEqual(ensureDetailedLineFeaturesForExtent(core, state, config, extent), {
    queuedCount: 0, pendingCount: 0,
  });

  ensureDetailedLineFeaturesForExtent(core, state, config, [999_990, -10, 1_000_020, 10], { onBatch });
  assert.equal(frames.size, 1);
  resetDetailedLineLayerBuildState(state);
  assert.equal(frames.size, 0);
  assert.equal(state.detailedBuildQueue.length, 0);
  assert.equal(detailedLayer.getSource()?.getFeatures().length, 0);
  assert.equal(batchCount, 1);
});

test('station point layers render above non-passenger railway point labels', () => {
  const core = {
    rail: {
      data: { ways: [] },
      waysMap: new Map(),
      nodesArray: [],
      stationsById: new Map(),
      nonPassengerRailwayPoints: {},
    },
  };
  const config = new MapStyleFactory(createRuntimeConfig());
  const stationLayers = getPointLayer(core, createLayerRuntime(), config);
  const nonPassengerLayer = getNonPassengerRailwayPointLayer(core, config);
  const nonPassengerZIndex = nonPassengerLayer.getZIndex();

  assert.equal(typeof nonPassengerZIndex, 'number');
  assert.ok(stationLayers.length > 0);
  stationLayers.forEach((stationLayer) => {
    assert.ok((stationLayer.getZIndex() ?? 0) > (nonPassengerZIndex ?? 0));
  });
});

test('hidden station details and non-passenger points build in cancellable batches with eager-equivalent geometry', (context) => {
  const { frames, runNext, drain } = stubPointBuildFrames(context);
  const core = createLazyPointCore();
  const state = createLayerRuntime();
  const config = new MapStyleFactory(createRuntimeConfig());
  const runtime = createStationPointLayerRuntime(core, state, config, { deferDetails: true });
  const detailSource = runtime.pointLayers[0]?.getSource();
  const nonPassengerSource = runtime.nonPassengerLayer.getSource();
  assert.equal(state.featureMap.P.size, 3, 'the full search/highlight index includes scope-hidden stations');
  assert.ok(state.featureMap.P.get('CR:隐藏站')?.clone().getGeometry() instanceof Point);
  assert.equal(detailSource?.getFeatures().length, 1, 'only the indexed station main point is created initially');
  assert.equal(nonPassengerSource?.getFeatures().length, 0);
  assert.equal(frames.size, 0);

  runtime.pointLayers[0]?.setVisible(true);
  runtime.nonPassengerLayer.setVisible(true);
  assert.equal(frames.size, 1);
  runNext();
  const builtCount = (detailSource?.getFeatures().length ?? 0) - 1 + (nonPassengerSource?.getFeatures().length ?? 0);
  assert.ok(builtCount > 0 && builtCount <= 400, 'a frame cannot create the entire hidden dataset');
  const staleCallback = [...frames.values()][0];
  assert.ok(staleCallback);
  runtime.pointLayers[0]?.setVisible(false);
  runtime.nonPassengerLayer.setVisible(false);
  assert.equal(frames.size, 0);
  staleCallback(0);
  assert.equal((detailSource?.getFeatures().length ?? 0) - 1 + (nonPassengerSource?.getFeatures().length ?? 0), builtCount);

  const pausedNonPassengerCount = nonPassengerSource?.getFeatures().length;
  runtime.pointLayers[0]?.setVisible(true);
  drain();
  assert.equal(nonPassengerSource?.getFeatures().length, pausedNonPassengerCount, 'hidden non-passenger points stay paused');
  runtime.nonPassengerLayer.setVisible(true);
  drain();
  const eager = createStationPointLayerRuntime(core, createLayerRuntime(), config);
  const featureSummary = (layer: VectorLayer): string[] => (layer.getSource()?.getFeatures() || []).map((feature) => {
    const geometry = feature.getGeometry();
    assert.ok(geometry instanceof Point || geometry instanceof LineString || geometry instanceof Polygon || geometry?.getType() === 'MultiPoint');
    return JSON.stringify([feature.get('id'), feature.get('name'), feature.get('outlineSource'), geometry?.getType(),
      (geometry as Point | LineString | Polygon).getCoordinates()]);
  }).sort();
  runtime.pointLayers.forEach((layer, index) => assert.deepEqual(featureSummary(layer), featureSummary(eager.pointLayers[index]!)));
  assert.deepEqual(featureSummary(runtime.nonPassengerLayer), featureSummary(eager.nonPassengerLayer));
  assert.equal(detailSource?.getFeatures().length, 904);
  assert.equal(nonPassengerSource?.getFeatures().length, 600);

  runtime.dispose();
  runtime.pointLayers[0]?.setVisible(false);
  runtime.pointLayers[0]?.setVisible(true);
  runtime.nonPassengerLayer.setVisible(false);
  runtime.nonPassengerLayer.setVisible(true);
  assert.equal(frames.size, 0, 'disposed layer visibility cannot restart a queue');
  eager.dispose();
});

test('station refresh reuses features and geometry while pending scope changes filter both existing and future details', (context) => {
  const { frames, runNext, drain } = stubPointBuildFrames(context);
  const core = createLazyPointCore();
  const firstState = createLayerRuntime();
  const config = new MapStyleFactory(createRuntimeConfig());
  const runtime = createStationPointLayerRuntime(core, firstState, config, { deferDetails: true });
  const originalFeature = firstState.featureMap.P.get('CR:甲站');
  const originalGeometry = originalFeature?.getGeometry();
  runtime.pointLayers[0]?.setVisible(true);
  runNext();
  const originalOutline = runtime.pointLayers[0]?.getSource()?.getFeatures().find((feature) => feature.get('outlineSource'));
  assert.ok(originalOutline);
  const originalOutlineGeometry = originalOutline.getGeometry();
  const originalStyle = originalOutline.getStyle();
  let sourceMembershipChanges = 0;
  runtime.pointLayers.forEach((layer) => {
    layer.getSource()?.on('addfeature', () => { sourceMembershipChanges += 1; });
    layer.getSource()?.on('removefeature', () => { sourceMembershipChanges += 1; });
  });
  config.config.pointcolors.stationOutline = { fill: '#800080', stroke: '#800080' };
  const recoloredState = createLayerRuntime();
  runtime.refresh(recoloredState, config);
  assert.strictEqual(recoloredState.featureMap.P.get('CR:甲站'), originalFeature);
  assert.strictEqual(originalFeature?.getGeometry(), originalGeometry);
  assert.strictEqual(originalOutline.getGeometry(), originalOutlineGeometry);
  assert.notStrictEqual(originalOutline.getStyle(), originalStyle);
  assert.equal(sourceMembershipChanges, 0, 'same scope changes styles without rebuilding the spatial sources');

  config.colorScheme.stationDisplayField = 'display_highspeed';
  const scopedState = createLayerRuntime();
  runtime.refresh(scopedState, config);
  assert.equal(scopedState.featureMap.P.size, 3);
  assert.strictEqual(scopedState.featureMap.P.get('CR:甲站'), originalFeature);
  assert.ok(runtime.pointLayers[7]?.getSource()?.hasFeature(scopedState.featureMap.P.get('CR:乙站')!));
  drain();
  assert.equal(frames.size, 0);
  const scopedFeatures = runtime.pointLayers.flatMap((layer) => layer.getSource()?.getFeatures() || []);
  assert.ok(scopedFeatures.every((feature) => feature.get('id') !== 'CR:甲站' && feature.get('name') !== '甲站'));
  assert.equal(runtime.pointLayers[0]?.getSource()?.getFeatures().length, 2, 'only the eligible station building and nodes remain');
  const newOutline = runtime.pointLayers[0]?.getSource()?.getFeatures().find((feature) => feature.get('outlineSource'));
  assert.ok(newOutline?.getStyle() instanceof Style);
  assert.equal((newOutline?.getStyle() as Style).getFill()?.getColor(), '#800080', 'future batches use the current configuration');

  config.colorScheme.stationDisplayField = 'display_all';
  runtime.refresh(createLayerRuntime(), config);
  assert.ok(runtime.pointLayers[0]?.getSource()?.hasFeature(originalOutline));
  drain();
  assert.equal(runtime.pointLayers[0]?.getSource()?.getFeatures().length, 904, 'the paused iterator resumes without duplicating cached geometry');
  const restoredOutline = runtime.pointLayers[0]?.getSource()?.getFeatures().find((feature) => feature === originalOutline);
  assert.strictEqual(restoredOutline?.getGeometry(), originalOutlineGeometry);
  runtime.dispose();
});

test('style layer rebuild preserves station features through rollback and disposes queues on teardown', async (context) => {
  const { frames, drain } = stubPointBuildFrames(context);
  const mounted = new Set<VectorLayer>();
  let zoom = 6;
  let failPointMount = false;
  const mapRuntime = {
    olmap: {
      addLayer: (layer: VectorLayer) => {
        if (failPointMount && layer.getZIndex() === 22) {
          failPointMount = false;
          throw new Error('point layer mount failed');
        }
        assert.ok(!mounted.has(layer));
        mounted.add(layer);
      },
      removeLayer: (layer: VectorLayer) => mounted.delete(layer),
      getView: () => ({ getZoom: () => zoom }),
    } as unknown as OLMap,
    compressed_Linelayers: null as VectorLayer[] | null,
    Pointlayers: null as VectorLayer[] | null,
    nonPassengerRailwayPointLayer: null as VectorLayer | null,
    resetHighlight: () => undefined,
    clearStyleLayerRefs: (): void => {
      mapRuntime.compressed_Linelayers = null;
      mapRuntime.Pointlayers = [];
      mapRuntime.nonPassengerRailwayPointLayer = null;
    },
    setLineLayers: (layers: VectorLayer[] | null): void => { mapRuntime.compressed_Linelayers = layers; },
    setPointLayers: (layers: VectorLayer[] | null): void => { mapRuntime.Pointlayers = layers; },
    setNonPassengerRailwayPointLayer: (layer: VectorLayer | null): void => { mapRuntime.nonPassengerRailwayPointLayer = layer; },
    attachLayerState: () => undefined,
  };
  const core = createLazyPointCore();
  const previousConfig = new MapStyleFactory(createRuntimeConfig());
  let config = previousConfig;
  let state = createLayerRuntime();
  let paintCount = 0;
  let failOnPaint = -1;
  const runtime = createStyleLayerRuntime({
    coreService: { get: () => core }, configService: { get: () => config }, mapService: { get: () => mapRuntime },
    layerStateService: { get: () => state, set: (value) => { state = value; return value; } },
    updateLoadingStatusText: () => undefined, logElapsed: () => undefined,
    waitForNextPaint: async () => {
      if (++paintCount === failOnPaint) throw new Error('paint failed after station refresh');
    },
  });
  await runtime.mountStyleLayers();
  assert.equal(mounted.size, 11);
  assert.equal(state.featureMap.P.size, 3);
  assert.equal(mapRuntime.Pointlayers?.[0]?.getSource()?.getFeatures().length, 1);
  assert.equal(mapRuntime.nonPassengerRailwayPointLayer?.getSource()?.getFeatures().length, 0);
  assert.equal(frames.size, 0);
  const stationLayer = mapRuntime.Pointlayers?.[0];
  const stationFeature = state.featureMap.P.get('CR:甲站');
  const nonPassengerLayer = mapRuntime.nonPassengerRailwayPointLayer;
  zoom = 11;
  stationLayer?.setVisible(true);
  nonPassengerLayer?.setVisible(true);
  drain();
  const nonPassengerFeature = nonPassengerLayer?.getSource()?.getFeatures()[0];

  config = new MapStyleFactory(createRuntimeConfig());
  config.colorScheme.stationDisplayField = 'display_highspeed';
  config.config.pointcolors.node = 'red';
  failOnPaint = paintCount + 4;
  await assert.rejects(runtime.rebuildStyleLayers(), /paint failed after station refresh/);
  assert.strictEqual(mapRuntime.Pointlayers?.[0], stationLayer);
  assert.strictEqual(state.featureMap.P.get('CR:甲站'), stationFeature);
  assert.ok(!stationLayer?.getSource()?.hasFeature(stationFeature!));
  assert.equal(mounted.size, 11);

  config = previousConfig;
  await runtime.rebuildStyleLayers();
  drain();
  assert.strictEqual(mapRuntime.Pointlayers?.[0], stationLayer);
  assert.strictEqual(state.featureMap.P.get('CR:甲站'), stationFeature);
  assert.ok(stationLayer?.getSource()?.hasFeature(stationFeature!));
  assert.strictEqual(mapRuntime.nonPassengerRailwayPointLayer, nonPassengerLayer);
  assert.ok(nonPassengerLayer?.getSource()?.hasFeature(nonPassengerFeature!));
  const nonPassengerStyle = nonPassengerFeature?.getStyle();
  assert.ok(nonPassengerStyle instanceof Style);
  assert.equal((nonPassengerStyle.getImage() as Circle).getFill()?.getColor(), 'black');
  assert.equal(mounted.size, 11);

  runtime.disposeMountedStyleLayers();
  runtime.releaseLayerRuntimeState(state);
  runtime.resetMountedStyleLayerRefs();
  assert.equal(mounted.size, 0);
  assert.equal(state.featureMap.P.size, 0);
  assert.equal(stationLayer?.getSource(), null);
  stationLayer?.setVisible(false);
  stationLayer?.setVisible(true);
  assert.equal(frames.size, 0);

  zoom = 6;
  runtime.initializeLayerRuntimeState();
  failPointMount = true;
  await assert.rejects(runtime.mountStyleLayers(), /point layer mount failed/);
  const partiallyMountedPointLayer = mapRuntime.Pointlayers?.[0];
  assert.equal(mounted.size, 2);
  await runtime.rebuildStyleLayers();
  assert.equal(mounted.size, 11, 'a partial point mount is recreated and fully attached on retry');
  assert.notStrictEqual(mapRuntime.Pointlayers?.[0], partiallyMountedPointLayer);
  assert.equal(partiallyMountedPointLayer?.getSource(), null);
  runtime.disposeMountedStyleLayers();
  runtime.releaseLayerRuntimeState(state);
  runtime.resetMountedStyleLayerRefs();
});

test('simplified lines skip excluded color lookups while retaining scoped and deleted-way rules', () => {
  const ways: LayerCoreRuntime['rail']['data']['ways'] = [
    { name: '主线', usage: 'main' },
    { name: '', usage: 'main' },
    { name: '侧线', usage: 'yard' },
    { name: '删除线', usage: 'main' },
    { name: '范围外', usage: 'branch' },
  ].map((tags, index) => ({
    tags, len: 10, del: index === 3,
    endpos: [[index * 2, 0], [index * 2 + 1, 180]],
    ways: [{ nodes: [[index * 100, 0], [index * 100 + 10, 0]], tag: 'N' }],
  }));
  const core: LayerCoreRuntime = { rail: {
    data: { ways }, waysMap: new Map(ways.map((way, index) => [index, way])),
    nodesArray: [], stationsById: new Map(),
  } };
  const config = new MapStyleFactory(createRuntimeConfig());
  const resolvedNames: string[] = [];
  config.colorScheme.getLineType = (way) => {
    const name = String(way?.tags.name || '');
    resolvedNames.push(name);
    return name === '范围外' ? null : 'normal';
  };

  const readLineNames = () => getSimplifiedLineLayer(core, createLayerRuntime(), config)
    .getSource()?.getFeatures().map((feature) => feature.get('id')).sort();
  assert.deepEqual(readLineNames(), ['主线']);
  assert.deepEqual(resolvedNames, ['主线', '范围外']);

  config.colorScheme.includeDeletedWaysInSimplifiedLayer = true;
  resolvedNames.length = 0;
  assert.deepEqual(readLineNames(), ['主线', '删除线']);
  assert.deepEqual(resolvedNames, ['主线', '删除线', '范围外']);
});

test('both line layers preserve mixed speed colors and join only continuous same-color geometry', (context) => {
  const frames = stubPointBuildFrames(context);
  const ways: LayerCoreRuntime['rail']['data']['ways'] = [
    {
      tags: { name: '测试线', usage: 'main', maxspeed: '250' },
      segmentMaxspeeds: ['160', '170', '250', null, '160'],
      len: 5, endpos: [[1, 0], [2, 180]],
      ways: [
        { nodes: [[10, 0], [20, 0]], tag: 'N' },
        { nodes: [[20, 0], [30, 0]], tag: 'N' },
        { nodes: [[30, 0], [40, 0]], tag: 'B' },
        { nodes: [[40, 0], [50, 0]], tag: 'N' },
        { nodes: [[50, 0], [60, 0]], tag: 'N' },
      ],
    },
    {
      tags: { name: '测试线', usage: 'main', maxspeed: '160' },
      len: 1, endpos: [[1, 180], [0, 0]],
      ways: [{ nodes: [[10, 0], [0, 0]], tag: 'N' }],
    },
  ];
  const core: LayerCoreRuntime = { rail: {
    data: { ways }, waysMap: new Map(ways.map((way, index) => [index, way])),
    nodesArray: [], stationsById: new Map(),
  } };
  const config = new MapStyleFactory({ ...createRuntimeConfig(), colorScheme: 'maxspeed' });
  const state = createLayerRuntime();
  const lowSpeed = 'max_speed_level_7';
  const highSpeed = 'max_speed_level_11';
  const unknownSpeed = 'max_speed_level_0';
  const simplified = getSimplifiedLineLayer(core, state, config);
  const simplifiedCoordinates = Object.fromEntries(simplified.getSource()!.getFeatures().map(feature => [
    feature.get('color'), (feature.getGeometry() as MultiLineString).getCoordinates(),
  ]));
  assert.deepEqual(simplifiedCoordinates, {
    [`${lowSpeed}/N`]: [[[30, 0], [20, 0], [10, 0], [0, 0]], [[50, 0], [60, 0]]],
    [`${highSpeed}/N`]: [[[30, 0], [40, 0]]],
    [`${unknownSpeed}/N`]: [[[40, 0], [50, 0]]],
  });

  const detailed = getDetailedLineLayer(state);
  ensureDetailedLineFeaturesForExtent(core, state, config, [-1, -1, 61, 1]);
  frames.drain();
  assert.equal(detailed.getSource()?.getFeatures().length, 6);
  assert.deepEqual(state.featureMap.DL.get(0)?.map(feature => feature.get('color')), [
    `${lowSpeed}/N`, `${lowSpeed}/N`, `${highSpeed}/B`, `${unknownSpeed}/N`, `${lowSpeed}/N`,
  ]);
  assert.equal(state.featureMap.DL.get(1)?.[0]?.get('color'), `${lowSpeed}/N`);
});

test('simplified line geometry preserves reversed segments, joins, empty paths and Core ownership', () => {
  const segments: unknown[][] = [
    [[[0, 0], [1, 0], [2, 0]], [[NaN, 0], [2, 0], [3, 0], null, [4, 0]], [], [[4, 0]]],
    [[[4, 0], [5, 0], [5, 0]], [[5, 0], [6, 0]]],
    [[[20, 0], [21, 0]]],
    [[null, [Infinity, 0]], undefined, [[7, 0]]],
    [[[6, 0]]],
  ];
  const ways = segments.map((parts, index) => ({
    tags: { name: '拼接线', usage: 'main' }, len: 10,
    endpos: [[index * 2, 0], [index * 2 + 1, 180]],
    ways: parts.map((nodes) => ({ nodes, tag: 'N' })),
  })) as LayerCoreRuntime['rail']['data']['ways'];
  for (const way of ways) {
    for (const segment of way.ways) {
      if (!Array.isArray(segment.nodes)) continue;
      for (const coordinate of segment.nodes) {
        if (Array.isArray(coordinate)) Object.freeze(coordinate);
      }
      Object.freeze(segment.nodes);
    }
  }
  const original = JSON.stringify(ways);
  const core: LayerCoreRuntime = { rail: {
    data: { ways }, waysMap: new Map(ways.map((way, index) => [index, way])),
    nodesArray: [], stationsById: new Map(),
  } };
  const state = createLayerRuntime();
  state.simplifiedRailwaysMap = { 拼接线: { ways: [{ lineType: 'normal', ways: [
    [[0, 0], [404, 0], [1, 0], [4, 0], [3, 1], [2, 0]],
    [[2, 1]],
    [[0, 1], [1, 1]],
    [[404, 0], [3, 1]],
  ] }] } };
  const config = new MapStyleFactory(createRuntimeConfig());
  const build = () => getSimplifiedLineLayer(core, state, config).getSource()!.getFeatures()[0]!.getGeometry();
  const geometry = build();
  assert.ok(geometry instanceof MultiLineString);
  const expected = [
    [0, 1, 2, 3, 4, 5, 5, 6, 20, 21],
    [21, 20],
    [4, 3, 2, 1, 0, 6, 5, 5, 4],
    [],
  ].map((line) => line.map((x) => [x, 0]));
  assert.deepEqual(geometry.getCoordinates(), expected);
  assert.deepEqual(geometry.getEnds(), [20, 24, 42, 42]);
  geometry.translate(100, 200);
  assert.equal(JSON.stringify(ways), original);
  assert.deepEqual((build() as MultiLineString).getCoordinates(), expected);
});

test('station node styles are shared within a build and refreshed after configuration changes', () => {
  const core: LayerCoreRuntime = { rail: {
    data: { ways: [] }, waysMap: new Map(), nodesArray: [[0, 0], [100, 0]],
    stationsById: new Map([
      ['CR:甲站', { id: 'CR:甲站', name: '甲站', pos: [0, 0], nodes: [0] }],
      ['CR:乙站', { id: 'CR:乙站', name: '乙站', pos: [100, 0], nodes: [1] }],
    ]),
  } };
  const config = new MapStyleFactory(createRuntimeConfig());
  const firstState = createLayerRuntime();
  const firstNodes = getPointLayer(core, firstState, config)[0]?.getSource()?.getFeatures()
    .filter((feature) => feature.getGeometry()?.getType() === 'MultiPoint') || [];
  assert.equal(firstNodes.length, 2);
  const firstStyle = firstNodes[0]?.getStyle();
  assert.ok(firstStyle instanceof Style);
  assert.strictEqual(firstStyle, firstNodes[1]?.getStyle());
  assert.notStrictEqual(firstState.featureMap.P.get('CR:甲站')?.getStyle(),
    firstState.featureMap.P.get('CR:乙站')?.getStyle(), 'station label styles remain independent');

  config.config.pointcolors.node = 'red';
  const rebuiltNodes = getPointLayer(core, createLayerRuntime(), config)[0]?.getSource()?.getFeatures()
    .filter((feature) => feature.getGeometry()?.getType() === 'MultiPoint') || [];
  const rebuiltStyle = rebuiltNodes[0]?.getStyle();
  assert.ok(rebuiltStyle instanceof Style);
  assert.notStrictEqual(firstStyle, rebuiltStyle);
  const firstImage = firstStyle.getImage();
  const rebuiltImage = rebuiltStyle.getImage();
  assert.ok(firstImage instanceof Circle);
  assert.ok(rebuiltImage instanceof Circle);
  assert.equal(firstImage.getFill()?.getColor(), 'black');
  assert.equal(rebuiltImage.getFill()?.getColor(), 'red');
});

test('station point features use stable station IDs while preserving display names', () => {
  const core = {
    rail: {
      data: { ways: [] },
      waysMap: new Map(),
      nodesArray: [[0, 0] as [number, number]],
      stationsById: new Map([
        ['TR:臺北', {
          id: 'TR:臺北',
          name: '臺北',
          pos: [0, 0] as [number, number],
          nodes: [0],
        }],
      ]),
      nonPassengerRailwayPoints: {},
    },
  };
  const state = createLayerRuntime();

  getPointLayer(core, state, new MapStyleFactory(createRuntimeConfig()));

  const feature = state.featureMap.P.get('TR:臺北');
  assert.ok(feature);
  assert.equal(feature.get('id'), 'TR:臺北');
  assert.equal(feature.get('name'), '臺北');
});

test('station building outlines render as polygons on the detail point layer', () => {
  const outline: Array<[number, number]> = [
    [0, 0],
    [100, 0],
    [100, 100],
    [0, 0],
  ];
  const relationOutline: Array<Array<[number, number]>> = [
    outline.map(([x, y]): [number, number] => [x + 300, y]),
    [
      [325, 25],
      [350, 25],
      [350, 50],
      [325, 25],
    ],
  ];
  const core = {
    rail: {
      data: { ways: [] },
      waysMap: new Map(),
      nodesArray: [[50, 50] as [number, number]],
      stationsById: new Map([
        ['CR:测试站', {
          id: 'CR:测试站',
          name: '测试站',
          pos: [50, 50] as [number, number],
          nodes: [0],
          display_all: 0,
          buildingOutline: outline,
          platformOutlines: [outline, [[0, 25], [100, 25]] as Array<[number, number]>],
          trainStationBuildingOutlines: [outline.map(([x, y]): [number, number] => [x + 150, y])],
          relationOutlines: [relationOutline],
          trainStationBuildingRelationOutlines: [relationOutline.map((ring) => (
            ring.map(([x, y]): [number, number] => [x + 150, y])
          ))],
        }],
      ]),
      nonPassengerRailwayPoints: {
        'OSM:depot': {
          id: 'OSM:depot',
          name: '测试所',
          pos: [200, 200] as [number, number],
          buildingOutline: outline.map(([x, y]): [number, number] => [x + 150, y + 150]),
          platformOutlines: [outline.map(([x, y]): [number, number] => [x + 150, y + 150])],
          trainStationBuildingOutlines: [outline],
          relationOutlines: [relationOutline],
          trainStationBuildingRelationOutlines: [relationOutline],
        },
      },
    },
  };
  const config = new MapStyleFactory(createRuntimeConfig());
  const pointLayers = getPointLayer(core, createLayerRuntime(), config);
  const passengerFeatures = pointLayers[0]?.getSource()?.getFeatures() || [];
  const outlineFeature = passengerFeatures.find(
    (feature) => feature.get('outlineSource') === 'railway=station/way',
  );

  assert.ok(outlineFeature);
  assert.equal(outlineFeature.get('type'), 'P');
  assert.equal(outlineFeature.get('id'), 'CR:测试站');
  const platformFeature = passengerFeatures.find((feature) => feature.get('outlineSource') === 'railway=platform');
  assert.ok(platformFeature?.getGeometry() instanceof Polygon);
  assert.equal(platformFeature.get('id'), 'CR:测试站');
  assert.ok(passengerFeatures.some((feature) => feature.get('outlineSource') === 'railway=platform'
    && feature.getGeometry() instanceof LineString));
  const view = new View();
  const platformStyleFunction = platformFeature.getStyleFunction();
  assert.ok(platformStyleFunction);
  assert.equal(platformStyleFunction(platformFeature, view.getResolutionForZoom(14.99)), undefined);
  const platformStyle = platformStyleFunction(platformFeature, view.getResolutionForZoom(15));
  assert.ok(platformStyle instanceof Style);
  assert.deepEqual(platformStyle.getFill()?.getColor(), [37, 99, 235, 0.25]);
  assert.deepEqual(platformStyle.getStroke()?.getColor(), [29, 78, 216, 0.5]);

  const stationBuildingFeature = passengerFeatures.find(
    (feature) => feature.get('outlineSource') === 'building=train_station',
  );
  const stationRelationFeature = passengerFeatures.find(
    (feature) => feature.get('outlineSource') === 'railway=station/relation',
  );
  const buildingRelationFeature = passengerFeatures.find(
    (feature) => feature.get('outlineSource') === 'building=train_station/relation',
  );
  const stationBuildingGeometry = stationBuildingFeature?.getGeometry();
  const stationRelationGeometry = stationRelationFeature?.getGeometry();
  assert.ok(stationBuildingGeometry instanceof Polygon);
  assert.ok(stationRelationGeometry instanceof Polygon);
  assert.equal(stationRelationGeometry.getCoordinates().length, 2);

  const stationStyle = outlineFeature.getStyle();
  const buildingStyle = stationBuildingFeature.getStyle();
  const stationRelationStyle = stationRelationFeature.getStyle();
  const buildingRelationStyle = buildingRelationFeature.getStyle();
  assert.ok(stationStyle instanceof Style);
  assert.ok(buildingStyle instanceof Style);
  assert.ok(stationRelationStyle instanceof Style);
  assert.ok(buildingRelationStyle instanceof Style);
  assert.strictEqual(stationStyle, stationRelationStyle);
  assert.strictEqual(buildingStyle, buildingRelationStyle);
  assert.equal(stationStyle.getFill()?.getColor(), 'rgba(37, 99, 235, 0.12)');
  assert.equal(buildingStyle.getFill()?.getColor(), 'rgba(234, 88, 12, 0.16)');
  assert.equal(stationStyle.getFill()?.getColor(), stationRelationStyle.getFill()?.getColor());
  assert.equal(buildingStyle.getFill()?.getColor(), buildingRelationStyle.getFill()?.getColor());
  assert.notEqual(stationStyle.getFill()?.getColor(), buildingStyle.getFill()?.getColor());

  config.config.pointcolors.trainStationBuildingOutline = { fill: 'orange', stroke: 'brown' };
  const rebuiltBuildingStyle = getPointLayer(core, createLayerRuntime(), config)[0]?.getSource()?.getFeatures()
    .find((feature) => feature.get('outlineSource') === 'building=train_station')?.getStyle();
  assert.ok(rebuiltBuildingStyle instanceof Style);
  assert.notStrictEqual(rebuiltBuildingStyle, buildingStyle);
  assert.equal(rebuiltBuildingStyle.getFill()?.getColor(), 'orange');
  assert.equal(buildingStyle.getFill()?.getColor(), 'rgba(234, 88, 12, 0.16)');

  const nonPassengerLayer = getNonPassengerRailwayPointLayer(core, config);
  const nonPassengerFeatures = nonPassengerLayer.getSource()?.getFeatures() || [];
  assert.equal(nonPassengerFeatures.length, 1);
  assert.ok(nonPassengerFeatures[0]?.getGeometry() instanceof Point);
  assert.equal(nonPassengerFeatures[0]?.get('outlineSource'), undefined);
});

test('platform polygon strokes stay inside the clipped area including holes', () => {
  const rings = [
    [[0, 0], [100, 0], [100, 100], [0, 100], [0, 0]],
    [[40, 40], [60, 40], [60, 60], [40, 60], [40, 40]],
  ];
  const geometry = new Polygon(rings);
  const feature = new Feature(geometry);
  const styleFunction = new MapStyleFactory(createRuntimeConfig()).platformStyle();
  const style = styleFunction(feature, new View().getResolutionForZoom(15));
  assert.ok(style instanceof Style);
  const renderer = style.getRenderer();
  assert.ok(renderer);

  const operations: string[] = [];
  let clipped = false;
  const context = {
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 0,
    lineJoin: '',
    save: () => operations.push('save'),
    beginPath: () => operations.push('begin'),
    moveTo: () => operations.push('move'),
    lineTo: () => {},
    closePath: () => operations.push('close'),
    fill: (rule: string) => operations.push(`fill:${rule}`),
    clip: (rule: string) => { clipped = true; operations.push(`clip:${rule}`); },
    stroke: () => {
      assert.ok(clipped, 'stroke must be clipped to the platform interior');
      assert.equal(context.lineWidth, 4, 'at pixel ratio 2 the retained inner half is one CSS pixel');
      operations.push('stroke');
    },
    restore: () => operations.push('restore'),
  };
  const state = {
    context: context as unknown as CanvasRenderingContext2D,
    feature,
    geometry,
    pixelRatio: 2,
    resolution: 1,
    rotation: 0,
  };
  renderer(rings, state);
  assert.equal(operations.filter((operation) => operation === 'close').length, 2, 'both outer and hole boundaries must be traced');
  assert.ok(operations.includes('fill:evenodd'), 'fill must leave the hole empty');
  assert.ok(operations.includes('clip:evenodd'), 'stroke clipping must exclude the hole');
  assert.equal(operations[0], 'save');
  assert.equal(operations.at(-1), 'restore', 'clipping must not affect later map features');
  assert.equal(context.fillStyle, 'rgba(37,99,235,0.25)');
  assert.equal(context.strokeStyle, 'rgba(29,78,216,0.5)');

  const hitRenderer = style.getHitDetectionRenderer();
  assert.ok(hitRenderer);
  operations.length = 0;
  hitRenderer(rings, state);
  assert.deepEqual(operations, [], 'platform polygons must not draw into hit detection');

  const lineFeature = new Feature(new LineString([[0, 0], [100, 0]]));
  const lineStyle = styleFunction(lineFeature, 1);
  assert.ok(lineStyle instanceof Style);
  assert.equal(lineStyle.getRenderer(), null, 'open platforms do not have an interior to clip to');
  assert.deepEqual(lineStyle.getStroke()?.getColor(), [29, 78, 216, 0.5]);
});

test('abort stops station and detailed line batches, including callbacks already taken from the frame queue', (context) => {
  const { frames } = stubPointBuildFrames(context);
  const controller = new AbortController();
  const core = createLazyPointCore();
  const way: LayerCoreRuntime['rail']['data']['ways'][number] = { tags: { name: '测试线' }, len: 1, endpos: [[0, 0], [1, 0]] as [number, number][],
    ways: [{ tag: 'N', nodes: [[0, 0], [100, 0]] as [number, number][] }] };
  core.rail.data.ways = [way]; core.rail.waysMap = new Map([[10, way]]);
  const state = createLayerRuntime(controller.signal);
  const config = new MapStyleFactory(createRuntimeConfig());
  const detail = getDetailedLineLayer(state);
  const points = createStationPointLayerRuntime(core, state, config, { deferDetails: true, signal: controller.signal });
  points.pointLayers[0]!.setVisible(true);
  let batches = 0;
  ensureDetailedLineFeaturesForExtent(core, state, config, [-10, -10, 110, 10], { onBatch: () => { batches += 1; } });
  const staleFrames = [...frames.values()];
  assert.equal(staleFrames.length, 2);
  const pointCount = points.pointLayers[0]!.getSource()!.getFeatures().length;
  controller.abort();
  assert.equal(frames.size, 0);
  assert.equal(state.detailedBuildQueue.length, 0);
  staleFrames.forEach((callback) => callback(0));
  points.refresh(state, config);
  assert.equal(frames.size, 0);
  assert.equal(points.pointLayers[0]!.getSource()!.getFeatures().length, pointCount);
  assert.equal(detail.getSource()!.getFeatures().length, 0);
  assert.equal(batches, 0);
  assert.deepEqual(ensureDetailedLineFeaturesForExtent(core, state, config, [-10, -10, 110, 10]), { queuedCount: 0, pendingCount: 0 });
  points.dispose(); state.releaseCancellation?.();
});
