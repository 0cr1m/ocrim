/** 站点拓扑、空间匹配与站台轮廓的阶段转换。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createStationSpatialContext,
  collectStationCandidateWayMarkers,
  processWayForStations,
  connectStationToNodes,
  getStationRadius,
  buildDataProcess3Output,
  type ProcessData2,
  type StationContext,
  type StationCandidatesMap,
  attachPlatformOutlinesToStations,
  isPlatformOutlineWithinRadius,
  STATION_MATCH_RADIUS_METERS,
  retainPassengerStationOutlines,
} from '../preprocess/pipeline/data-process-2.ts';
import type { StationMap, StationRecord } from '../preprocess/contracts.ts';
import {
  buildDataProcess4Output,
  buildNonPassengerRailwayPoints,
  encodePlatformOutlinesWithDelta,
  withoutStationOutlines,
} from '../preprocess/pipeline/data-process-3.ts';
import { buildDataProcess1Output } from '../preprocess/pipeline/data-process-0.ts';
import { buildDataProcess2Output } from '../preprocess/pipeline/data-process-1.ts';
import { decodePlatformOutlinesWithDelta } from '../core/normalize/rail.ts';
import { buildOsmAreaData } from '../preprocess/download/download-OSM-osmium.ts';

// 空间匹配
test('stage transformations return isolated diagnostics without logging or changing source data', (context) => {
  let logs = 0;
  context.mock.method(console, 'log', () => { logs += 1; });
  const { data } = stationFixture();
  data.ways[0]!.id = 'w100';
  const schedule = { 'CR:G1': { id: 'CR:G1', name: 'G1', network: 'CR', stops: [
    { station: '甲', stationId: 'CR:甲' }, { station: '乙', stationId: 'CR:乙' },
  ] } };
  const original = structuredClone({ data, schedule });
  const first = buildDataProcess3Output(data, schedule);
  const second = buildDataProcess3Output(data, schedule);
  assert.deepEqual(first, second);
  assert.notEqual(first.diagnostics, second.diagnostics);
  assert.ok(first.diagnostics.includes('1 trains'));
  assert.ok(first.diagnostics.some((message) => message.startsWith('Connected')));
  assert.ok(first.data.nodes.length > data.nodes.length);
  const stage3Input = structuredClone(first.data);
  const route = buildDataProcess4Output(first.data);
  assert.ok(route.data.ways.length > 0);
  assert.equal(route.data.nodes, undefined);
  assert.ok(route.diagnostics.some((message) => message.startsWith('Oneway counts:')));
  assert.deepEqual(first.data, stage3Input);
  assert.deepEqual({ data, schedule }, original);
  assert.equal(logs, 0);
});

test('probe and formal attachment share default and network-specific special radius boundaries', () => {
  const way = { id: 'main', tags: { name: '测试线' }, nodes: ['left', 'right'] };
  const coordinates = { left: [0, 0] as [number, number], right: [1000, 0] as [number, number] };
  const degree = { left: 1, right: 1 };
  const specialStations = ['上海松江', '义乌', '桂林北', '大兴机场', '庐山', '海安', '衢州', '贵定县', '沟口'];
  for (const station of ['CR:测试站', 'TR:义乌', 'THSR:上海松江', ...specialStations.map((name) => `CR:${name}`)]) {
    const radius = station.startsWith('CR:') && station !== 'CR:测试站' ? 600 : 250;
    assert.equal(getStationRadius(station), radius);
    for (const distance of [249, 250, 500, 599, 600]) {
      const position: [number, number] = [500, distance];
      const candidates = { [station]: [['osm', position] as [string, [number, number]]] };
      const markers = collectStationCandidateWayMarkers(candidates, [way], coordinates);
      const formal = processWayForStations(way, { left: [station], right: [station] }, { [station]: position }, coordinates, degree, 0);
      assert.equal(markers.osm?.length, distance < radius ? 1 : 0, `${station} probe at ${distance}m`);
      assert.equal(formal.stationEntries.length, distance < radius ? 1 : 0, `${station} formal at ${distance}m`);
    }
  }
});

test('special station radii preserve the previous 250 metre endpoint extension limit', () => {
  const station = 'CR:上海松江';
  const way = { id: 'main', tags: { name: '测试线' }, nodes: ['left', 'right'] };
  const coordinates = { left: [0, 0] as [number, number], right: [1000, 0] as [number, number] };
  const degree = { left: 1, right: 1 };
  for (const distance of [249, 250, 251, 500]) {
    const position: [number, number] = [-distance, 0];
    const candidates = { [station]: [['osm', position] as [string, [number, number]]] };
    const markers = collectStationCandidateWayMarkers(candidates, [way], coordinates);
    const formal = processWayForStations(way, { left: [station], right: [station] }, { [station]: position }, coordinates, degree, 0);
    assert.equal(markers.osm?.length, distance <= 250 ? 1 : 0, `probe at ${distance}m beyond endpoint`);
    assert.equal(formal.stationEntries.length, distance <= 250 ? 1 : 0, `formal at ${distance}m beyond endpoint`);
  }
  assert.equal(getStationRadius('unknown'), 250);
});

/** 返回会在线段内部插点的原始图与两个站点，避免只验证没有变化的场景。 */
function stationFixture(): { data: ProcessData2; candidates: StationCandidatesMap; context: StationContext } {
  return {
    data: {
      nodes: [['left', [0, 0]], ['middle', [1000, 0]], ['right', [2000, 0]]],
      ways: [{ id: 'main', tags: { name: '测试线' }, nodes: ['left', 'middle', 'right'] }],
      stations: {
        osmA: { id: 'CR:甲', name: '甲', networkId: 'CR', pos: [500, 40] },
        osmB: { id: 'CR:乙', name: '乙', networkId: 'CR', pos: [1500, 30] },
      },
    },
    candidates: { 'CR:甲': [['osmA', [500, 40]]], 'CR:乙': [['osmB', [1500, 30]]] },
    context: {
      stationId: { 'CR:甲': 'osmA', 'CR:乙': 'osmB' },
      stationLoc: { 'CR:甲': [500, 40], 'CR:乙': [1500, 30] },
      stationDisplayDistances: { display_all: {}, display_highspeed: {}, display_local: {} },
    },
  };
}

