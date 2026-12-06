/** 发布数据诊断和站名拼音补全。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createCoreRuntime } from '../core/runtime.ts';
import {
  collectRouteDiagnostics,
  formatRouteDiagnostics,
  runSelfCheck1,
  type RouteDiagnostics,
} from '../preprocess/validation/self-check1.ts';
import type { RoutePathItem, TrainRecord } from '../core/types.ts';
import {
  classifyStationPairTrainNumbers,
  collectStationPairTrainNumbers,
  findFirstNextStationId,
  runSelfCheck3,
} from '../preprocess/validation/self-check3.ts';
import { runSelfCheck2 } from '../preprocess/validation/self-check2.ts';
import { generateStationPinyinAliases, supplementStationPinyinMap } from '../preprocess/pipeline/data-process-5.ts';
import { runValidation } from '../preprocess/validation/run.ts';
import { createCoreFromOsmData } from '../core/index.ts';

test('combined validation loads one runtime and shares it across all checks in order', async () => {
  const core = createCoreFromOsmData({ ways: [], stations: {} });
  let loads = 0;
  const calls: number[] = [];
  await runValidation(async () => { loads++; return core; }, [
    (received) => { assert.strictEqual(received, core); calls.push(1); },
    async (received) => { assert.strictEqual(received, core); calls.push(2); },
    (received) => { assert.strictEqual(received, core); calls.push(3); },
  ]);
  assert.equal(loads, 1);
  assert.deepEqual(calls, [1, 2, 3]);
});

test('combined validation propagates loading and check errors without running later checks', async () => {
  const core = createCoreFromOsmData({ ways: [], stations: {} });
  let calls = 0;
  const failure = new Error('fixture failure');
  await assert.rejects(runValidation(async () => { throw failure; }, [() => { calls++; }]), failure);
  assert.equal(calls, 0);
  await assert.rejects(runValidation(async () => core, [
    () => { calls++; throw failure; },
    () => { calls++; },
  ]), failure);
  assert.equal(calls, 1);
});

test('combined default checks preserve individual diagnostics and leave the runtime unchanged', async (t) => {
  const core = diagnosticFixture();
  const original = structuredClone(core.rail.data);
  const originalTrains = structuredClone(core.trains);
  const messages: unknown[][] = [];
  t.mock.method(console, 'log', (...args: unknown[]) => { messages.push(['log', ...args]); });
  t.mock.method(console, 'warn', (...args: unknown[]) => { messages.push(['warn', ...args]); });
  runSelfCheck1(core);
  runSelfCheck2(core);
  runSelfCheck3(core);
  const expected = messages.slice();
  messages.length = 0;
  await runValidation(async () => core);
  assert.deepEqual(messages, expected);
  assert.deepEqual(core.rail.data, original);
  assert.deepEqual(core.trains, originalTrains);
});

// 路径诊断
/** 创建可控制速度和换向标记的诊断输入，不执行寻路或文件读取。 */
function diagnosticFixture(trainCount = 1) {
  const core = createCoreRuntime({
    data: { ways: [], stations: {} },
    nodesArray: [[0, 0], [1000, 0], [2000, 0]],
    waysMap: new Map(),
    stationsById: new Map([
      ['CR:甲', { id: 'CR:甲', name: '甲', pos: [0, 0], nodes: [0] }],
      ['CR:乙', { id: 'CR:乙', name: '乙', pos: [1000, 0], nodes: [1] }],
      ['CR:丙', { id: 'CR:丙', name: '丙', pos: [2000, 0], nodes: [2] }],
    ]),
  });
  core.trains = { trainsMap: new Map(), trainIdsByName: new Map() };
  for (let index = 1; index <= trainCount; index += 1) {
    const id = `CR:G${index}`;
    core.trains.trainsMap.set(id, {
      id, name: `G${index}`, network: 'CR', validationMaxSpeedKmh: 350,
      stops: [
        { station: '甲', stationId: 'CR:甲', arrive: 0, leave: 0 },
        { station: '乙', stationId: 'CR:乙', arrive: 5, leave: 5 },
      ],
      route: { paths: [[[0, 3], [10, 0], [2, 3], [1, 3], [0, 3]]], dists: [50] },
    });
  }
  return core;
}

test('route diagnostics preserve inputs and exclude endpoint reversal markers', () => {
  const core = diagnosticFixture();
  const before = structuredClone({ rail: core.rail, trains: core.trains });
  const diagnostics = collectRouteDiagnostics(core);
  assert.deepEqual(diagnostics.nonStopReversalWarningList, ['乙', '丙'].sort((a, b) => a.localeCompare(b)).map((name) => ['CR:G1', name]));
  assert.deepEqual(diagnostics.shortDwellReversalWarningList, []);
  assert.deepEqual(diagnostics.speedWarningList, [['CR:G1', 600, '甲 -> 乙']]);
  assert.deepEqual({ rail: core.rail, trains: core.trains }, before);
  assert.deepEqual(collectRouteDiagnostics(core), diagnostics);
});

