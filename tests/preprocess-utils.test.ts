import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { createCoreFromOsmBytes } from '../core/index.ts';
import { encodeOsmHybrid } from '../core/codecs.ts';
import { findShortestPathOnRoute, prepareRoute } from '../core/routing.ts';
import {
  buildDataManifest,
  buildDataProcess5Output,
  buildPublishedTrainSchedule,
  buildStationPinyinMap,
  validatePublishedStationMap,
  validatePublishedTrainSchedule,
} from '../preprocess/pipeline/data-process-5.ts';
import { attachStationIdsToSchedule, attachTrainIdentitiesToSchedule, buildStationCityNameMap, mergeCityNamesIntoSchedule, mergeSchedule, withTrainScheduleMetadata } from '../preprocess/lib/schedule.ts';
import { buildOsmAreaData } from '../preprocess/download/download-OSM-osmium.ts';
import {
  assertDataProcess0Prerequisites,
  buildDataProcess1Output,
} from '../preprocess/pipeline/data-process-0.ts';
import {
  buildDataProcess2Output,
  extractNearPointPairsFromDifferentWays,
} from '../preprocess/pipeline/data-process-1.ts';
import {
  calculateStationMarkerDirectionSpreadPenalty,
  resolveConflictStations,
  collectStationCandidateWayMarkers,
  isPassengerTrainScheduleMap,
  type StationWayMarker,
} from '../preprocess/pipeline/data-process-2.ts';
import {
  buildDataProcess4Output,
  buildRouteGraph,
  extractOsmWayId,
  encodeStationBuildingOutlineWithDelta,
  encodeStationOutlineRingsWithDelta,
  encodeStationRelationOutlinesWithDelta,
  matchNeighborWays,
} from '../preprocess/pipeline/data-process-3.ts';
import type { Coord2D, StationMap, WayNodeIdRecord } from '../preprocess/contracts.ts';

test('data-process-0 reports missing merged train schedule before processing OSM', (context) => {
  const downloadRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ocrim-data-process-0-'));
  context.after(() => fs.rmSync(downloadRoot, { recursive: true, force: true }));

  fs.writeFileSync(path.join(downloadRoot, 'train_schedule_CR.json'), '{}');

  assert.throws(
    () => assertDataProcess0Prerequisites(downloadRoot),
    /缺少 .*trains-0\.json。请先运行：npm run download-TR/,
  );

  fs.writeFileSync(path.join(downloadRoot, 'trains-0.json'), '{}');
  assert.doesNotThrow(() => assertDataProcess0Prerequisites(downloadRoot));
});

test('data-process-2 accepts train schedule metadata without treating it as a train', () => {
  assert.equal(isPassengerTrainScheduleMap({
    metadata: {
      dataFetchDate: '2026-09-14',
      trainScheduleDate: '2026-09-14',
    },
    'CR:G1': {
      id: 'CR:G1',
      name: 'G1',
      network: 'CR',
      stops: [{ station: '北京南', stationId: 'CR:北京南' }],
    },
  }), true);

  assert.equal(isPassengerTrainScheduleMap({ metadata: '2026-09-14' }), false);
});

test('near-point diagnostics only retain pairs without a shared way', () => {
  const coordinates: Record<string, Coord2D> = {
    a: [0, 0],
    b: [0.04, 0],
    c: [0.08, 0],
    d: [0.06, 0],
  };
  const closePairs = {
    a: ['a', 'b', 'c', 'd'],
    b: ['a', 'b', 'c', 'd'],
    c: ['a', 'b', 'c', 'd'],
    d: ['a', 'b', 'c', 'd'],
  };
  const ways: WayNodeIdRecord[] = [
    { id: 10, nodes: ['a', 'b'] },
    { id: 20, nodes: ['c'] },
  ];

  const pairs = extractNearPointPairsFromDifferentWays(closePairs, coordinates, ways);

  assert.deepEqual(
    pairs.map((pair) => pair.nodes.map((node) => node.id)),
    [['a', 'c'], ['b', 'c']],
  );
  assert.deepEqual(pairs[0]!.nodes[0]!.wayIds, ['10']);
  assert.deepEqual(pairs[0]!.nodes[1]!.wayIds, ['20']);
  assert.ok(pairs.every((pair) => pair.distanceMeters < 0.1));
});

test('data-process-2 topology cleanup preserves coincident node IDs', () => {
  const output = buildDataProcess2Output({
    nodes: [
      ['a', [0, 0]],
      ['b', [0, 0]],
      ['x', [10, 0]],
      ['y', [20, 0]],
    ],
    ways: [
      { id: 10, nodes: ['a', 'x'] },
      { id: 20, nodes: ['b', 'y'] },
    ],
  });

  assert.deepEqual(output.ways.map((way) => way.nodes), [
    ['a', 'x'],
    ['b', 'y'],
  ]);
  assert.deepEqual(output.nodes.map(([nodeId]) => nodeId), ['a', 'b', 'x', 'y']);
});

