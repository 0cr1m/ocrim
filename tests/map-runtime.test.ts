/** 地图选择、高亮、标注和点击事件的展示行为。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildArrowMarkPoints, drawArrowOverlay, type ArrowOverlayRuntime } from '../src/map/runtime/arrowOverlay.ts';
import {
  clearContextHighlightOverlay,
  highlightLineOverlay,
  highlightTemporaryRailgoGeometryOverlay,
  highlightTrainArrivalRangeOverlay,
  HIGHLIGHT_STATION_ID_PROPERTY,
  resetHighlightOverlay,
  resolveFocusHighlightPadding,
  softenHighlightOverlay,
  type HighlightOverlayRuntime,
} from '../src/map/runtime/highlightOverlay.ts';
import {
  placeTextLabels,
  refreshTextLabels,
  resolvePixelTextPlacementDirections,
} from '../src/map/runtime/textPlacement.ts';
import { buildHighlightLabelRect } from '../src/map/runtime/labelGeometry.ts';
import Feature from 'ol/Feature.js';
import LineString from 'ol/geom/LineString.js';
import Point from 'ol/geom/Point.js';
import VectorSource from 'ol/source/Vector.js';
import Style from 'ol/style/Style.js';
import Stroke from 'ol/style/Stroke.js';
import { createMapEventLifecycle } from '../src/map/runtime/eventLifecycle.ts';
import type MapBrowserEvent from 'ol/MapBrowserEvent.js';
import type { MapFeatureAction } from '../src/map/ports.ts';
import { OLMap } from '../src/map/OpenLayersMap.ts';
import type { RoutePathSelection } from '../src/presentation/routeTypes.ts';
import { compareTemporaryPolylines } from '../src/presentation/temporaryRailgoComparison.ts';
import type { Coord2D, MWay } from '../core/index.ts';

// 高亮与标注
/** 构造可检查强高亮与柔化上下文 source 的最小地图运行时。 */
function createHighlightRuntimeForTest() {
  const highlightSource = new VectorSource();
  const contextSource = new VectorSource();
  let clearedTrainCount = 0;
  const runtime = {
    CF: {
      config: { highlightcolors: { line: '#1d4ed8' } },
      highlightLineStyle: (color = '#1d4ed8', width = 4, zIndex = 50) => new Style({
        stroke: new Stroke({ color, width }),
        zIndex,
      }),
      contextLineStyle: (color = '#1d4ed8', width = 4) => [
        new Style({
          stroke: new Stroke({ color: 'rgba(15, 23, 42, 0.68)', width: Math.max(10, width + 6) }),
          zIndex: 0,
        }),
        new Style({
          stroke: new Stroke({ color, width: Math.max(6, width + 2) }),
          zIndex: 1,
        }),
      ],
    },
    clonedFeatures: [] as Feature[],
    contextHighlightFeatures: [] as Feature[],
    highlightLayer: { getSource: () => highlightSource },
    contextHighlightLayer: { getSource: () => contextSource },
    trainController: { clearHighlightedTrain: () => { clearedTrainCount += 1; } },
    highlight: false,
    ArrowFeatures: [],
    setArrowSelection: (): void => undefined,
  } as unknown as HighlightOverlayRuntime;
  return { runtime, highlightSource, contextSource, getClearedTrainCount: () => clearedTrainCount };
}

test('TEMP_RAILGO_GEOMETRY draws a solid reference line and follows highlight soften/reset', () => {
  const { runtime, highlightSource, contextSource } = createHighlightRuntimeForTest();
  const coordinates: [number, number][] = [[100, 200], [300, 400]];
  highlightTemporaryRailgoGeometryOverlay(runtime, [coordinates]);
  const feature = highlightSource.getFeatures()[0]!;
  assert.deepEqual((feature.getGeometry() as LineString).getCoordinates(), coordinates);
  const style = feature.getStyle() as Style;
  assert.equal(style.getStroke()?.getLineDash(), null);
  assert.equal(style.getStroke()?.getColor(), '#e11d48');
  assert.equal(feature.get('TEMP_RAILGO_GEOMETRY'), true);
  assert.equal(runtime.highlight, true);
  assert.equal(softenHighlightOverlay(runtime), true);
  assert.equal(highlightSource.getFeatures().length, 0);
  assert.equal(contextSource.getFeatures().length, 1);
  resetHighlightOverlay(runtime);
  assert.equal(contextSource.getFeatures().length, 0);
  assert.equal(runtime.clonedFeatures.length, 0);
});