test('route diagnostics report short scheduled reversals by stop occurrence, including ten minutes across midnight', () => {
  const core = diagnosticFixture();
  const train = core.trains!.trainsMap.get('CR:G1')!;
  train.stops = [
    { station: '甲', stationId: 'CR:甲', arrive: 0, leave: 0 },
    { station: '乙', stationId: 'CR:乙', arrive: 1437, leave: 1447 },
    { station: '丙', stationId: 'CR:丙', arrive: 1470, leave: 1470 },
    { station: '乙', stationId: 'CR:乙', arrive: 1490, leave: 1500.5 },
    { station: '丙', stationId: 'CR:丙', arrive: 1520, leave: 1525 },
    { station: '甲', stationId: 'CR:甲', arrive: 1540, leave: 1540 },
  ];
  train.route = {
    paths: [
      [[0, 3], [10, 0], [2, 3], [11, 0], [1, 2]],
      [[1, 3], [10, 0], [2, 2]],
      [[2, 3], [10, 0], [1, 2]],
      [[1, 3], [10, 0], [2, 2]],
      [[2, 2], [10, 0], [0, 3]],
    ],
    dists: [10, 10, 10, 10, 10],
  };
  const diagnostics = collectRouteDiagnostics(core);
  const expected = [
    ['CR:G1', '乙', '10 min'],
    ['CR:G1', '丙', '0 min'],
  ].sort((a, b) => a[1]!.localeCompare(b[1]!));
  assert.deepEqual(diagnostics.nonStopReversalWarningList, [['CR:G1', '丙']]);
  assert.deepEqual(diagnostics.shortDwellReversalWarningList, expected);
  const output = formatRouteDiagnostics(diagnostics);
  assert.match(output, /非停站换向告警 1 项；短停站换向告警 2 项/);
  assert.match(output, /nonStopReversalWarningList:.*丙/);
  assert.match(output, /shortDwellReversalWarningList:[\s\S]*10 min/);

  // 同样恰好 10 分钟，两个带秒时刻以浮点分钟相减会略大于 10。
  train.stops[1]!.arrive = 362 / 60;
  train.stops[1]!.leave = 962 / 60;
  assert.deepEqual(collectRouteDiagnostics(core).shortDwellReversalWarningList, expected);

  train.stops[1]!.leave = 961 / 60;
  const shortDwell = collectRouteDiagnostics(core).shortDwellReversalWarningList;
  assert.equal(shortDwell.find(([, station]) => station === '乙')?.[2], '9.98 min');
});

test('route diagnostics show every warning beyond the default console array limit', () => {
  const diagnostics = collectRouteDiagnostics(diagnosticFixture(125));
  const output = formatRouteDiagnostics(diagnostics);
  assert.match(output, /非停站换向告警 250 项；短停站换向告警 0 项；速度告警 125 项，涉及 125 个车次/);
  assert.equal([...output.split('speedWarningList:')[1]!.matchAll(/CR:G\d+/g)].length, 125);
  assert.ok(output.includes('CR:G125'));
  assert.equal(output.includes('more items'), false);
});

test('route diagnostics retain warning-only semantics, exact speed boundaries, and Infinity details', () => {
  const core = diagnosticFixture();
  const train = core.trains!.trainsMap.get('CR:G1')!;
  train.stops[1]!.arrive = 60;
  train.route!.dists[0] = 350;
  assert.deepEqual(collectRouteDiagnostics(core).speedWarningList, []);
  train.stops[1]!.arrive = 0;
  assert.equal(collectRouteDiagnostics(core).speedWarningList[0]?.[1], Infinity);
  const diagnostics: RouteDiagnostics = {
    nonStopReversalWarningList: [],
    shortDwellReversalWarningList: [],
    speedWarningList: [['CR:G1', Infinity, '甲 -> 乙']],
  };
  assert.match(formatRouteDiagnostics(diagnostics), /Infinity/);
  delete train.route;
  assert.deepEqual(collectRouteDiagnostics(core), {
    nonStopReversalWarningList: [], shortDwellReversalWarningList: [], speedWarningList: [],
  });
  core.trains = null;
  assert.throws(() => collectRouteDiagnostics(core), /requires trains runtime/);
});

// 站间车次诊断
function createTrain(name: string, paths: RoutePathItem[][]): TrainRecord {
  return {
    id: `CR:${name}`,
    name,
    network: 'CR',
    stops: [
      { station: '甲', stationId: 'CR:甲', arrive: 0, leave: 0 },
      { station: '丙', stationId: 'CR:丙', arrive: 10, leave: 10 },
    ],
    route: { paths, dists: [10] },
  };
}