test('shared spatial context preserves probe and formal attachment results without changing the original graph', () => {
  const { data, candidates, context } = stationFixture();
  const original = structuredClone(data);
  const coordinates = Object.fromEntries(data.nodes);
  const spatial = createStationSpatialContext(data.ways, coordinates);
  const initialDegree = { ...spatial.degree };
  const initialPairs = spatial.findClosePairs(context.stationLoc);
  const markers = collectStationCandidateWayMarkers(candidates, data.ways, coordinates);
  assert.deepEqual(collectStationCandidateWayMarkers(candidates, data.ways, coordinates, spatial), markers);
  const independent = connectStationToNodes(data, context);
  const shared = connectStationToNodes(data, context, spatial);
  assert.deepEqual(shared, independent);
  assert.ok(shared.nodes.length > data.nodes.length);
  assert.deepEqual(data, original);
  assert.deepEqual(spatial.degree, initialDegree);
  assert.deepEqual(spatial.findClosePairs(context.stationLoc), initialPairs);
  assert.deepEqual(collectStationCandidateWayMarkers(candidates, data.ways, coordinates, spatial), markers);
});

test('separate spatial builds retain independent coordinate snapshots and node degrees', () => {
  const { data, context } = stationFixture();
  const coordinates = Object.fromEntries(data.nodes);
  const first = createStationSpatialContext(data.ways, coordinates);
  coordinates.left![0] = 20000;
  coordinates.middle![0] = 21000;
  coordinates.right![0] = 22000;
  const secondWays = [{ id: 'other', nodes: ['left', 'middle', 'right', 'middle'] }];
  const second = createStationSpatialContext(secondWays, coordinates);
  assert.deepEqual(first.findClosePairs(context.stationLoc)['CR:甲'], ['left', 'middle', 'right']);
  assert.deepEqual(second.findClosePairs(context.stationLoc)['CR:甲'], []);
  assert.equal(first.degree.middle, 1);
  assert.equal(second.degree.middle, 2);
  assert.ok(Object.isFrozen(first.degree));
});

// 站台轮廓
test('osmium retains unnamed standalone platform relations and all member coordinates', () => {
  const output = buildOsmAreaData({
    nodes: new Map([
      ['1', { type: 'node', id: '1', lon: 116, lat: 39, tags: {} }],
      ['2', { type: 'node', id: '2', lon: 116.001, lat: 39, tags: {} }],
      ['3', { type: 'node', id: '3', lon: 116, lat: 39.001, tags: {} }],
    ]),
    ways: new Map([['10', { type: 'way', id: '10', nodes: ['1', '2', '3', '1'], tags: {} }]]),
    relations: new Map([['20', {
      type: 'relation', id: '20', tags: { type: 'multipolygon', railway: 'platform' },
      members: [{ type: 'w', ref: '10', role: 'outer' }],
    }]]),
  });
  assert.deepEqual(output.elements.filter((element) => element.type === 'node').map((element) => element.id), ['1', '2', '3']);
  assert.ok(output.elements.some((element) => element.type === 'way' && element.id === '10'));
  const elements = output.elements.map((element) => {
    const id = element.id;
    assert.ok(typeof id === 'string' || typeof id === 'number');
    return { ...element, id };
  });
  const projected = buildDataProcess1Output({ areas: [{ name: '中国', elements }] }, '2026-10-04');
  assert.equal(projected.platformOutlines.length, 1);
  assert.equal(projected.platformOutlines[0]?.id, 'relation:20');
  assert.equal(projected.platformOutlines[0]?.outlines[0]?.length, 4);
});