test('TEMP_RAILGO_GEOMETRY marks the worst source segment and nearest-point connector, then clears them', () => {
  const { runtime, highlightSource } = createHighlightRuntimeForTest();
  const coordinates: [number, number][] = [[0, 100], [1000, 100]];
  const comparison = compareTemporaryPolylines([{ coordinates: [[0, 0], [1000, 0]], intervalIndex: 0 }], coordinates)!;
  highlightTemporaryRailgoGeometryOverlay(runtime, [coordinates], comparison);
  const marked = highlightSource.getFeatures().filter(feature => feature.get('TEMP_RAILGO_DIFFERENCE'));
  assert.equal(marked.length, 3);
  assert.ok(marked.some(feature => feature.getGeometry()?.getType() === 'Point'));
  assert.ok(marked.some(feature => feature.getGeometry()?.getType() === 'LineString'
    && JSON.stringify((feature.getGeometry() as LineString).getCoordinates()) === JSON.stringify([comparison.worst.point, comparison.worst.nearest])));
  resetHighlightOverlay(runtime);
  assert.equal(highlightSource.getFeatures().length, 0);
});

test('resolveFocusHighlightPadding reserves the measured landscape legend width', () => {
  const baseline = resolveFocusHighlightPadding([800, 400], { isMobile: false });
  const padding = resolveFocusHighlightPadding([800, 400], { isMobile: false, insets: { right: 180 } });
  assert.ok(padding[1] >= 180 && padding[1] < 210, 'reserve the legend without adding another wide margin');
  assert.equal(padding[3], baseline[3]);
  assert.ok(padding[3] >= 360, 'keep the desktop info card clear');
});

test('resolveFocusHighlightPadding keeps the mobile info panel bottom inset', () => {
  const padding = resolveFocusHighlightPadding([400, 800], { isMobile: true, insets: { bottom: 350 } });
  assert.ok(padding[0] >= 64, 'keep the search bar clear');
  assert.ok(padding[2] >= 362, 'keep the info card and its bottom gap clear');
  assert.ok(400 - padding[1] - padding[3] > 300, 'use most of the available width');
});

test('resolveFocusHighlightPadding keeps balanced mobile margins before toolbar bounds are available', () => {
  const padding = resolveFocusHighlightPadding([400, 800], {
    isMobile: true,
  });

  assert.ok(padding[1] < 40, 'avoid wide blank margins around horizontal routes');
  assert.equal(padding[1], padding[3]);
});

test('measured mobile toolbar clearance shifts fitted routes left without changing panel clearance', () => {
  const [width, height] = [400, 800];
  const baseline = resolveFocusHighlightPadding([width, height], {
    isMobile: true,
    insets: { bottom: 350 },
  });
  const padding = resolveFocusHighlightPadding([width, height], {
    isMobile: true,
    insets: { right: 48, bottom: 350 },
  });

  const contentCenterX = (width + padding[3] - padding[1]) / 2;
  assert.ok(contentCenterX < width / 2, 'route should move away from the right toolbar');
  assert.ok(width / 2 - contentCenterX <= 12, 'toolbar clearance should only shift the route slightly');
  assert.ok(width - padding[1] - padding[3] >= width * 0.75, 'keep the route large');
  assert.equal(padding[0], baseline[0]);
  assert.equal(padding[2], baseline[2]);
});