test('station candidate way probing records markers without changing ways', () => {
  const coordinates: Record<string, Coord2D> = {
    mainLeft: [-100, 0],
    mainRight: [100, 0],
    freightLeft: [900, 0],
    freightRight: [1100, 0],
    crossoverLeft: [1900, 0],
    crossoverRight: [2100, 0],
  };
  const ways: WayNodeIdRecord[] = [
    { id: 'main', nodes: ['mainLeft', 'mainRight'], tags: { name: '客运线' } },
    { id: 'freight', nodes: ['freightLeft', 'freightRight'], tags: { name: '货运线' } },
    {
      id: 'crossover',
      nodes: ['crossoverLeft', 'crossoverRight'],
      tags: { name: '场内联络线', service: 'crossover' },
    },
  ];
  const originalWays = structuredClone(ways);

  const markers = collectStationCandidateWayMarkers(
    {
      同名站: [
        ['passenger-candidate', [0, 10]],
        ['freight-candidate', [1000, 10]],
        ['crossover-candidate', [2000, 10]],
      ],
    },
    ways,
    coordinates,
  );

  assert.deepEqual(ways, originalWays);
  assert.deepEqual(markers['passenger-candidate']?.map((marker) => marker.wayName), ['客运线']);
  assert.deepEqual(markers['freight-candidate']?.map((marker) => marker.wayName), ['货运线']);
  assert.deepEqual(markers['crossover-candidate']?.map((marker) => marker.wayName), [undefined]);
});

test('OSM cleanup preserves empty and crossover names without writing Unknown', () => {
  const output = buildDataProcess1Output({
    areas: [{
      name: '中国',
      elements: [
        { type: 'way', id: 1, nodes: [1, 2], tags: { railway: 'rail' } },
        {
          type: 'way',
          id: 2,
          nodes: [2, 3],
          tags: { railway: 'rail', name: '场内铁路', service: 'crossover' },
        },
        { type: 'way', id: 3, nodes: [3, 4], tags: { railway: 'rail', name: 'ABC' } },
      ],
    }],
  }, '2026-08-08');

  assert.equal(output.ways.find((way) => way.id === 'w1')?.tags.name, '');
  assert.equal(output.ways.find((way) => way.id === 'w2')?.tags.name, '场内线');
  assert.equal(output.ways.find((way) => way.id === 'w3')?.tags.name, '');
  assert.ok(output.ways.every((way) => way.tags.name !== 'Unknown'));
});

test('duplicate station resolution maximizes shared way names with schedule neighbors', () => {
  const resolved = resolveConflictStations(
    {
      同名站: [
        ['passenger-candidate', [0, 0]],
        ['freight-candidate', [1000, 0]],
      ],
      前站: [['previous-station', [-1000, 0]]],
    },
    {
      同名站: new Set(['前站']),
      前站: new Set(['同名站']),
    },
    {
      'passenger-candidate': [
        { wayId: 'passenger-way', wayName: '客运线', coordinate: [0, 10], distance: 10 },
      ],
      'freight-candidate': [
        { wayId: 'freight-way', wayName: '货运线', coordinate: [1000, 10], distance: 10 },
      ],
      'previous-station': [
        { wayId: 'previous-way', wayName: '客运线', coordinate: [-1000, 10], distance: 10 },
      ],
    },
  );

  assert.equal(resolved['同名站']?.[0]?.[0], 'passenger-candidate');
});

test('duplicate station direction tie-break avoids a candidate between markers', () => {
  const centerMarkers: StationWayMarker[] = [
    { wayId: 'center-main', wayName: '主线', coordinate: [0, 10], distance: 10 },
    { wayId: 'center-branch', wayName: '支线', coordinate: [0, -10], distance: 10 },
  ];
  const sideMarkers: StationWayMarker[] = [
    { wayId: 'side-main', wayName: '主线', coordinate: [110, 10], distance: 10 },
    { wayId: 'side-branch', wayName: '支线', coordinate: [110, -10], distance: 10 },
  ];
  const neighboringStationWayNames = new Set(['主线', '支线']);

  assert.ok(
    calculateStationMarkerDirectionSpreadPenalty([100, 0], sideMarkers, neighboringStationWayNames)
      < calculateStationMarkerDirectionSpreadPenalty(
        [0, 0],
        centerMarkers,
        neighboringStationWayNames,
      ),
  );

  const resolved = resolveConflictStations(
    {
      同名站: [
        ['center-candidate', [0, 0]],
        ['side-candidate', [100, 0]],
      ],
      邻站: [['neighbor-candidate', [1000, 0]]],
    },
    {
      同名站: new Set(['邻站']),
      邻站: new Set(['同名站']),
    },
    {
      'center-candidate': centerMarkers,
      'side-candidate': sideMarkers,
      'neighbor-candidate': [
        { wayId: 'neighbor-main', wayName: '主线', coordinate: [1000, 10], distance: 10 },
        { wayId: 'neighbor-branch', wayName: '支线', coordinate: [1000, -10], distance: 10 },
      ],
    },
  );

  assert.equal(resolved['同名站']?.[0]?.[0], 'side-candidate');
});