test('platform proximity includes segment interiors and excludes area-only containment', () => {
  assert.equal(isPlatformOutlineWithinRadius([[-300, 100], [300, 100]], [0, 0], 200), true);
  assert.equal(isPlatformOutlineWithinRadius([[-300, 200], [300, 200]], [0, 0], 200), false);
  assert.equal(isPlatformOutlineWithinRadius([[300, 0], [400, 0]], [0, 0], 200), false);
  assert.equal(isPlatformOutlineWithinRadius([[0, 100], [0, 100]], [0, 0], 200), true);
  assert.equal(isPlatformOutlineWithinRadius([
    [-300, -300], [300, -300], [300, 300], [-300, 300], [-300, -300],
  ], [0, 0], 200), false);
});

test('platforms use the default 250 metre radius and CR special station radii across grid cells', () => {
  const stations: StationMap = {
    normal: { id: 'CR:测试站', name: '测试站', networkId: 'CR', pos: [0, 0] },
    special: { id: 'CR:义乌', name: '义乌', networkId: 'CR', pos: [2000, 0] },
    otherNetwork: { id: 'TR:义乌', name: '义乌', networkId: 'TR', pos: [4000, 0] },
    far: { id: 'CR:远站', name: '远站', networkId: 'CR', pos: [5000, 0] },
  };
  const nearNormal: [number, number][] = [[-300, 249], [300, 249]];
  const farNormal: [number, number][] = [[-300, 250], [300, 250]];
  const nearSpecial: [number, number][] = [[1700, 599], [2300, 599]];
  const farSpecial: [number, number][] = [[1700, 600], [2300, 600]];
  const otherNetwork: [number, number][] = [[3700, 500], [4300, 500]];
  const output = attachPlatformOutlinesToStations(stations, [
    { id: 'relation:1', outlines: [nearNormal, farNormal] },
    { id: 'way:2', outlines: [farNormal] },
    { id: 'way:3', outlines: [nearSpecial, farSpecial] },
    { id: 'way:4', outlines: [otherNetwork] },
  ]);
  assert.equal(STATION_MATCH_RADIUS_METERS, 250);
  assert.equal(getStationRadius('CR:义乌'), 600);
  assert.equal(getStationRadius('TR:义乌'), 250);
  assert.deepEqual(output.normal?.platformOutlines, [nearNormal]);
  assert.deepEqual(output.special?.platformOutlines, [nearSpecial]);
  assert.equal(output.otherNetwork?.platformOutlines, undefined);
  assert.equal(output.far?.platformOutlines, undefined);
  assert.equal(stations.normal?.platformOutlines, undefined);
  assert.equal(attachPlatformOutlinesToStations(stations, undefined), stations);
});

test('unnamed and differently named platforms survive topology cleanup and match solely by distance', () => {
  const output = buildDataProcess1Output({ areas: [{ name: '中国', elements: [
    { type: 'node', id: 1, lon: 116, lat: 39, tags: { railway: 'station', name: '测试站' } },
    { type: 'node', id: 2, lon: 115.997, lat: 39.0001 },
    { type: 'node', id: 3, lon: 116.003, lat: 39.0001 },
    { type: 'node', id: 4, lon: 117, lat: 40 },
    { type: 'node', id: 5, lon: 117.001, lat: 40 },
    { type: 'way', id: 10, nodes: [2, 3], tags: { railway: 'platform' } },
    { type: 'way', id: 11, nodes: [2, 3], tags: { public_transport: 'platform', name: '一号站台' } },
    { type: 'way', id: 12, nodes: [4, 5], tags: { railway: 'platform', name: '测试站' } },
    { type: 'way', id: 13, nodes: [2, 999], tags: { railway: 'platform' } },
  ] }] }, '2026-10-04');
  assert.deepEqual(output.platformOutlines.map((platform) => platform.id), ['way:10', 'way:11', 'way:12']);
  const cleaned = buildDataProcess2Output(output);
  assert.deepEqual(cleaned.platformOutlines, output.platformOutlines);
  const stations = attachPlatformOutlinesToStations(output.stations, cleaned.platformOutlines);
  assert.equal(stations.s1?.platformOutlines?.length, 2);
  assert.equal(output.stations.s1 && 'platformOutlines' in output.stations.s1, false);
});