test('resolveFocusHighlightPadding preserves a drawable area when UI insets are large', () => {
  const desktopPadding = resolveFocusHighlightPadding([800, 400], {
    isMobile: false,
    insets: { right: 300 },
  });
  assert.ok(desktopPadding[1] >= 300 && desktopPadding[3] >= 360);
  assert.ok(800 - desktopPadding[1] - desktopPadding[3] >= 80);

  const mobilePadding = resolveFocusHighlightPadding([400, 800], {
    isMobile: true,
    insets: { bottom: 740 },
  });
  assert.ok(800 - mobilePadding[0] - mobilePadding[2] >= 80);
});

test('softenHighlightOverlay retains only a wider low-detail line context', () => {
  const { runtime, highlightSource, contextSource, getClearedTrainCount } = createHighlightRuntimeForTest();
  const line = new Feature({
    type: 'DL',
    geometry: new LineString([[0, 0], [10, 0]]),
  });

  highlightLineOverlay(runtime, new Map([[1, [line]]]), 1, '#dc2626', 4, 55);
  const labelLikeFeature = new Feature();
  runtime.clonedFeatures.push(labelLikeFeature);
  highlightSource.addFeature(labelLikeFeature);

  assert.equal(softenHighlightOverlay(runtime), true);
  assert.equal(highlightSource.getFeatures().length, 0);
  assert.equal(contextSource.getFeatures().length, 1);
  assert.equal(runtime.highlight, false);
  assert.equal(getClearedTrainCount(), 1);

  const contextStyles = contextSource.getFeatures()[0]?.getStyle();
  assert.ok(Array.isArray(contextStyles));
  assert.equal(contextStyles[0]?.getStroke()?.getColor(), 'rgba(15, 23, 42, 0.68)');
  assert.equal(contextStyles[0]?.getStroke()?.getWidth(), 10);
  assert.equal(contextStyles[0]?.getZIndex(), 0);
  assert.equal(contextStyles[1]?.getStroke()?.getColor(), '#dc2626');
  assert.equal(contextStyles[1]?.getStroke()?.getWidth(), 6);
  assert.equal(contextStyles[1]?.getZIndex(), 1);
});

test('softenHighlightOverlay keeps context across empty clicks until full reset', () => {
  const { runtime, contextSource } = createHighlightRuntimeForTest();
  const retainedFeature = new Feature({
    geometry: new LineString([[0, 0], [10, 0]]),
  });
  contextSource.addFeature(retainedFeature);
  runtime.contextHighlightFeatures = [retainedFeature];

  assert.equal(softenHighlightOverlay(runtime), false);
  assert.deepEqual(contextSource.getFeatures(), [retainedFeature]);

  resetHighlightOverlay(runtime);
  assert.equal(contextSource.getFeatures().length, 0);
  assert.deepEqual(runtime.contextHighlightFeatures, []);
});

test('clearContextHighlightOverlay removes only the softened line context', () => {
  const { runtime, highlightSource, contextSource } = createHighlightRuntimeForTest();
  const primaryFeature = new Feature();
  const contextFeature = new Feature({
    geometry: new LineString([[0, 0], [10, 0]]),
  });
  runtime.clonedFeatures = [primaryFeature];
  runtime.highlight = true;
  highlightSource.addFeature(primaryFeature);
  runtime.contextHighlightFeatures = [contextFeature];
  contextSource.addFeature(contextFeature);

  assert.equal(clearContextHighlightOverlay(runtime), true);
  assert.equal(contextSource.getFeatures().length, 0);
  assert.deepEqual(runtime.contextHighlightFeatures, []);
  assert.deepEqual(highlightSource.getFeatures(), [primaryFeature]);
  assert.equal(runtime.highlight, true);
  assert.equal(clearContextHighlightOverlay(runtime), false);
});