test('osmium retains station buildings and multipolygon members', () => {
  const output = buildOsmAreaData({
    nodes: new Map([
      ['1', { type: 'node', id: '1', lon: 116, lat: 39, tags: {} }],
      ['2', { type: 'node', id: '2', lon: 116.01, lat: 39, tags: {} }],
      ['3', { type: 'node', id: '3', lon: 116.01, lat: 39.01, tags: {} }],
      ['4', { type: 'node', id: '4', lon: 116, lat: 39.01, tags: {} }],
    ]),
    ways: new Map([
      ['10', {
        type: 'way',
        id: '10',
        nodes: ['1', '2', '3', '4', '1'],
        tags: { building: 'train_station', name: '测试站' },
      }],
      ['11', {
        type: 'way',
        id: '11',
        nodes: ['1', '2', '3'],
        tags: {},
      }],
      ['12', {
        type: 'way',
        id: '12',
        nodes: ['3', '4', '1'],
        tags: {},
      }],
      ['13', {
        type: 'way',
        id: '13',
        nodes: ['1', '2', '3', '4', '1'],
        tags: { building: 'train_station', name: '地铁站房', subway: 'yes' },
      }],
      ['14', {
        type: 'way',
        id: '14',
        nodes: ['1', '2', '3', '4', '1'],
        tags: {},
      }],
      ['15', {
        type: 'way',
        id: '15',
        nodes: ['1', '2', '3', '4', '1'],
        tags: { public_transport: 'platform' },
      }],
      ['16', {
        type: 'way',
        id: '16',
        nodes: ['1', '2', '3', '4', '1'],
        tags: { public_transport: 'platform' },
      }],
      ['17', {
        type: 'way',
        id: '17',
        nodes: ['1', '2', '3', '4', '1'],
        tags: {},
      }],
    ]),
    relations: new Map([
      ['20', {
        type: 'relation',
        id: '20',
        members: [
          { type: 'w', ref: '11', role: 'outer' },
          { type: 'w', ref: '12', role: 'outer' },
        ],
        tags: { type: 'multipolygon', building: 'train_station', name: '测试站' },
      }],
      ['21', {
        type: 'relation',
        id: '21',
        members: [
          { type: 'w', ref: '14', role: 'outer' },
        ],
        tags: {
          type: 'multipolygon',
          building: 'train_station',
          name: '轻轨站房',
          light_rail: 'yes',
        },
      }],
      ['22', {
        type: 'relation',
        id: '22',
        members: [
          { type: 'w', ref: '15', role: 'platform' },
          { type: 'r', ref: '24', role: 'platform' },
        ],
        tags: {
          type: 'public_transport',
          public_transport: 'stop_area',
          name: '测试站',
        },
      }],
      ['23', {
        type: 'relation',
        id: '23',
        members: [
          { type: 'w', ref: '16', role: 'platform' },
        ],
        tags: {
          type: 'public_transport',
          public_transport: 'stop_area',
          name: '地铁测试站',
          subway: 'yes',
        },
      }],
      ['24', {
        type: 'relation',
        id: '24',
        members: [
          { type: 'w', ref: '17', role: 'outer' },
        ],
        tags: { type: 'multipolygon', public_transport: 'platform' },
      }],
    ]),
  });

  assert.ok(output.elements.some((element) => element.type === 'way' && element.id === '10'));
  assert.ok(output.elements.some((element) => element.type === 'way' && element.id === '11'));
  assert.ok(output.elements.some((element) => element.type === 'node' && element.id === '1'));
  const relation = output.elements.find((element) => element.type === 'relation' && element.id === '20');
  assert.deepEqual(relation?.members, [
    { type: 'way', ref: '11', role: 'outer' },
    { type: 'way', ref: '12', role: 'outer' },
  ]);
  assert.ok(output.elements.some((element) => element.type === 'relation' && element.id === '22'));
  assert.ok(output.elements.some((element) => element.type === 'relation' && element.id === '24'));
  assert.ok(output.elements.some((element) => element.type === 'way' && element.id === '15'));
  assert.ok(output.elements.some((element) => element.type === 'way' && element.id === '17'));
  // 有自身站台标签的对象独立下载，不依赖 stop_area 的名称或归属。
  assert.ok(output.elements.some((element) => element.type === 'way' && element.id === '16'));
  assert.ok(!output.elements.some((element) => ['13', '14', '21', '23'].includes(String(element.id))));
});

test('buildDataProcess1Output preserves a closed railway station building outline', () => {
  const output = buildDataProcess1Output({
    metadata: { dataFetchDate: '2026-08-08' },
    areas: [{
      name: '中国',
      elements: [
        {
          type: 'way',
          id: 10,
          nodes: [1, 2, 3, 1],
          center: { lon: 116.001, lat: 39.001 },
          tags: { railway: 'station', building: 'train_station', name: '测试站' },
        },
        { type: 'node', id: 1, lon: 116, lat: 39 },
        { type: 'node', id: 2, lon: 116.002, lat: 39 },
        { type: 'node', id: 3, lon: 116.001, lat: 39.002 },
        {
          type: 'node',
          id: 20,
          lon: 116.01,
          lat: 39.01,
          tags: { railway: 'station', name: '点状站' },
        },
        {
          type: 'way',
          id: 30,
          nodes: [1, 2, 3, 1],
          center: { lon: 116.001, lat: 39.001 },
          tags: {
            railway: 'station',
            building: 'train_station',
            name: '地铁站',
            subway: 'yes',
          },
        },
      ],
    }],
  }, '2026-08-08');

  const outline = output.stations.s10!.buildingOutline;
  assert.equal(outline?.length, 4);
  assert.deepEqual(outline?.[0], outline?.[outline.length - 1]);
  assert.equal(output.stations.s20!.buildingOutline, undefined);
  assert.equal(output.stations.s30, undefined);
});