test('only the selected passenger station retains all outlines, including nearby unnamed platforms', () => {
  const ring: [number, number][] = [[0, 0], [100, 0], [100, 100], [0, 0]];
  const station: StationRecord = {
    id: 'CR:测试站', name: '测试站', networkId: 'CR', pos: [50, 50],
    nodes: ['n1'], cityName: '测试市', display_all: 0,
    buildingOutline: ring,
    trainStationBuildingOutlines: [ring],
    relationOutlines: [[ring]],
    trainStationBuildingRelationOutlines: [[ring]],
  };
  const stations: StationMap = {
    selected: station,
    duplicate: { ...station, pos: [75, 50] },
    technical: { ...station, id: 'CR:技术折返站', name: '技术折返站', display_all: -1 },
    freight: { ...station, id: 'CR:货运站', name: '货运站', nodes: [] },
  };
  const attached = attachPlatformOutlinesToStations(stations, [
    { id: 'way:platform', outlines: [[[0, 25], [100, 25]]] },
  ]);
  const before = structuredClone(attached);
  const output = retainPassengerStationOutlines(attached, {
    'CR:测试站': 'selected',
    'CR:技术折返站': 'technical',
  }, { 'CR:测试站': 2, 'CR:技术折返站': 0 });

  assert.deepEqual(output.selected, attached.selected);
  assert.equal(output.selected?.platformOutlines?.length, 1);
  for (const key of ['duplicate', 'technical', 'freight']) {
    assert.ok(attached[key]);
    assert.deepEqual(output[key], withoutStationOutlines(attached[key]));
    assert.equal(output[key]?.platformOutlines, undefined);
    assert.equal(output[key]?.buildingOutline, undefined);
    assert.equal(output[key]?.trainStationBuildingOutlines, undefined);
    assert.equal(output[key]?.relationOutlines, undefined);
    assert.equal(output[key]?.trainStationBuildingRelationOutlines, undefined);
    assert.deepEqual(output[key]?.nodes, attached[key].nodes);
  }
  assert.deepEqual(attached, before);
});

test('non-passenger output removes cached outlines even when a passenger candidate loses its graph nodes', () => {
  const encodedRing = [0, 0, 1000, 0, 0, 1000, -1000, -1000];
  const station: StationRecord = {
    id: 'CR:测试站', name: '测试站', networkId: 'CR', pos: [1000, 0],
    cityName: '测试市', display_all: 0,
    buildingOutline: encodedRing,
    trainStationBuildingOutlines: [encodedRing],
    relationOutlines: [[encodedRing]],
    trainStationBuildingRelationOutlines: [[encodedRing]],
    platformOutlines: [[0, 0, 1000, 0]],
  };
  const stations: StationMap = {
    lostNodes: station,
    duplicate: { ...station, pos: [100, 0] },
    freight: { ...station, id: 'CR:货运站', name: '货运站' },
  };
  const before = structuredClone(stations);
  const output = buildNonPassengerRailwayPoints(stations, new Map([['CR:测试站', [0, 0]]]));
  assert.equal(output['OSM:duplicate'], undefined);
  assert.deepEqual(output['OSM:lostNodes'], { ...withoutStationOutlines(station), id: 'OSM:lostNodes' });
  assert.ok(stations.freight);
  assert.deepEqual(output['OSM:freight'], { ...withoutStationOutlines(stations.freight), id: 'OSM:freight' });
  assert.deepEqual(stations, before);
});

test('open platform outlines round-trip through independent packed delta paths', () => {
  const outlines: [number, number][][] = [
    [[100, 200], [101.2, 200]],
    [[300, 400], [300, 401.5]],
  ];
  const encoded = encodePlatformOutlinesWithDelta(outlines);
  assert.deepEqual(encoded, [[1000, 2000, 12, 0], [3000, 4000, 0, 15]]);
  assert.deepEqual(decodePlatformOutlinesWithDelta(encoded), outlines);
  assert.deepEqual(decodePlatformOutlinesWithDelta(outlines), outlines);
  assert.equal(decodePlatformOutlinesWithDelta([[1, 2, 3], [[1, 2]]]), undefined);
});