test('highlightTrainArrivalRangeOverlay adds pale markers without enabling layer dimming', () => {
  const { runtime, highlightSource } = createHighlightRuntimeForTest();
  const stationFeature = new Feature({ geometry: new Point([10, 20]) });
  const markerStyle = new Style();
  runtime.layerState = {
    featureMap: {
      P: new Map([['station-a', stationFeature]]),
    },
  };
  runtime.CF.trainArrivalRangeNodeStyle = () => markerStyle;

  const count = highlightTrainArrivalRangeOverlay(runtime, [
    'station-a',
    'station-a',
    'missing-station',
  ]);

  assert.equal(count, 1);
  assert.equal(highlightSource.getFeatures().length, 1);
  assert.equal(highlightSource.getFeatures()[0]?.getStyle(), markerStyle);
  assert.equal(runtime.clonedFeatures.length, 1);
  assert.equal(runtime.highlight, false);
});

test('placeTextLabels finds station features by stable ID while displaying their name', () => {
  const { runtime, highlightSource } = createHighlightRuntimeForTest();
  const stationId = 'CR:测试站';
  const stationFeature = new Feature();
  runtime.core = {
    rail: {
      data: { ways: [] }, waysMap: new Map(), nodesArray: [],
      stationsById: new Map([[stationId, {
        id: stationId,
        name: '测试站',
        pos: [10, 20],
      }]]),
    },
  } as NonNullable<HighlightOverlayRuntime['core']>;
  runtime.layerState = {
    featureMap: {
      P: new Map([[stationId, stationFeature]]),
    },
  };
  runtime.CF.highlightNodeStyle = (name: string) => {
    assert.equal(name, '测试站');
    return new Style();
  };
  const convertedCoordinates: Array<[number, number]> = [];
  let renderSyncCalls = 0;
  runtime.olmap = {
    renderSync: () => {
      renderSyncCalls += 1;
    },
    getPixelFromCoordinate: (coordinate: [number, number]) => {
      assert.equal(renderSyncCalls, 1);
      convertedCoordinates.push(coordinate);
      return coordinate;
    },
    getSize: () => [800, 600],
  } as never;

  placeTextLabels(runtime as HighlightOverlayRuntime & { olmap: never }, [{
    id: stationId,
    name: '测试站',
    centroid: [0, 0],
  }], []);

  assert.equal(highlightSource.getFeatures().length, 1);
  assert.equal(runtime.highlight, true);
  assert.equal(renderSyncCalls, 1);
  assert.ok(convertedCoordinates.every((coordinate) => coordinate[0] === 10 && coordinate[1] === 20));
});

test('refreshTextLabels reapplies directions using the current map pixels', () => {
  const { runtime } = createHighlightRuntimeForTest();
  const stops = [
    { id: 'fuzhou', name: '福州', centroid: [0, 0] as [number, number] },
    { id: 'fuzhounan', name: '福州南', centroid: [0.5, 1] as [number, number] },
  ];
  const directions = new Map<string, [number, number]>();
  const features = stops.map((stop) => {
    const feature = new Feature();
    feature.set(HIGHLIGHT_STATION_ID_PROPERTY, stop.id, true);
    return feature;
  });
  runtime.highlight = true;
  runtime.clonedFeatures = features;
  runtime.core = {
    rail: {
      data: { ways: [] }, waysMap: new Map(), nodesArray: [],
      stationsById: new Map(stops.map((stop) => [stop.id, {
        id: stop.id,
        name: stop.name,
        pos: stop.centroid,
      }])),
    },
  } as NonNullable<HighlightOverlayRuntime['core']>;
  runtime.CF.highlightNodeStyle = (name: string, direction: [number, number]) => {
    directions.set(name, direction);
    return new Style();
  };
  runtime.olmap = {
    getPixelFromCoordinate: (coordinate: [number, number]) => coordinate,
    getSize: () => [800, 600],
  } as never;

  refreshTextLabels(
    runtime as HighlightOverlayRuntime & { olmap: never },
    stops,
    [[-100, -100], [0, 0], [0, 100]],
  );

  assert.equal(directions.size, 2);
  assert.notDeepEqual(directions.get('福州'), directions.get('福州南'));
});