test('buildDataProcess1Output collects platforms separately from named station/building polygons', () => {
  const output = buildDataProcess1Output({
    areas: [{
      name: '中国',
      elements: [
        {
          type: 'node',
          id: 100,
          lon: 116,
          lat: 39,
          tags: { railway: 'station', name: '测试站' },
        },
        {
          type: 'way',
          id: 200,
          nodes: [201, 202, 203, 201],
          tags: { building: 'train_station', name: '测试站' },
        },
        {
          type: 'way',
          id: 205,
          nodes: [201, 202, 203, 201],
          tags: {
            building: 'train_station',
            name: '测试站',
            station: 'subway',
          },
        },
        {
          type: 'way',
          id: 210,
          nodes: [211, 212, 213, 211],
          tags: { building: 'train_station', name: '测试站' },
        },
        {
          type: 'relation',
          id: 300,
          tags: { type: 'multipolygon', building: 'train_station', name: '测试站' },
          members: [
            { type: 'way', ref: 301, role: 'outer' },
            { type: 'way', ref: 302, role: 'outer' },
            { type: 'way', ref: 303, role: 'inner' },
          ],
        },
        {
          type: 'relation',
          id: 400,
          tags: {
            type: 'multipolygon',
            building: 'train_station',
            name: '测试站',
            monorail: 'yes',
          },
          members: [
            { type: 'way', ref: 401, role: 'outer' },
          ],
        },
        {
          type: 'relation',
          id: 500,
          tags: { type: 'multipolygon', railway: 'station', name: '测试站' },
          members: [
            { type: 'way', ref: 501, role: 'outer' },
          ],
        },
        {
          type: 'relation',
          id: 600,
          tags: {
            type: 'public_transport',
            public_transport: 'stop_area',
            name: '测试站',
          },
          members: [
            { type: 'way', ref: 601, role: 'platform' },
            { type: 'relation', ref: 602, role: 'platform' },
          ],
        },
        {
          type: 'relation',
          id: 602,
          tags: { type: 'multipolygon', public_transport: 'platform' },
          members: [
            { type: 'way', ref: 603, role: 'outer' },
          ],
        },
        {
          type: 'relation',
          id: 700,
          tags: {
            type: 'public_transport',
            public_transport: 'stop_area',
            name: '测试站',
            light_rail: 'yes',
          },
          members: [
            { type: 'way', ref: 701, role: 'platform' },
          ],
        },
        { type: 'way', id: 401, nodes: [201, 202, 203, 201] },
        { type: 'way', id: 501, nodes: [201, 202, 203, 201] },
        { type: 'way', id: 601, nodes: [201, 202, 203, 201] },
        { type: 'way', id: 603, nodes: [201, 202, 203, 201] },
        { type: 'way', id: 701, nodes: [201, 202, 203, 201] },
        { type: 'way', id: 301, nodes: [311, 312, 313] },
        { type: 'way', id: 302, nodes: [313, 314, 311] },
        { type: 'way', id: 303, nodes: [321, 322, 323, 321] },
        { type: 'node', id: 201, lon: 115.999, lat: 38.999 },
        { type: 'node', id: 202, lon: 116.001, lat: 38.999 },
        { type: 'node', id: 203, lon: 116, lat: 39.001 },
        { type: 'node', id: 211, lon: 117, lat: 40 },
        { type: 'node', id: 212, lon: 117.001, lat: 40 },
        { type: 'node', id: 213, lon: 117, lat: 40.001 },
        { type: 'node', id: 311, lon: 115.998, lat: 38.998 },
        { type: 'node', id: 312, lon: 116.002, lat: 38.998 },
        { type: 'node', id: 313, lon: 116.002, lat: 39.002 },
        { type: 'node', id: 314, lon: 115.998, lat: 39.002 },
        { type: 'node', id: 321, lon: 115.999, lat: 38.999 },
        { type: 'node', id: 322, lon: 116.001, lat: 38.999 },
        { type: 'node', id: 323, lon: 116, lat: 39.001 },
      ],
    }],
  }, '2026-08-08');

  const station = output.stations.s100!;
  assert.equal(station.trainStationBuildingOutlines?.length, 1);
  assert.equal(station.relationOutlines?.length, 1);
  assert.equal(station.trainStationBuildingRelationOutlines?.length, 1);
  assert.equal(station.trainStationBuildingRelationOutlines?.[0]?.length, 2);
  assert.deepEqual(
    station.trainStationBuildingRelationOutlines?.[0]?.[0]?.[0],
    station.trainStationBuildingRelationOutlines?.[0]?.[0]?.at(-1),
  );
  assert.equal('platformOutlines' in station, false);
  assert.deepEqual(output.platformOutlines.map((platform) => platform.id), ['relation:602', 'way:601']);
  assert.equal(output.ways.length, 0);
});

