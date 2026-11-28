/** 铁路分类、颜色缓存和已有要素的样式更新。 */
import { CURRENT_RAIL_SYSTEM_PROFILE, classifyTrainService, isUnnamedRailway } from '../core/rules.ts';

import test from 'node:test';
import assert from 'node:assert/strict';
import { createColorScheme } from '../src/map/styles/colorScheme.ts';

import { normalizeTrainScheduleData, type RawTrainScheduleMap } from '../core/normalize/trains.ts';

import { encodeTrainRoutePaths, TRAIN_ROUTE_PATH_ENCODING, encodeTrainRouteSegmentDictionary } from '../core/codecs.ts';

import type { MWay, RoutePathItem, StationsByIdMap, TrainRecord, WaysMap, WayTagMap } from '../core/types.ts';

import { getRailwayBaseDisplayName, getRailwayServiceDisplayLabel } from '../src/presentation/railway.ts';

import { createDefaultColorScheme } from '../src/map/styles/default.ts';

import { createMaxSpeedColorScheme } from '../src/map/styles/maxspeed.ts';

import Feature from 'ol/Feature.js';
import LineString from 'ol/geom/LineString.js';
import Style from 'ol/style/Style.js';
import { createDefaultRuntimeConfig } from '../src/map/config/runtimeConfig.ts';

import { MapStyleFactory } from '../src/map/styles/styleFactory.ts';

import { OLMap } from '../src/map/OpenLayersMap.ts';

import { createLayerRuntime } from '../src/map/layers/layerRuntime.ts';