test('arrow overlays keep paths separate and clear stale arrows without removing other highlights', () => {
  const source = new VectorSource();
  const otherHighlight = new Feature(new Point([50, 50]));
  source.addFeature(otherHighlight);
  const runtime: ArrowOverlayRuntime = {
    ArrowLineGroups: [
      { nodes: [[0, 0], [90, 0]] },
      { nodes: [[0, 100], [90, 100]] },
    ],
    ArrowFeatures: [],
    highlightLayer: { getSource: () => source },
    CF: { arrowStyle: () => new Style() } as unknown as ArrowOverlayRuntime['CF'],
    olmap: {
      getSize: () => [100, 110],
      getView: () => ({ calculateExtent: () => [0, -5, 100, 105], getResolution: () => 1 }),
    } as unknown as ArrowOverlayRuntime['olmap'],
  };

  drawArrowOverlay(runtime);
  assert.deepEqual(runtime.ArrowFeatures?.map((feature) => (feature.getGeometry() as Point).getCoordinates()), [
    [22.5, 0], [45, 0], [67.5, 0],
    [22.5, 100], [45, 100], [67.5, 100],
  ]);
  drawArrowOverlay(runtime);
  assert.equal(source.getFeatures().length, 7);
  runtime.ArrowLineGroups = [];
  drawArrowOverlay(runtime);
  assert.deepEqual(runtime.ArrowFeatures, []);
  assert.deepEqual(source.getFeatures(), [otherHighlight]);
});

test('buildArrowMarkPoints creates evenly spaced arrow anchors along a segment', () => {
  const points = buildArrowMarkPoints([[0, 0], [90, 0]], 1);

  assert.equal(points.length, 3);
  assert.deepEqual(
    points.map(([x, y]) => [x, y]),
    [
      [22.5, 0],
      [45, 0],
      [67.5, 0],
    ],
  );
  assert.ok(points.every(([, , angle]) => Math.abs(angle - Math.PI / 2) < 1e-9));
});

test('pixel label placement prefers the upper direction when there is no conflict', () => {
  const directions = resolvePixelTextPlacementDirections(
    [{ name: '甲站', centroid: [0, 0] }],
    [],
  );

  assert.deepEqual(directions, [[0, 1]]);
});

test('pixel label placement avoids overlap between non-adjacent input stations', () => {
  const stops = [
    { name: '甲站', centroid: [0, 0] as [number, number] },
    { name: '远端站', centroid: [200, 200] as [number, number] },
    { name: '丙站', centroid: [15, 0] as [number, number] },
  ];
  const directions = resolvePixelTextPlacementDirections(stops, [], {
    measureText: () => ({ width: 40, height: 12 }),
  });
  const firstRect = buildHighlightLabelRect(stops[0]!.centroid, { width: 40, height: 12 }, directions[0]!);
  const thirdRect = buildHighlightLabelRect(stops[2]!.centroid, { width: 40, height: 12 }, directions[2]!);
  const overlapWidth = Math.min(firstRect.right, thirdRect.right) - Math.max(firstRect.left, thirdRect.left);
  const overlapHeight = Math.min(firstRect.bottom, thirdRect.bottom) - Math.max(firstRect.top, thirdRect.top);

  assert.ok(overlapWidth <= 0 || overlapHeight <= 0);
});

test('pixel label placement keeps each label closer to its own station', () => {
  const stops = [
    { name: '甲站', centroid: [0, 0] as [number, number] },
    { name: '乙站', centroid: [20, 0] as [number, number] },
  ];
  const directions = resolvePixelTextPlacementDirections(stops, [], {
    measureText: () => ({ width: 40, height: 12 }),
  });
  const pointToRectDistance = (point: [number, number], rect: ReturnType<typeof buildHighlightLabelRect>) => Math.hypot(
    Math.max(rect.left - point[0], point[0] - rect.right, 0),
    Math.max(rect.top - point[1], point[1] - rect.bottom, 0),
  );

  stops.forEach((stop, index) => {
    const other = stops[index === 0 ? 1 : 0]!;
    const rect = buildHighlightLabelRect(stop.centroid, { width: 40, height: 12 }, directions[index]!);
    assert.ok(pointToRectDistance(stop.centroid, rect) < pointToRectDistance(other.centroid, rect));
  });
});