test('findFirstNextStationId skips ways and duplicate nodes from the stop station', () => {
  const stationNodes = new Map([
    [1, 'CR:甲'],
    [2, 'CR:甲'],
    [3, 'CR:乙'],
  ]);

  assert.equal(findFirstNextStationId([
    [1, 2],
    [10, 0],
    [2, 2],
    [11, 1],
    [3, 2],
  ], 'CR:甲', stationNodes), 'CR:乙');
});

test('collectStationPairTrainNumbers groups directed pairs and deduplicates train numbers', () => {
  const stationNodes = new Map([
    [1, 'CR:甲'],
    [2, 'CR:乙'],
    [3, 'CR:丙'],
  ]);
  const paths: RoutePathItem[][] = [[[1, 2], [10, 0], [2, 2], [11, 0], [3, 2]]];
  const trainsMap = new Map<string, TrainRecord>([
    ['CR:K1-a', createTrain('K1', paths)],
    ['CR:K1-b', createTrain('K1', paths)],
    ['CR:K2', createTrain('K2', paths)],
  ]);

  assert.deepEqual(collectStationPairTrainNumbers(trainsMap, stationNodes), [{
    fromStationId: 'CR:甲',
    toStationId: 'CR:乙',
    trainNumbers: ['K1', 'K2'],
  }]);
});

test('classifyStationPairTrainNumbers excludes slash names and supports letter suffixes', () => {
  const basePair = { fromStationId: 'CR:甲', toStationId: 'CR:乙' };

  assert.equal(classifyStationPairTrainNumbers({
    ...basePair,
    trainNumbers: ['K1', 'G1052B', 'K3/K4'],
  }).parity, 'mixed');
  assert.equal(classifyStationPairTrainNumbers({
    ...basePair,
    trainNumbers: ['K1', 'K3', 'K2/K4'],
  }).parity, 'all-odd');
  assert.equal(classifyStationPairTrainNumbers({
    ...basePair,
    trainNumbers: ['K2', 'G1052B', 'K1/K2'],
  }).parity, 'all-even');
  assert.equal(classifyStationPairTrainNumbers({
    ...basePair,
    trainNumbers: ['K1/K2', 'K3/K4'],
  }).parity, 'all-slash');
});

test('classifyStationPairTrainNumbers rejects a non-slash train number without digits', () => {
  assert.throws(() => classifyStationPairTrainNumbers({
    fromStationId: 'CR:甲',
    toStationId: 'CR:乙',
    trainNumbers: ['TEST'],
  }), /has no digit/);
});

// 拼音补全
test('generateStationPinyinAliases supports traditional station names', () => {
  assert.deepEqual(generateStationPinyinAliases('臺北'), {
    full: 'taibei',
    initials: 'tb',
  });
  assert.deepEqual(generateStationPinyinAliases('左營'), {
    full: 'zuoying',
    initials: 'zy',
  });
});

test('supplementStationPinyinMap fills only missing fields for actual train stations', () => {
  const sourceMap = {
    北京南: { full: 'sourcebeijingnan', initials: 'bjn' },
    臺北: { initials: 'custom' },
    未使用站: { full: 'weishiyongzhan' },
  };
  const result = supplementStationPinyinMap({
    metadata: { trainScheduleDate: '2026-09-15' },
    'CR:G1': {
      stops: [{ station: '北京南' }],
    },
    'TR:1': {
      stops: [{ station: '臺北' }, { station: '板橋' }],
    },
    'THSR:101': {
      stops: [{ station: '左營' }],
    },
  }, sourceMap);

  assert.equal(result.generatedStationCount, 3);
  assert.deepEqual(result.stationPinyinByName, {
    北京南: { full: 'sourcebeijingnan', initials: 'bjn' },
    臺北: { full: 'taibei', initials: 'custom' },
    未使用站: { full: 'weishiyongzhan' },
    板橋: { full: 'banqiao', initials: 'bq' },
    左營: { full: 'zuoying', initials: 'zy' },
  });
  assert.deepEqual(sourceMap, {
    北京南: { full: 'sourcebeijingnan', initials: 'bjn' },
    臺北: { initials: 'custom' },
    未使用站: { full: 'weishiyongzhan' },
  });
});

test('supplementStationPinyinMap ignores malformed stops and unrecognizable names', () => {
  const result = supplementStationPinyinMap({
    'TR:1': {
      stops: [{ station: '   ' }, { station: '123' }, null],
    },
    invalid: null,
  }, {});

  assert.equal(result.generatedStationCount, 0);
  assert.deepEqual(result.stationPinyinByName, {});
});