test('station building outlines use the packed 0.1-meter delta encoding', () => {
  assert.deepEqual(
    encodeStationBuildingOutlineWithDelta([
      [100, 200],
      [101.2, 200],
      [101.2, 201.5],
      [100, 200],
    ]),
    [1000, 2000, 12, 0, 0, 15, -12, -15],
  );
  assert.equal(encodeStationBuildingOutlineWithDelta([[100, 200], [101, 200]]), undefined);
  assert.deepEqual(
    encodeStationOutlineRingsWithDelta([[
      [100, 200],
      [101.2, 200],
      [101.2, 201.5],
      [100, 200],
    ]]),
    [[1000, 2000, 12, 0, 0, 15, -12, -15]],
  );
  assert.deepEqual(
    encodeStationRelationOutlinesWithDelta([[ [
      [100, 200],
      [101.2, 200],
      [101.2, 201.5],
      [100, 200],
    ] ]]),
    [[[1000, 2000, 12, 0, 0, 15, -12, -15]]],
  );
  assert.equal(
    encodeStationRelationOutlinesWithDelta([[ [[100, 200], [101, 200]], [
      [100, 200],
      [101.2, 200],
      [101.2, 201.5],
      [100, 200],
    ] ]]),
    undefined,
  );
});

test('extractOsmWayId preserves the source ID through pipeline split suffixes', () => {
  assert.equal(extractOsmWayId('w123456'), 123456);
  assert.equal(extractOsmWayId('w123456_2_a'), 123456);
  assert.throws(() => extractOsmWayId('n123456'), /无法从流水线 way ID 提取/);
  assert.throws(() => extractOsmWayId('w9007199254740992'), /无法从流水线 way ID 提取/);
});

test('buildRouteGraph keeps OSM way IDs aligned with merged geometry segments', () => {
  const coordinates: Record<string, Coord2D> = {
    n1: [0, 0],
    n2: [100, 0],
    n3: [200, 0],
  };
  const stations: StationMap = {
    s1: { id: 'CR:测试站', name: '测试站', networkId: 'CR', pos: [0, 0], nodes: ['n1'] },
  };
  const ways: WayNodeIdRecord[] = [
    { id: 'w100_1', nodes: ['n1', 'n2'], tags: { name: '测试线' }, len: 0.1 },
    { id: 'w200_a', nodes: ['n2', 'n3'], tags: { name: '测试线' }, len: 0.1 },
  ];

  const output = buildRouteGraph(
    { nodes: Object.entries(coordinates), stations, ways },
    coordinates,
    new Set(['n1']),
  );

  assert.equal(output.ways.length, 1);
  assert.equal(output.ways[0]!.ways?.length, 2);
  assert.deepEqual(output.ways[0]!.osmWayIds, [100, 200]);
  assert.equal(output.ways[0]!.segmentMaxspeeds, undefined);
  assert.equal(output.ways[0]!.segmentLengths, undefined);
});

test('preprocessing and publication keep the distances needed to sum segment route costs', () => {
  const nodes: Array<[string, Coord2D]> = [
    ['n1', [0, 0]], ['n2', [1000, 0]], ['n3', [2000, 0]], ['n4', [3000, 0]], ['n5', [4000, 0]],
  ];
  const stations: StationMap = {
    'CR:甲站': { id: 'CR:甲站', name: '甲站', networkId: 'CR', pos: [0, 0], nodes: ['n1'] },
    'CR:乙站': { id: 'CR:乙站', name: '乙站', networkId: 'CR', pos: [4000, 0], nodes: ['n5'] },
  };
  const ways = ['160', undefined, '250', '90'].map((maxspeed, index) => ({
    id: `w${100 + index}`,
    nodes: [nodes[index]![0], nodes[index + 1]![0]],
    tags: { name: '测试线', usage: 'main', maxspeed },
    len: 1,
  }));

  const { data } = buildDataProcess4Output({ nodes, stations, ways });
  assert.equal(data.ways.length, 1);
  const core = createCoreFromOsmBytes(encodeOsmHybrid(data), 'OSM.bin.br');
  const way = core.rail.data.ways[0]!;
  assert.equal(way.tags.maxspeed, '250');
  assert.deepEqual(way.segmentMaxspeeds, ['160', null, '250', '90']);
  assert.deepEqual(way.segmentLengths, [1, 1, 1, 1]);
  assert.deepEqual(way.osmWayIds, [100, 101, 102, 103]);
  assert.equal(way.ways.length, 4);
  assert.equal(way.len, 4);
  const prepared = prepareRoute(core);
  for (const [nodeId] of way.endpos) {
    assert.deepEqual(prepared.route.adjacencyList.get(nodeId)?.[0]?.travelCost, [4 / 0.9, 5.5]);
  }
  const result = findShortestPathOnRoute(prepared, way.endpos.map(([nodeId]) => [nodeId]), true);
  assert.equal(result?.score, 5.5);
  assert.deepEqual(result?.dists, [4]);

  const stationBoundary = buildRouteGraph({ nodes, stations, ways }, Object.fromEntries(nodes), new Set(['n1', 'n3', 'n5']));
  assert.deepEqual(stationBoundary.ways.map(edge => edge.tags.maxspeed), ['160', '250']);
});