test('pixel label placement avoids a highlighted route segment when alternatives exist', () => {
  const directions = resolvePixelTextPlacementDirections(
    [{ name: '测试站', centroid: [0, 0] }],
    [[-100, -12], [100, -12]],
    { measureText: () => ({ width: 40, height: 12 }) },
  );
  const rect = buildHighlightLabelRect([0, 0], { width: 40, height: 12 }, directions[0]!);

  assert.ok(-12 < rect.top || -12 > rect.bottom);
});

test('pixel label placement jointly separates nearly colocated station labels', () => {
  const stops = [
    { name: '福州', centroid: [0, 0] as [number, number] },
    { name: '福州南', centroid: [0.5, 1] as [number, number] },
  ];
  const directions = resolvePixelTextPlacementDirections(
    stops,
    [[-100, -100], [0, 0], [0, 100]],
    { measureText: (text) => ({ width: text.length * 12, height: 12 }) },
  );
  const rects = stops.map((stop, index) => buildHighlightLabelRect(
    stop.centroid,
    { width: stop.name.length * 12, height: 12 },
    directions[index]!,
  ));
  const overlapWidth = Math.min(rects[0]!.right, rects[1]!.right)
    - Math.max(rects[0]!.left, rects[1]!.left);
  const overlapHeight = Math.min(rects[0]!.bottom, rects[1]!.bottom)
    - Math.max(rects[0]!.top, rects[1]!.top);

  assert.ok(overlapWidth <= 0 || overlapHeight <= 0);
  assert.ok(directions.some(([x]) => x === 1));
  assert.notDeepEqual(directions[0], directions[1]);
});

test('pixel label placement prefers the outward direction at both route endpoints', () => {
  const directions = resolvePixelTextPlacementDirections(
    [
      { name: '始发站', centroid: [0, 0] },
      { name: '终到站', centroid: [0, 100] },
    ],
    [[0, 0], [0, 100]],
    { measureText: () => ({ width: 40, height: 12 }) },
  );

  assert.deepEqual(directions, [[0, 1], [0, -1]]);
});

test('horizontal routes place their leftmost and rightmost station names above or below on both screen sizes', () => {
  for (const width of [375, 1280]) {
    const stops = [
      { name: '左端车站', centroid: [30, 200] as [number, number] },
      { name: '中间站', centroid: [width / 2, 205] as [number, number] },
      { name: '右端车站', centroid: [width - 48, 200] as [number, number] },
    ];
    const directions = resolvePixelTextPlacementDirections(stops, stops.map(stop => stop.centroid), {
      viewportSize: [width, 450], measureText: () => ({ width: 48, height: 12 }),
    });
    assert.equal(directions[0]![0], 0);
    assert.equal(directions[2]![0], 0);
  }
});

test('station names avoid visible interface panels even when the usual upper placement is blocked', () => {
  const directions = resolvePixelTextPlacementDirections([{ name: '测试站', centroid: [100, 110] }], [], {
    measureText: () => ({ width: 42, height: 12 }),
    obstacles: [{ left: 30, right: 170, top: 40, bottom: 98 }],
  });
  const rect = buildHighlightLabelRect([100, 110], { width: 42, height: 12 }, directions[0]!);
  assert.ok(rect.top >= 98 || rect.left >= 170 || rect.right <= 30);
});

// 点击事件
type EventHandler = (event: MapBrowserEvent<PointerEvent>) => boolean | void;

/** 构造只包含事件生命周期测试所需方法的 OpenLayers map 替身。 */
function createMapEventHarness() {
  const handlers = new Map<string, EventHandler>();
  const map = {
    on: (type: string, handler: EventHandler) => {
      handlers.set(type, handler);
      return { type, listener: handler, target: map };
    },
    forEachFeatureAtPixel: () => undefined,
  };
  return { handlers, map };
}