test('CARTO basemap keeps official attribution links and allows the information control to collapse', () => {
  const source = new MapStyleFactory(createDefaultRuntimeConfig(false)).getBaseLayer().getSource();
  assert.ok(source);
  assert.equal(source.getAttributionsCollapsible(), true);
  const attributions = source.getAttributions()?.({} as never);
  assert.ok(attributions);
  assert.match(String(attributions), /https:\/\/www\.openstreetmap\.org\/copyright/);
  assert.match(String(attributions), /OpenStreetMap contributors/);
  assert.match(String(attributions), /https:\/\/carto\.com\/attribution\//);
});

// 配色与统计
/** 构造只包含配色测试所需标签和几何的最小线路对象。 */
function createWay(name: string, service?: string, nodes: Array<[number, number]> = []): MWay {
  return {
    tags: { name, ...(service ? { service } : {}) },
    endpos: [],
    len: 0,
    ways: nodes.length > 0 ? [{ nodes, tag: 'N' }] : [],
  };
}

/** 从测试 colorscheme 的 HSL 字符串读取色相。 */
function readHue(color: string | undefined): number {
  const match = String(color || '').match(/^hsl\(([\d.]+)/);
  return Number(match?.[1]);
}

/** 计算色相环上的最短角距离。 */
function getHueDistance(left: number, right: number): number {
  const rawDistance = Math.abs(left - right);
  return Math.min(rawDistance, 360 - rawDistance);
}

test('line colorscheme keeps identical names together and gives different lines unique colors', async () => {
  const scheme = createColorScheme('line');
  const jinghaA = createWay('京哈线');
  const jinghaB = createWay('京哈线');
  const jingguang = createWay('京广线');
  const waysMap: WaysMap = new Map([
    [0, jinghaA],
    [1, jingguang],
    [2, jinghaB],
  ]);

  await scheme.init({ waysMap });

  const jinghaType = scheme.getLineType(jinghaA);
  const jingguangType = scheme.getLineType(jingguang);
  assert.equal(scheme.getLineType(jinghaB), jinghaType);
  assert.notEqual(jingguangType, jinghaType);
  assert.notEqual(scheme.colorMap[jingguangType!], scheme.colorMap[jinghaType!]);
});

test('line colorscheme distinguishes unnamed tracks from dark-gray crossovers', async () => {
  const scheme = createColorScheme('line');
  await scheme.init({
    waysMap: new Map([
      [0, createWay('')],
      [1, createWay('某联络线', 'crossover')],
    ]),
  });

  const crossoverLineType = scheme.getLineType(createWay('某联络线', 'crossover'));
  assert.equal(scheme.getLineType(createWay('')), 'unnamed');
  assert.equal(crossoverLineType, 'service_track');
  assert.equal(scheme.colorMap.unnamed, '#878787');
  assert.equal(scheme.colorMap[crossoverLineType!], '#424242');
});

test('every colorscheme uses fixed grays for service tracks, yards and spurs', () => {
  for (const schemeName of ['traincount', 'maxspeed', 'line', 'default', 'direct']) {
    const scheme = createColorScheme(schemeName);

    for (const service of ['siding', 'crossover']) {
      const lineType = scheme.getLineType(createWay('场内线路', service));
      assert.equal(lineType, 'service_track', `${schemeName} classifies ${service}`);
      assert.equal(scheme.colorMap[lineType], '#424242', `${schemeName} colors ${service}`);
    }

    for (const service of ['yard', 'spur']) {
      const lineType = scheme.getLineType(createWay('专用线', service));
      assert.equal(lineType, 'service_yard_spur', `${schemeName} classifies ${service}`);
      assert.equal(scheme.colorMap[lineType], '#c0c0c0', `${schemeName} colors ${service}`);
    }
  }
});

test('line colorscheme maximizes the color difference between geographically nearby lines', async () => {
  const scheme = createColorScheme('line');
  const nearbyA = createWay('附近甲线', undefined, [[0, 0], [1_000, 1_000]]);
  const nearbyB = createWay('附近乙线', undefined, [[2_000, 1_000], [3_000, 2_000]]);
  const distant = createWay('远处线', undefined, [[1_000_000, 1_000_000], [1_001_000, 1_001_000]]);

  await scheme.init({ waysMap: new Map([[0, nearbyA], [1, nearbyB], [2, distant]]) });

  const nearbyAHue = readHue(scheme.colorMap[scheme.getLineType(nearbyA)!]);
  const nearbyBHue = readHue(scheme.colorMap[scheme.getLineType(nearbyB)!]);
  assert.ok(getHueDistance(nearbyAHue, nearbyBHue) >= 120);
});

test('line colorscheme assigns deterministic, non-repeating colors at dataset scale', async () => {
  const lineCount = 4_000;
  const waysMap: WaysMap = new Map(
    Array.from({ length: lineCount }, (_, index) => [index, createWay(`测试线${index}`)]),
  );
  const firstScheme = createColorScheme('line');
  const secondScheme = createColorScheme('line');

  await firstScheme.init({ waysMap });
  await secondScheme.init({ waysMap: new Map([...waysMap].reverse()) });

  const firstColors = [...waysMap.values()].map((way) => (
    firstScheme.colorMap[firstScheme.getLineType(way)!]
  ));
  const secondColors = [...waysMap.values()].map((way) => (
    secondScheme.colorMap[secondScheme.getLineType(way)!]
  ));
  assert.equal(new Set(firstColors).size, lineCount);
  assert.deepEqual(secondColors, firstColors);
});

test('every colorscheme supports all, high-speed and local train scopes', async () => {
  const highSpeedWay = createWay('高速测试线');
  const localWay = createWay('普速测试线');
  const unusedWay = createWay('无车测试线');
  const waysMap: WaysMap = new Map([
    [0, highSpeedWay],
    [1, localWay],
    [2, unusedWay],
  ]);
  const trainData = new Map<string, TrainRecord>([
    ['G1', {
      id: 'CR:G1',
      name: 'G1',
      network: 'CR',
      stops: [],
      route: { paths: [[[0, 0]]], dists: [] },
    }],
    ['K1', {
      id: 'CR:K1',
      name: 'K1',
      network: 'CR',
      stops: [],
      route: { paths: [[[1, 0]]], dists: [] },
    }],
  ]);
  const loadTrainData = async () => trainData;

  for (const baseName of ['traincount', 'maxspeed', 'line', 'default', 'direct']) {
    const allScheme = createColorScheme(baseName);
    const highSpeedScheme = createColorScheme(`${baseName}_highspeed`);
    const localScheme = createColorScheme(`${baseName}_local`);
    await Promise.all([
      allScheme.init({ waysMap, loadTrainData }),
      highSpeedScheme.init({ waysMap, loadTrainData }),
      localScheme.init({ waysMap, loadTrainData }),
    ]);

    assert.equal(allScheme.stationDisplayField, 'display_all', `${baseName} all stations`);
    assert.notEqual(allScheme.getLineType(highSpeedWay), null, `${baseName} all high-speed way`);
    assert.notEqual(allScheme.getLineType(localWay), null, `${baseName} all local way`);
    assert.notEqual(allScheme.getLineType(unusedWay), null, `${baseName} all unused way`);

    assert.equal(highSpeedScheme.stationDisplayField, 'display_highspeed', `${baseName} high-speed stations`);
    assert.notEqual(highSpeedScheme.getLineType(highSpeedWay), null, `${baseName} high-speed way`);
    assert.equal(highSpeedScheme.getLineType(localWay), null, `${baseName} filters local way`);
    assert.equal(highSpeedScheme.getLineType(unusedWay), null, `${baseName} filters unused way`);

    assert.equal(localScheme.stationDisplayField, 'display_local', `${baseName} local stations`);
    assert.equal(localScheme.getLineType(highSpeedWay), null, `${baseName} filters high-speed way`);
    assert.notEqual(localScheme.getLineType(localWay), null, `${baseName} local way`);
    assert.equal(localScheme.getLineType(unusedWay), null, `${baseName} filters unused way`);
  }
});

test('train count schemes share per-dataset statistics and isolate replacement train containers', async () => {
  const way = createWay('测试线');
  const waysMap: WaysMap = new Map([[0, way]]);
  const trainData = new Map<string, TrainRecord>([['CR:G1', {
    id: 'CR:G1', name: 'G1', network: 'CR', stops: [],
    route: { paths: [[[0, 0]]], dists: [] },
  }]]);
  const first = createColorScheme('traincount');
  const replacement = createColorScheme('traincount');
  const reused = createColorScheme('traincount');
  await first.init({ waysMap, loadTrainData: async () => trainData });
  await replacement.init({ waysMap, loadTrainData: async () => new Map() });
  await reused.init({ waysMap, loadTrainData: async () => trainData });

  assert.ok('sharedTrainCountStats' in first);
  assert.ok('sharedTrainCountStats' in replacement);
  assert.ok('sharedTrainCountStats' in reused);
  assert.equal(reused.sharedTrainCountStats, first.sharedTrainCountStats);
  assert.notEqual(replacement.sharedTrainCountStats, first.sharedTrainCountStats);
  assert.equal(reused.getLineType(way), first.getLineType(way));
  assert.notEqual(replacement.getLineType(way), first.getLineType(way));
});

test('dictionary, packed and tuple raw schedules match normalized train density and service filters', async () => {
  const waysMap: WaysMap = new Map(Array.from({ length: 4 }, (_, index) => [index, createWay(`测试线${index}`)]));
  const stationsById: StationsByIdMap = new Map([
    ['CR:甲站', { id: 'CR:甲站', name: '甲站', pos: [0, 0] }],
    ['CR:乙站', { id: 'CR:乙站', name: '乙站', pos: [500, 0] }],
    ['CR:丙站', { id: 'CR:丙站', name: '丙站', pos: [1_000, 0] }],
  ]);
  const tupleSchedules: RawTrainScheduleMap = {};
  const packedSchedules: RawTrainScheduleMap = { metadata: { routePathEncoding: TRAIN_ROUTE_PATH_ENCODING } };
  for (let index = 0; index < 23; index += 1) {
    const highSpeed = index < 12;
    const name = `${highSpeed ? 'G' : 'K'}${index + 1}`;
    const id = `CR:${name}`;
    const direction = highSpeed ? 0 : 1;
    // 多个路径中的重复线路只算一次；kind 2/3 即使与线路 ID 重合也不计入密度。
    const paths: RoutePathItem[][] = [
      [[3, 2], [0, direction], [0, direction], [highSpeed ? 1 : 2, direction], [3, 3]],
      [[0, direction]],
    ];
    const train = {
      id, name, network: 'CR',
      stops: [
        { station: '甲站', stationId: 'CR:甲站', arrive: '08:00', leave: '08:00' },
        { station: '乙站', stationId: 'CR:乙站', arrive: '08:10', leave: '08:11' },
        { station: '丙站', stationId: 'CR:丙站', arrive: '08:20', leave: '08:20' },
      ],
      route: { paths, dists: [0.5, 0.5] },
    };
    tupleSchedules[id] = train;
    packedSchedules[id] = { ...train, route: { ...train.route, paths: encodeTrainRoutePaths(paths) } };
  }
  const snapshots = [JSON.stringify(tupleSchedules), JSON.stringify(packedSchedules)];
  const dictionarySchedules = encodeTrainRouteSegmentDictionary(packedSchedules) as unknown as RawTrainScheduleMap;
  const dictionaryBefore = JSON.stringify(dictionarySchedules);
  const sources = [
    tupleSchedules,
    packedSchedules,
    dictionarySchedules,
    normalizeTrainScheduleData(tupleSchedules, stationsById, (name, train) => classifyTrainService(name, train, CURRENT_RAIL_SYSTEM_PROFILE)).trainsMap,
    normalizeTrainScheduleData(packedSchedules, stationsById, (name, train) => classifyTrainService(name, train, CURRENT_RAIL_SYSTEM_PROFILE)).trainsMap,
    normalizeTrainScheduleData(dictionarySchedules, stationsById, (name, train) => classifyTrainService(name, train, CURRENT_RAIL_SYSTEM_PROFILE)).trainsMap,
  ];
  const expectedTypes = {
    traincount: ['train_count_level_2', 'train_count_level_2', 'train_count_level_2', 'train_count_level_0'],
    traincount_highspeed: ['train_count_level_2', 'train_count_level_2', null, null],
    traincount_local: ['train_count_level_2', null, 'train_count_level_2', null],
  };
  for (const source of sources) {
    for (const [schemeName, expected] of Object.entries(expectedTypes)) {
      const scheme = createColorScheme(schemeName);
      await scheme.init({ waysMap, loadTrainData: async () => source });
      assert.deepEqual([...waysMap.values()].map((way) => scheme.getLineType(way)), expected, schemeName);
      assert.ok('sharedTrainCountStats' in scheme);
      const stats = scheme.sharedTrainCountStats as {
        all: { forward: Uint16Array; backward: Uint16Array };
        highspeed: { forward: Uint16Array; backward: Uint16Array };
        local: { forward: Uint16Array; backward: Uint16Array };
      };
      assert.deepEqual([...stats.all.forward], [12, 12, 0, 0]);
      assert.deepEqual([...stats.all.backward], [11, 0, 11, 0]);
      assert.deepEqual([...stats.highspeed.forward], [12, 12, 0, 0]);
      assert.deepEqual([...stats.highspeed.backward], [0, 0, 0, 0]);
      assert.deepEqual([...stats.local.forward], [0, 0, 0, 0]);
      assert.deepEqual([...stats.local.backward], [11, 0, 11, 0]);
    }
    for (const baseName of ['maxspeed', 'line', 'default', 'direct']) {
      for (const suffix of ['_highspeed', '_local']) {
        const scheme = createColorScheme(baseName + suffix);
        await scheme.init({ waysMap, loadTrainData: async () => source });
        const visibleWays = [...waysMap.values()].map((way) => scheme.getLineType(way) !== null);
        assert.deepEqual(visibleWays, suffix === '_highspeed'
          ? [true, true, false, false] : [true, false, true, false], baseName + suffix);
      }
    }
  }
  assert.deepEqual([JSON.stringify(tupleSchedules), JSON.stringify(packedSchedules)], snapshots);
  assert.equal(JSON.stringify(dictionarySchedules), dictionaryBefore);
});

test('train density rejects unknown encodings and malformed packed path values', async () => {
  const waysMap: WaysMap = new Map([[0, createWay('测试线')]]);
  for (const routePathEncoding of ['unknown', '', 1, null]) {
    const scheme = createColorScheme('traincount');
    await assert.rejects(async () => scheme.init({
      waysMap, loadTrainData: async () => ({ metadata: { routePathEncoding } }),
    }), /未知列车路径编码/);
  }
  for (const paths of [[[0, -1]], [[0.5]], [[Number.MAX_SAFE_INTEGER + 1]], [['0']], [[[0, 0]]], [0], {}, null, undefined, false]) {
    const data = {
      metadata: { routePathEncoding: TRAIN_ROUTE_PATH_ENCODING },
      'CR:G1': { id: 'CR:G1', name: 'G1', network: 'CR', route: { paths, dists: [] } },
    } as unknown as RawTrainScheduleMap;
    const scheme = createColorScheme('traincount');
    await assert.rejects(async () => scheme.init({ waysMap, loadTrainData: async () => data }), /packed 路径/);
  }
});

// 名称与服务轨道
/** 构造只用于颜色分类的最小线路记录。 */
function makeWay(tags: WayTagMap): MWay {
  return {
    tags,
    endpos: [],
    len: 0,
    ways: [],
  };
}

test('unnamed railway detection uses empty names and crossover service without rewriting names', () => {
  assert.equal(isUnnamedRailway({ name: '' }), true);
  assert.equal(isUnnamedRailway({ name: '场内联络线', service: 'crossover' }), true);
  assert.equal(isUnnamedRailway({ name: '测试线' }), false);
  assert.equal(isUnnamedRailway({ name: 'Unknown' }), false);
});

test('railway display fields identify unnamed and service tracks', () => {
  for (const [tags, name, service] of [
    [{}, '未命名', ''],
    [{ name: '', service: 'crossover' }, '未命名', '渡线'],
    [{ name: '场内线', service: 'siding' }, '场内线', '侧线'],
    [{ name: '车辆段', service: 'yard' }, '车辆段', '侧线'],
    [{ name: '货运支线', service: 'spur' }, '货运支线', '专用线'],
    [{ name: '京广线', service: 'station' }, '京广线', ''],
  ] as const) {
    assert.equal(getRailwayBaseDisplayName(tags), name);
    assert.equal(getRailwayServiceDisplayLabel(tags), service);
  }
});

test('Vue color schemes classify empty and named crossover ways as unnamed', () => {
  const defaultScheme = createDefaultColorScheme();
  const maxSpeedScheme = createMaxSpeedColorScheme();
  const emptyWay = makeWay({ name: '', usage: 'main', maxspeed: '200' });
  const crossoverWay = makeWay({
    name: '场内联络线',
    service: 'crossover',
    usage: 'main',
    maxspeed: '200',
  });

  assert.equal(defaultScheme.getLineType(emptyWay), 'unnamed');
  assert.equal(defaultScheme.getLineType(crossoverWay), 'unnamed');
  assert.equal(maxSpeedScheme.getLineType(emptyWay), 'unnamed');
  assert.equal(maxSpeedScheme.getLineType(crossoverWay), 'unnamed');
});

// 线路样式更新
test('line-width changes restyle existing simplified and detailed features without replacing them', () => {
  const config = createDefaultRuntimeConfig();
  const factory = new MapStyleFactory(config);
  const features = [0, 1].map((y) => new Feature({
    geometry: new LineString([[0, y], [100, y]]), color: 'unnamed/N',
  }));
  const state = createLayerRuntime();
  state.featureMap.SL.set('测试线', [features[0]!]);
  state.featureMap.DL.set(0, [features[1]!]);
  let renders = 0;
  const map = Object.assign(Object.create(OLMap.prototype) as OLMap, {
    CF: factory, layerState: state, refresh: () => { renders += 1; },
  });
  for (const mobile of [true, false]) {
    config.lineWidth = createDefaultRuntimeConfig(mobile).lineWidth;
    map.refreshLineStyles();
    for (const feature of features) {
      const style = feature.getStyle();
      assert.ok(style instanceof Style);
      assert.equal(style.getStroke()?.getWidth(), config.lineWidth);
    }
    assert.strictEqual(map.layerState, state);
    assert.strictEqual(state.featureMap.SL.get('测试线')?.[0], features[0]);
    assert.strictEqual(state.featureMap.DL.get(0)?.[0], features[1]);
  }
  assert.equal(renders, 2);
  map.attachLayerState(null);
  assert.doesNotThrow(() => map.refreshLineStyles());
  assert.equal(renders, 2);
});

// 配置实例隔离
test('default configurations have independent nested values and device line widths', () => {
  const desktop = createDefaultRuntimeConfig();
  const mobile = createDefaultRuntimeConfig(true);
  desktop.highlightcolors.point.fill = 'red';
  assert.equal(mobile.highlightcolors.point.fill, 'white');
  assert.equal(desktop.lineWidth, 1.6);
  assert.equal(mobile.lineWidth, 1.3);
});