test('mixed speed loops keep every geometry segment when the last speed boundary is merged', () => {
  const coordinates: Record<string, Coord2D> = { n1: [0, 0], n2: [100, 0], n3: [100, 100] };
  const ways: WayNodeIdRecord[] = [
    { id: 'w100', nodes: ['n1', 'n2'], tags: { name: '环线', maxspeed: '90' } },
    { id: 'w200', nodes: ['n2', 'n3'], tags: { name: '环线', maxspeed: '160' } },
    { id: 'w300', nodes: ['n3', 'n1'], tags: { name: '环线', maxspeed: '250' } },
  ];
  const output = buildRouteGraph({ nodes: Object.entries(coordinates), stations: {}, ways }, coordinates, new Set());
  assert.equal(output.ways.length, 1);
  const [loop] = output.ways;
  assert.equal(loop!.endpos[0]?.[0], loop!.endpos[1]?.[0]);
  assert.equal(loop!.tags.maxspeed, '250');
  assert.deepEqual(loop!.segmentMaxspeeds?.slice().sort(), ['160', '250', '90']);
});

test('matchNeighborWays detects parallel tracks and marks isolated tracks without global polyline caches', () => {
  const makeWay = (id: number, name: string, y: number) => ({
    id,
    tags: { name },
    endpos: [[id * 2, 0], [id * 2 + 1, 180]] as Array<[number, number]>,
    len: 4,
    ways: [{
      nodes: [[0, y], [4000, y]] as Coord2D[],
      tag: 'N',
    }],
  });
  const output = matchNeighborWays({
    ways: [
      makeWay(0, '测试线', 0),
      makeWay(1, '测试线', 50),
      makeWay(2, '孤立线', 1000),
    ],
    stations: {},
  });

  assert.deepEqual(output.ways[0]!.neighbour, [1]);
  assert.deepEqual(output.ways[1]!.neighbour, [0]);
  assert.equal(output.ways[2]!.oneway, 2);
});

test('buildStationCityNameMap reads city names from station info objects and arrays', () => {
  assert.deepEqual(
    buildStationCityNameMap({
      北京南: { telecode: 'VNP', cityName: '北京' },
      无城市: { telecode: 'XXX' },
      旧格式: 'ABC',
    }),
    {
      北京南: '北京',
    },
  );

  assert.deepEqual(
    buildStationCityNameMap([
      { name: '上海虹桥', telecode: 'AOH', location: '上海' },
      { name: '广州南', telecode: 'IZQ', cityName: '广州' },
    ]),
    {
      上海虹桥: '上海',
      广州南: '广州',
    },
  );
});

test('buildStationPinyinMap reads optional full and initial pinyin without requiring every station', () => {
  assert.deepEqual(
    buildStationPinyinMap({
      北京南: { pinyin: 'bei jing nan', pinyin_short: 'BJN' },
      上海虹桥: { fullPinyin: 'shanghaihongqiao', shortPinyin: 'shhq' },
      无拼音: { cityName: '测试' },
    }),
    {
      北京南: { full: 'beijingnan', initials: 'bjn' },
      上海虹桥: { full: 'shanghaihongqiao', initials: 'shhq' },
    },
  );

  assert.deepEqual(
    buildStationPinyinMap([
      { name: '广州南', pinyin: 'guangzhounan', pinyin_short: 'gzn' },
      { name: '仅首字母', pinyin_short: 'jzm' },
      { name: '无拼音' },
    ]),
    {
      广州南: { full: 'guangzhounan', initials: 'gzn' },
      仅首字母: { initials: 'jzm' },
    },
  );
});

test('mergeCityNamesIntoSchedule writes cityName onto matching train stops', () => {
  const { trainSchedule, mergedCount } = mergeCityNamesIntoSchedule(
    {
      'CR:G1': {
        id: 'CR:G1', name: 'G1', network: 'CR',
        stops: [
          { station: '北京南', arrive: '08:00', leave: '08:00' },
          { station: '上海虹桥', arrive: '12:00', leave: '12:05' },
        ],
      },
      'TR:1': {
        id: 'TR:1', name: '1', network: 'TR',
        stops: [
          { station: '臺北', arrive: '08:00', leave: '08:02' },
        ],
      },
      metadata: {
        dataFetchDate: '2026-07-08',
        trainScheduleDate: '2026-07-08',
      },
    },
    {
      北京南: '北京',
      上海虹桥: '上海',
    },
  );

  assert.equal(mergedCount, 2);
  assert.deepEqual(trainSchedule['CR:G1'].stops, [
    { station: '北京南', arrive: '08:00', leave: '08:00', cityName: '北京' },
    { station: '上海虹桥', arrive: '12:00', leave: '12:05', cityName: '上海' },
  ]);
  assert.deepEqual(trainSchedule['TR:1'].stops, [
    { station: '臺北', arrive: '08:00', leave: '08:02' },
  ]);
  assert.deepEqual(trainSchedule.metadata, {
    dataFetchDate: '2026-07-08',
    trainScheduleDate: '2026-07-08',
  });
});