test('map events adapt OpenLayers features to plain actions and copied coordinates', () => {
  const { handlers, map } = createMapEventHarness();
  const feature = new Feature({ type: 'DL', id: 42 });
  map.forEachFeatureAtPixel = () => feature as never;
  const received: Array<{ action: MapFeatureAction; coordinate: unknown }> = [];
  const lifecycle = createMapEventLifecycle({
    mapService: { get: () => ({ olmap: map, refresh: () => undefined,
      softenHighlight: () => false, clearContextHighlight: () => false }) as never },
    handleMapAction: (action, coordinate) => { received.push({ action, coordinate }); return false; },
  });
  lifecycle.registerMapEvents();
  const event = createClickEvent(1000);
  handlers.get('click')?.(event);
  assert.deepEqual(received, [{ action: { kind: 'way', id: 42 }, coordinate: [10, 20] }]);
  assert.notEqual(received[0]?.coordinate, event.coordinate);
  feature.set('type', 'train');
  feature.set('id', 'CR:G1@1');
  handlers.get('click')?.({ ...createClickEvent(1400), coordinate: [NaN, 20] } as MapBrowserEvent<PointerEvent>);
  assert.deepEqual(received[1], { action: { kind: 'train', trainId: 'CR:G1' }, coordinate: null });
});

test('simplified railway clicks select the nearest represented way and detailed clicks use the hit way ID', () => {
  const { handlers, map } = createMapEventHarness();
  const feature = new Feature({ type: 'SL', id: '测试线', wayReferences: [[[42, 0, 0, 1], [0, 1]]] });
  map.forEachFeatureAtPixel = () => feature as never;
  const makeWay = (...segments: Coord2D[][]): MWay => ({
    ways: segments.map(nodes => ({ nodes, tag: 'N' })), tags: {}, endpos: [], len: 1,
  });
  const waysMap = new Map([
    [42, makeWay([[0, 10], [20, 10]], [[0, 20], [20, 20]])],
    [0, makeWay([[0, 22], [20, 22]])],
  ]);
  const actions: MapFeatureAction[] = [];
  const lifecycle = createMapEventLifecycle({
    mapService: { get: () => ({
      olmap: map as never, core: { rail: { waysMap } }, refresh: () => undefined,
      softenHighlight: () => false, clearContextHighlight: () => false,
    }) },
    handleMapAction: (action) => { actions.push(action); return false; },
  });

  lifecycle.registerMapEvents();
  handlers.get('click')?.(createClickEvent(1000));
  handlers.get('click')?.({ ...createClickEvent(1400), coordinate: [10, 10] } as MapBrowserEvent<PointerEvent>);
  feature.setProperties({ type: 'DL', id: 12 });
  handlers.get('click')?.(createClickEvent(1800));
  assert.deepEqual(actions, [{ kind: 'way', id: 0 }, { kind: 'way', id: 42 }, { kind: 'way', id: 12 }]);
});

/** 构造带可控时间戳的地图点击事件。 */
function createClickEvent(timeStamp: number): MapBrowserEvent<PointerEvent> {
  return {
    coordinate: [10, 20],
    pixel: [1, 2],
    originalEvent: { timeStamp } as PointerEvent,
  } as MapBrowserEvent<PointerEvent>;
}

test('map event lifecycle responds immediately and skips the repeated double-click event', () => {
  const { handlers, map } = createMapEventHarness();
  let refreshCount = 0;
  let softenCount = 0;
  let clearContextResult = true;
  let featureClickCount = 0;
  const lifecycle = createMapEventLifecycle({
    mapService: {
      get: () => ({
        olmap: map,
        refresh: () => { refreshCount += 1; },
        softenHighlight: () => {
          softenCount += 1;
          return true;
        },
        clearContextHighlight: () => clearContextResult,
      }) as never,
    },
    handleMapAction: () => { featureClickCount += 1; return false; },
  });

  lifecycle.registerMapEvents();
  assert.equal(handlers.has('click'), true);
  assert.equal(handlers.has('singleclick'), false);
  assert.equal(handlers.has('dblclick'), true);

  handlers.get('click')?.(createClickEvent(1000));
  assert.equal(softenCount, 1);
  assert.equal(featureClickCount, 1);
  assert.equal(refreshCount, 1);

  handlers.get('click')?.(createClickEvent(1100));
  assert.equal(softenCount, 1);
  assert.equal(featureClickCount, 1);
  assert.equal(refreshCount, 1);

  assert.equal(handlers.get('dblclick')?.({} as MapBrowserEvent<PointerEvent>), false);
  assert.equal(refreshCount, 2);

  clearContextResult = false;
  assert.equal(handlers.get('dblclick')?.({} as MapBrowserEvent<PointerEvent>), undefined);
  assert.equal(refreshCount, 2);

  handlers.get('click')?.(createClickEvent(1400));
  assert.equal(softenCount, 2);
  assert.equal(featureClickCount, 2);
  assert.equal(refreshCount, 3);
});

test('map clicks refresh once whether the feature action or event handles the mutation', () => {
  const { handlers, map } = createMapEventHarness();
  let refreshCount = 0;
  let actionRefreshes = true;
  const refresh = (): void => { refreshCount += 1; };
  const lifecycle = createMapEventLifecycle({
    mapService: {
      get: () => ({
        olmap: map,
        refresh,
        softenHighlight: () => true,
        clearContextHighlight: () => false,
      }) as never,
    },
    handleMapAction: () => {
      if (actionRefreshes) refresh();
      return actionRefreshes;
    },
  });
  lifecycle.registerMapEvents();
  handlers.get('click')?.(createClickEvent(1000));
  assert.equal(refreshCount, 1);
  actionRefreshes = false;
  handlers.get('click')?.(createClickEvent(1400));
  assert.equal(refreshCount, 2);
});

// 选择呈现顺序
test('map selection ordering handles repeated ways and refreshes point-only selections after labels', () => {
  const events: unknown[] = [];
  const map = {
    setArrowSelection: () => { events.push('arrows'); },
    highlightWay: (id: number, options: unknown) => { events.push({ id, options }); },
    focusHighlightLayer: () => { events.push('focus'); },
    placeTexts: () => { events.push('labels'); },
    refresh: () => { events.push('refresh'); },
  } as unknown as OLMap;
  const selection: RoutePathSelection = {
    missingStops: [], expandedNodes: [], arrowGroups: [], labeledStops: [],
    highlightGroups: [{ paths: [[[10, 0], [10, 1], [20, 0]]], color: '#f00', zIndex: 70 }],
  };
  OLMap.prototype.presentSelection.call(map, selection, { focus: { isMobile: true } });
  assert.deepEqual(events, ['arrows',
    { id: 10, options: { width: 4, zIndex: 70, color: '#f00' } },
    { id: 20, options: { width: 4, zIndex: 70, color: '#f00' } },
    'focus', 'labels', 'refresh']);
  events.length = 0;
  OLMap.prototype.presentSelection.call(map, { ...selection, highlightGroups: [] });
  assert.deepEqual(events, ['arrows', 'labels', 'refresh']);
});

test('TEMP_RAILGO_GEOMETRY enters the map source before viewport fitting', () => {
  const { runtime, highlightSource } = createHighlightRuntimeForTest();
  let focused = false;
  const map = Object.assign(runtime, {
    focusHighlightLayer: () => {
      assert.equal(highlightSource.getFeatures().length, 1);
      focused = true;
    },
    placeTexts: () => undefined,
    refresh: () => undefined,
  }) as unknown as OLMap;
  const selection: RoutePathSelection = {
    missingStops: [], expandedNodes: [], arrowGroups: [], labeledStops: [], highlightGroups: [],
    temporaryRailgoLines: [[[100, 200], [300, 400]]],
  };
  OLMap.prototype.presentSelection.call(map, selection, { focus: { isMobile: false } });
  assert.equal(focused, true);
});