test('mergeSchedule applies CR city metadata only to CR source stops with duplicate TR and THSR names', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ocrim-schedule-cities-'));
  const previousDirectory = process.cwd();
  const cr = {
    G1: { stops: [
      { station: '南靖', arrive: '08:00', leave: '08:01' },
      { station: '太原', arrive: '09:00', leave: '09:01', cityName: '旧城市' },
    ] },
  };
  const tr = {
    'TR:1': { id: 'TR:1', name: '1', network: 'TR', stops: [
      { station: '南靖', arrive: '10:00', leave: '10:01' },
      { station: '太原', arrive: '11:00', leave: '11:01', cityName: '臺中' },
    ] },
    'THSR:0203': { id: 'THSR:0203', name: '0203', network: 'THSR', stops: [
      { station: '太原', arrive: '12:00', leave: '12:01', cityName: '新竹' },
    ] },
  };
  try {
    process.chdir(directory);
    fs.mkdirSync('downloads/demo', { recursive: true });
    fs.writeFileSync('downloads/demo/train_schedule_CR.json', JSON.stringify(cr));
    fs.writeFileSync('downloads/demo/train_schedule_TR.json', JSON.stringify(tr));
    fs.writeFileSync('downloads/demo/station_info.json', JSON.stringify({ 南靖: { cityName: '漳州' }, 太原: { cityName: '太原' } }));

    mergeSchedule(path.join('downloads', 'demo'), '2026-10-01');
    const merged = JSON.parse(fs.readFileSync('downloads/demo/trains-0.json', 'utf8'));
    assert.deepEqual(merged['CR:G1'].stops, [
      { ...cr.G1.stops[0], stationId: 'CR:南靖', cityName: '漳州' },
      { ...cr.G1.stops[1], stationId: 'CR:太原', cityName: '太原' },
    ]);
    assert.deepEqual(merged['TR:1'].stops, [
      { ...tr['TR:1'].stops[0], stationId: 'TR:南靖' },
      { ...tr['TR:1'].stops[1], stationId: 'TR:太原' },
    ]);
    assert.deepEqual(merged['THSR:0203'].stops, [
      { ...tr['THSR:0203'].stops[0], stationId: 'THSR:太原' },
    ]);
    assert.equal(merged.metadata.trainScheduleDate, '2026-10-01');
    assert.deepEqual(JSON.parse(fs.readFileSync('downloads/demo/train_schedule_CR.json', 'utf8')), cr);
    assert.deepEqual(JSON.parse(fs.readFileSync('downloads/demo/train_schedule_TR.json', 'utf8')), tr);
  } finally {
    process.chdir(previousDirectory);
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('attachStationIdsToSchedule separates unique station IDs from display names', () => {
  const source: Record<string, {
    id: string;
    name: string;
    network: string;
    stops: Array<{ station: string; stationId?: string; arrive: string; leave: string }>;
  }> = {
    'CR:G1': {
      id: 'CR:G1', name: 'G1', network: 'CR',
      stops: [{ station: '北京南', arrive: '08:00', leave: '08:01' }],
    },
    'TR:1': {
      id: 'TR:1', name: '1', network: 'TR',
      stops: [{ station: '臺北', arrive: '09:00', leave: '09:01' }],
    },
    'THSR:0203': {
      id: 'THSR:0203', name: '0203', network: 'THSR',
      stops: [{ station: '臺北', arrive: '10:00', leave: '10:01' }],
    },
  };
  const schedule = attachStationIdsToSchedule(source);

  assert.equal((schedule['CR:G1'] as typeof source[string]).stops[0]!.stationId, 'CR:北京南');
  assert.equal((schedule['TR:1'] as typeof source[string]).stops[0]!.stationId, 'TR:臺北');
  assert.equal((schedule['THSR:0203'] as typeof source[string]).stops[0]!.stationId, 'THSR:臺北');
  assert.equal((schedule['TR:1'] as typeof source[string]).stops[0]!.station, '臺北');
  assert.equal((schedule['THSR:0203'] as typeof source[string]).stops[0]!.station, '臺北');
});

test('attachTrainIdentitiesToSchedule separates unique IDs from duplicate display names', () => {
  const crSchedule = attachTrainIdentitiesToSchedule({
    1: { stops: [] },
  }, 'CR');
  const trSchedule = attachTrainIdentitiesToSchedule({
    'TR:1': { id: 'TR:1', name: '1', network: 'TR', stops: [] },
  });

  assert.deepEqual(crSchedule['CR:1'], {
    id: 'CR:1',
    name: '1',
    network: 'CR',
    stops: [],
  });
  assert.deepEqual(trSchedule['TR:1'], {
    id: 'TR:1',
    name: '1',
    network: 'TR',
    stops: [],
  });
  assert.equal((crSchedule['CR:1'] as { name: string }).name, (trSchedule['TR:1'] as { name: string }).name);
});

test('published data validation allows duplicate names but rejects old identity formats', () => {
  assert.doesNotThrow(() => validatePublishedStationMap({
    'TR:臺北': { id: 'TR:臺北', name: '臺北', pos: [0, 0] },
    'THSR:臺北': { id: 'THSR:臺北', name: '臺北', pos: [1, 1] },
  }, 'OSM.stations'));
  assert.throws(
    () => validatePublishedStationMap({ 臺北: { name: '臺北', pos: [0, 0] } }, 'OSM.stations'),
    /缺少非空 id/,
  );
  assert.throws(
    () => validatePublishedStationMap({ wrong: { id: 'TR:臺北', name: '臺北', pos: [0, 0] } }, 'OSM.stations'),
    /字典 key 与 id 不一致/,
  );

  assert.doesNotThrow(() => validatePublishedTrainSchedule({
    stationPinyinByName: {
      北京: { full: 'beijing', initials: 'bj' },
      臺北: { initials: 'tb' },
    },
    'CR:1': { id: 'CR:1', name: '1', network: 'CR', stops: [{ stationId: 'CR:北京', station: '北京' }] },
    'TR:1': { id: 'TR:1', name: '1', network: 'TR', stops: [{ stationId: 'TR:臺北', station: '臺北' }] },
  }));
  assert.doesNotThrow(() => validatePublishedTrainSchedule({
    'TR:1': { id: 'TR:1', name: '1', network: 'TR', stops: [{ stationId: 'TR:臺北', station: '臺北' }] },
  }));
  assert.throws(
    () => validatePublishedTrainSchedule({
      stationPinyinByName: { 北京: {} },
      'CR:1': { id: 'CR:1', name: '1', network: 'CR', stops: [{ stationId: 'CR:北京', station: '北京' }] },
    }),
    /缺少有效拼音/,
  );
  assert.throws(
    () => validatePublishedTrainSchedule({ 'TR:1': { id: 'TR:1', name: '1', network: 'TR', stops: [{ station: '臺北' }] } }),
    /缺少 stationId/,
  );
});

test('withTrainScheduleMetadata writes train schedule dates without dropping trains', () => {
  const schedule = withTrainScheduleMetadata({
    K1: {
      stops: [
        { station: '甲站', arrive: '08:00', leave: '08:01' },
      ],
    },
    metadata: {
      source: 'fixture',
    },
  }, '2026-07-08');

  assert.equal(schedule.K1!.stops[0]!.station, '甲站');
  assert.deepEqual(schedule.metadata, {
    source: 'fixture',
    dataFetchDate: '2026-07-08',
    trainScheduleDate: '2026-07-08',
  });
});

test('withTrainScheduleMetadata retains a downloaded train date when no override is supplied', () => {
  const schedule = withTrainScheduleMetadata({
    metadata: { trainScheduleDate: '2026-10-01', dataFetchDate: '2026-10-01' },
  });
  assert.equal(schedule.metadata.trainScheduleDate, '2026-10-01');
  assert.equal(schedule.metadata.dataFetchDate, '2026-10-01');
});

test('buildPublishedTrainSchedule only writes station pinyin when it is available', () => {
  const trainData = {
    'CR:G1': {
      id: 'CR:G1',
      name: 'G1',
      network: 'CR',
      stops: [{ station: '北京南', stationId: 'CR:北京南' }],
    },
  };
  const withoutPinyin = buildPublishedTrainSchedule(trainData, '2026-09-15');
  const withPinyin = buildPublishedTrainSchedule(trainData, '2026-09-15', {
    北京南: { full: 'beijingnan', initials: 'bjn' },
  });

  assert.equal('stationPinyinByName' in withoutPinyin, false);
  assert.deepEqual(withPinyin.stationPinyinByName, {
    北京南: { full: 'beijingnan', initials: 'bjn' },
  });
});

test('buildDataProcess5Output preserves OSM fetch metadata', () => {
  const output = buildDataProcess5Output({
    metadata: {
      dataFetchDate: '2026-07-08',
    },
    ways: [
      { id: 'w1', tags: { name: '测试线' }, osmWayIds: [100, 200] },
    ],
  }, '2026-07-08');

  assert.deepEqual(output.metadata, {
    dataFetchDate: '2026-07-08',
  });
  assert.equal('id' in output.ways[0]!, false);
  assert.deepEqual(output.ways[0]!.osmWayIds, [100, 200]);
});

test('buildDataManifest exposes metadata before Brotli assets are downloaded', () => {
  const manifest = buildDataManifest(
    { path: 'OSM.hash.json.br', hash: 'osm', size: 1 },
    { metadata: { dataFetchDate: '2026-07-08' } },
    { path: 'trains.hash.json.br', hash: 'trains', size: 2 },
    { metadata: { dataFetchDate: '2026-07-08', trainScheduleDate: '2026-07-08' } },
  );

  assert.deepEqual(manifest.assets['OSM.json']!.metadata, {
    dataFetchDate: '2026-07-08',
  });
  assert.deepEqual(manifest.assets['trains.json']!.metadata, {
    dataFetchDate: '2026-07-08',
    trainScheduleDate: '2026-07-08',
  });
});
