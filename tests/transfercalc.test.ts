/** 换乘搜索、结果排序与已到达状态剪枝。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { transferCalculate } from '../core/transfercalc.ts';
import { createTransferContext, hasTransferPath } from '../core/transfer/indexes.ts';
import type {
  CrossStationTransferItem,
  RoutePathItem,
  StationRecord,
  TrainRecord,
  TrainStop,
  TransferTrainLeg,
  TransferResultItem,
} from '../core/types.ts';

// 换乘结果
type TransferTrainSourceFixture = Parameters<typeof transferCalculate>[0];
type TrainWithoutStationIds = Omit<TrainRecord, 'id' | 'name' | 'stops'> & {
  stops: Array<Omit<TrainStop, 'stationId'>>;
};

const stationId = (name: string): string => `CR:${name}`;

function createTrainMap(entries: Array<[string, TrainWithoutStationIds]>): Map<string, TrainRecord> {
  return new Map(entries.map(([name, train]) => [`CR:${name}`, {
    ...train,
    id: `CR:${name}`,
    name,
    stops: train.stops.map((stop) => ({ ...stop, stationId: stationId(stop.station) })),
  }]));
}

function createStationMap(
  entries: Array<[string, Omit<StationRecord, 'id'>]>,
): Map<string, StationRecord> {
  return new Map(entries.map(([name, station]) => [stationId(name), {
    ...station,
    id: stationId(name),
  }]));
}

test('transfer reachability respects train direction, filters, station groups and optional TR to THSR same-city connections', () => {
  const ids = ['CR:甲', 'CR:乙', 'TR:丙', 'TR:丁', 'THSR:戊', 'THSR:己'];
  const trainsMap = new Map<string, TrainRecord>(['CR', 'TR', 'THSR'].map((network, index) => {
    const id = `${network}:1`;
    return [id, { id, name: '1', network, level: ['DC', 'ZQ', 'THSR'][index]!,
      stops: ids.slice(index * 2, index * 2 + 2).map((stationId, stopIndex) => ({
        stationId, station: stationId.split(':')[1]!, arrive: 480 + stopIndex * 30, leave: 480 + stopIndex * 30,
      })),
    }];
  }));
  const source: TransferTrainSourceFixture = { trainsMap, stationNodes: new Map(),
    stationsById: new Map(ids.map((id, index) => [id, {
      id, name: id.split(':')[1]!, cityName: index === 3 || index === 4 ? '同城' : `城市${index}`, pos: [index * 1000, 0],
    }])),
  };
  const reachable = (from: string[], to: string[], allowCrossStationTransfers = true, filter = {}) => {
    const context = createTransferContext(source, filter, { allowCrossStationTransfers });
    return hasTransferPath(context, from.map((id) => context.stationIndexById.get(id)!), to.map((id) => context.stationIndexById.get(id)!));
  };
  assert.equal(reachable(['CR:甲'], ['TR:丁']), false);
  assert.equal(reachable(['CR:乙'], ['CR:甲']), false);
  assert.equal(reachable(['TR:丙'], ['THSR:己']), true);
  assert.equal(reachable(['TR:丙'], ['THSR:己'], false), false);
  assert.equal(reachable(['TR:丙'], ['THSR:己'], true, { THSR: { active: false } }), false);
  assert.equal(reachable(['CR:甲', 'TR:丙'], ['THSR:己']), true);
  assert.equal(reachable(['CR:甲'], ['TR:丁', 'CR:乙']), true);
  assert.equal(reachable(['TR:丁'], ['THSR:戊']), true, 'walking-only same-city journeys remain reachable');
  assert.equal(reachable(['TR:丙'], ['THSR:己']), true, 'filter and switch changes must not retain stale connectivity');
  const results = transferCalculate(source, {}, 'TR:丙', 'THSR:己', 480, 15, 3, 'station');
  assert.ok(results.some((result) => result.trains.map((train) => train.trainId).join(',') === 'TR:1,THSR:1'));
});

test('disconnected transfer queries skip detailed train-route processing and keep reachable queries intact', () => {
  let routeReads = 0;
  const source: TransferTrainSourceFixture = {
    trainsMap: createTrainMap([['T1', { network: 'CR', level: 'PS', prefix: 'T',
      stops: [{ station: '甲', arrive: 480, leave: 480 }, { station: '乙', arrive: 510, leave: 510 }],
      route: { dists: [1], get paths(): RoutePathItem[][] { routeReads++; return [[[101, 2], [102, 2]]]; } },
    }]]),
    stationNodes: new Map([[101, stationId('甲')], [102, stationId('乙')]]),
    stationsById: createStationMap([
      ['甲', { name: '甲', pos: [0, 0] }], ['乙', { name: '乙', pos: [1000, 0] }], ['丙', { name: '丙', pos: [1000000, 0] }],
    ]),
  };
  assert.deepEqual(transferCalculate(source, {}, stationId('甲'), stationId('丙'), 480), []);
  assert.equal(routeReads, 0);
  assert.equal(transferCalculate(source, {}, stationId('甲'), stationId('乙'), 480).length, 1);
  assert.ok(routeReads > 0);
});

test('transferCalculate supports no route deduplication alongside city and station grouping', () => {
  const trainsMap = createTrainMap(['T1', 'T2', 'T3'].map((name, index) => [name, {
    network: 'CR',
    level: 'PS',
    prefix: 'T',
    stops: [
      { station: '甲站', arrive: 480 + index * 10, leave: 480 + index * 10 },
      { station: '乙站', arrive: 540 + index * 10, leave: 540 + index * 10 },
    ],
    route: { paths: [[[101, 2], [index === 2 ? 202 : 201, 2], [102, 2]]], dists: [100] },
  }]));
  const trainSource: TransferTrainSourceFixture = {
    trainsMap,
    stationNodes: new Map([
      [101, stationId('甲站')],
      [102, stationId('乙站')],
      [201, stationId('丙北')],
      [202, stationId('丙南')],
    ]),
    stationsById: createStationMap([
      ['甲站', { name: '甲站', cityName: '甲市', pos: [0, 0] }],
      ['乙站', { name: '乙站', cityName: '乙市', pos: [1000, 0] }],
      ['丙北', { name: '丙北', cityName: '丙市', pos: [500, 0] }],
      ['丙南', { name: '丙南', cityName: '丙市', pos: [500, 100] }],
    ]),
  };
  const calculate = (mode: Parameters<typeof transferCalculate>[7], width = 3) => transferCalculate(
    trainSource, {}, stationId('甲站'), stationId('乙站'), 470, 15, width, mode,
  );
  const cityResult = calculate('city');
  const stationResult = calculate('station');
  const noDedupResult = calculate('none');

  assert.deepEqual(cityResult.map((item) => item.trains[0]?.trainName), ['T1']);
  assert.deepEqual(stationResult.map((item) => item.trains[0]?.trainName), ['T1', 'T3']);
  assert.deepEqual(noDedupResult.map((item) => item.trains[0]?.trainName), ['T1', 'T2', 'T3']);
  assert.equal(noDedupResult[0]?.routeId, noDedupResult[1]?.routeId);
  assert.deepEqual(calculate('none', 2).map((item) => item.arrive), [540, 550]);
  noDedupResult.forEach((item) => {
    item.trains.forEach((leg) => {
      assert.equal(leg.train, trainsMap.get(leg.trainId));
    });
  });
});

test('transferCalculate retains different feeder trains joining the same connecting train without route deduplication', () => {
  const trainSource: TransferTrainSourceFixture = {
    trainsMap: createTrainMap([
      ['T1', {
        network: 'CR', level: 'PS', prefix: 'T',
        stops: [
          { station: '甲站', arrive: 480, leave: 480 },
          { station: '乙站', arrive: 540, leave: 540 },
        ],
        route: { paths: [], dists: [100] },
      }],
      ['T2', {
        network: 'CR', level: 'PS', prefix: 'T',
        stops: [
          { station: '甲站', arrive: 490, leave: 490 },
          { station: '乙站', arrive: 550, leave: 550 },
        ],
        route: { paths: [], dists: [100] },
      }],
      ['T3', {
        network: 'CR', level: 'PS', prefix: 'T',
        stops: [
          { station: '乙站', arrive: 570, leave: 570 },
          { station: '丙站', arrive: 630, leave: 630 },
        ],
        route: { paths: [], dists: [100] },
      }],
    ]),
    stationNodes: new Map(),
    stationsById: createStationMap([
      ['甲站', { name: '甲站', pos: [0, 0] }],
      ['乙站', { name: '乙站', pos: [1000, 0] }],
      ['丙站', { name: '丙站', pos: [2000, 0] }],
    ]),
  };
  const result = transferCalculate(
    trainSource, {}, stationId('甲站'), stationId('丙站'), 470, 15, 2, 'none',
  );

  assert.deepEqual(result.map((item) => item.trains.map((leg) => leg.trainName)), [
    ['T1', 'T3'],
    ['T2', 'T3'],
  ]);
  assert.deepEqual(result.map((item) => item.arrive), [630, 630]);
});

test('transferCalculate keeps target-station width buckets ordered by arrival time', () => {
  const trainSource: TransferTrainSourceFixture = {
    trainsMap: createTrainMap([
      ['T1', {
        network: 'CR',
        level: 'PS',
        prefix: 'T',
        stops: [
          { station: '甲站', arrive: 8 * 60, leave: 8 * 60 },
          { station: '乙站', arrive: 9 * 60, leave: 9 * 60 },
        ],
        route: {
          paths: [
            [[101, 2], [102, 2]],
          ],
          dists: [100],
        },
      }],
      ['T2', {
        network: 'CR',
        level: 'PS',
        prefix: 'T',
        stops: [
          { station: '乙站', arrive: 9 * 60 + 15, leave: 9 * 60 + 15 },
          { station: '丙站', arrive: 10 * 60, leave: 10 * 60 },
        ],
        route: { paths: [], dists: [100] },
      }],
      ['T3', {
        network: 'CR',
        level: 'PS',
        prefix: 'T',
        stops: [
          { station: '甲站', arrive: 8 * 60 + 30, leave: 8 * 60 + 30 },
          { station: '丙站', arrive: 11 * 60, leave: 11 * 60 },
        ],
        route: { paths: [], dists: [200] },
      }],
    ]),
    stationNodes: new Map(),
    stationsById: createStationMap([
      ['甲站', { name: '甲站', pos: [0, 0] }],
      ['乙站', { name: '乙站', pos: [1000, 0] }],
      ['丙站', { name: '丙站', pos: [2000, 0] }],
    ]),
  };
  const trainFilter = {
    CR: { active: true },
    TR: { active: true },
    THSR: { active: true },
    G: { active: true },
    D: { active: true },
    C: { active: true },
    S: { active: true },
    Z: { active: true },
    T: { active: true },
    K: { active: true },
    O: { active: true },
    DC: { active: true },
    DJ: { active: true },
    PS: { active: true },
  };

  const result = transferCalculate(
    trainSource,
    trainFilter,
    'CR:甲站',
    'CR:丙站',
    7 * 60 + 50,
    15,
    1,
  );

  assert.equal(result.length, 1);
  assert.equal(result[0]!.arrive, 10 * 60);
  assert.deepEqual(
    result[0]!.trains.map((train: TransferTrainLeg) => train.trainId),
    ['CR:T1', 'CR:T2'],
  );
});

test('transferCalculate snapshots train buckets on arrive before later board events mutate them', () => {
  const trainSource: TransferTrainSourceFixture = {
    trainsMap: createTrainMap([
      ['T0', {
        network: 'CR',
        level: 'PS',
        prefix: 'T',
        stops: [
          { station: '始发站', arrive: 7 * 60, leave: 7 * 60 },
          { station: '甲站', arrive: 7 * 60 + 40, leave: 7 * 60 + 40 },
        ],
        route: { paths: [], dists: [100] },
      }],
      ['T1', {
        network: 'CR',
        level: 'PS',
        prefix: 'T',
        stops: [
          { station: '甲站', arrive: 8 * 60, leave: 8 * 60 },
          { station: '丙站', arrive: 8 * 60 + 30, leave: 8 * 60 + 30 },
          { station: '丁站', arrive: 8 * 60 + 35, leave: 8 * 60 + 35 },
          { station: '戊站', arrive: 9 * 60, leave: 9 * 60 },
        ],
        route: { paths: [], dists: [50, 5, 60] },
      }],
    ]),
    stationNodes: new Map(),
    stationsById: createStationMap([
      ['始发站', { name: '始发站', cityName: '甲市', pos: [0, 0] }],
      ['甲站', { name: '甲站', cityName: '乙市', pos: [1000, 0] }],
      ['丙站', { name: '丙站', cityName: '丙市', pos: [2000, 0] }],
      ['丁站', { name: '丁站', cityName: '甲市', pos: [0, 2500] }],
      ['戊站', { name: '戊站', cityName: '丁市', pos: [3000, 0] }],
    ]),
  };
  const trainFilter = {
    CR: { active: true },
    TR: { active: true },
    THSR: { active: true },
    G: { active: true },
    D: { active: true },
    C: { active: true },
    S: { active: true },
    Z: { active: true },
    T: { active: true },
    K: { active: true },
    O: { active: true },
    DC: { active: true },
    DJ: { active: true },
    PS: { active: true },
  };

  const result = transferCalculate(
    trainSource,
    trainFilter,
    'CR:始发站',
    'CR:丙站',
    7 * 60,
    15,
    1,
  );

  assert.equal(result.length, 1);
  assert.equal(result[0]!.arrive, 8 * 60 + 30);
  assert.deepEqual(
    result[0]!.trains.map((train: TransferTrainLeg) => train.trainId),
    ['CR:T0', 'CR:T1'],
  );
});

test('transferCalculate prunes alight detours dominated by staying on train and cross-station transfer later', () => {
  const trainSource: TransferTrainSourceFixture = {
    trainsMap: createTrainMap([
      ['T1', {
        network: 'CR',
        level: 'PS',
        prefix: 'T',
        stops: [
          { station: '甲站', arrive: 8 * 60, leave: 8 * 60 },
          { station: '乙北', arrive: 8 * 60 + 30, leave: 8 * 60 + 30 },
          { station: '丙站', arrive: 9 * 60, leave: 9 * 60 },
        ],
        route: {
          paths: [
            [[101, 2], [102, 2], [103, 2]],
            [[103, 2], [104, 2], [105, 2]],
          ],
          dists: [100, 100],
        },
      }],
      ['T2', {
        network: 'CR',
        level: 'PS',
        prefix: 'T',
        stops: [
          { station: '乙南', arrive: 8 * 60 + 50, leave: 8 * 60 + 50 },
          { station: '丁站', arrive: 10 * 60, leave: 10 * 60 },
        ],
        route: {
          paths: [
            [[201, 2], [202, 2], [203, 2]],
          ],
          dists: [100],
        },
      }],
      ['T3', {
        network: 'CR',
        level: 'PS',
        prefix: 'T',
        stops: [
          { station: '甲站', arrive: 8 * 60 + 10, leave: 8 * 60 + 10 },
          { station: '丁站', arrive: 10 * 60 + 30, leave: 10 * 60 + 30 },
        ],
        route: {
          paths: [
            [[301, 2], [302, 2], [303, 2]],
          ],
          dists: [100],
        },
      }],
    ]),
    stationNodes: new Map([
      [101, 'R1-A'],
      [102, 'R1-B'],
      [103, 'R1-C'],
      [104, 'R1-D'],
      [105, 'R1-E'],
      [201, 'R2-A'],
      [202, 'R2-B'],
      [203, 'R2-C'],
      [301, 'R3-A'],
      [302, 'R3-B'],
      [303, 'R3-C'],
    ]),
    stationsById: createStationMap([
      ['甲站', { name: '甲站', cityName: '甲市', pos: [0, 0] }],
      ['乙北', { name: '乙北', cityName: '乙市', pos: [1000, 0] }],
      ['乙南', { name: '乙南', cityName: '乙市', pos: [1500, 0] }],
      ['丙站', { name: '丙站', cityName: '丙市', pos: [2000, 0] }],
      ['丁站', { name: '丁站', cityName: '丙市', pos: [2500, 0] }],
    ]),
  };
  const trainFilter = {
    CR: { active: true },
    TR: { active: true },
    THSR: { active: true },
    G: { active: true },
    D: { active: true },
    C: { active: true },
    S: { active: true },
    Z: { active: true },
    T: { active: true },
    K: { active: true },
    O: { active: true },
    DC: { active: true },
    DJ: { active: true },
    PS: { active: true },
  };

  const result = transferCalculate(
    trainSource,
    trainFilter,
    'CR:甲站',
    'CR:丁站',
    7 * 60 + 50,
    5,
    2,
  );

  assert.equal(result.length, 2);
  assert.equal(result[0]!.arrive, 9 * 60 + 6);
  assert.deepEqual(
    result[0]!.trains.map((train: TransferTrainLeg) => train.trainId),
    ['CR:T1'],
  );
  assert.deepEqual(
    result[0]!.crossStationTransfers?.map((transfer: CrossStationTransferItem) => [transfer.from, transfer.to]),
    [['丙站', '丁站']],
  );
  assert.equal(result[1]!.arrive, 10 * 60 + 30);
  assert.deepEqual(
    result[1]!.trains.map((train: TransferTrainLeg) => train.trainId),
    ['CR:T3'],
  );
});

test('transferCalculate treats target-station states as terminal and does not expand away from target', () => {
  const trainSource: TransferTrainSourceFixture = {
    trainsMap: createTrainMap([
      ['T1', {
        network: 'CR',
        level: 'PS',
        prefix: 'T',
        stops: [
          { station: '甲站', arrive: 8 * 60, leave: 8 * 60 },
          { station: '乙站', arrive: 9 * 60, leave: 9 * 60 },
        ],
        route: { paths: [], dists: [100] },
      }],
      ['T2', {
        network: 'CR',
        level: 'PS',
        prefix: 'T',
        stops: [
          { station: '乙站', arrive: 9 * 60 + 20, leave: 9 * 60 + 20 },
          { station: '丙站', arrive: 10 * 60, leave: 10 * 60 },
          { station: '乙站', arrive: 10 * 60 + 40, leave: 10 * 60 + 40 },
        ],
        route: {
          paths: [
            [[201, 2], [202, 2]],
            [[202, 2], [203, 2]],
          ],
          dists: [100, 100],
        },
      }],
      ['T3', {
        network: 'CR',
        level: 'PS',
        prefix: 'T',
        stops: [
          { station: '甲站', arrive: 8 * 60 + 10, leave: 8 * 60 + 10 },
          { station: '乙站', arrive: 11 * 60 + 30, leave: 11 * 60 + 30 },
        ],
        route: {
          paths: [
            [[301, 2], [302, 2]],
          ],
          dists: [100],
        },
      }],
    ]),
    stationNodes: new Map([
      [101, 'R1-A'],
      [102, 'R1-B'],
      [201, 'R2-A'],
      [202, 'R2-B'],
      [203, 'R2-C'],
      [301, 'R3-A'],
      [302, 'R3-B'],
    ]),
    stationsById: createStationMap([
      ['甲站', { name: '甲站', pos: [0, 0] }],
      ['乙站', { name: '乙站', pos: [1000, 0] }],
      ['丙站', { name: '丙站', pos: [2000, 0] }],
    ]),
  };
  const trainFilter = {
    CR: { active: true },
    TR: { active: true },
    THSR: { active: true },
    G: { active: true },
    D: { active: true },
    C: { active: true },
    S: { active: true },
    Z: { active: true },
    T: { active: true },
    K: { active: true },
    O: { active: true },
    DC: { active: true },
    DJ: { active: true },
    PS: { active: true },
  };

  const result = transferCalculate(
    trainSource,
    trainFilter,
    'CR:甲站',
    'CR:乙站',
    7 * 60 + 50,
    15,
    2,
  );

  assert.equal(result.length, 2);
  assert.equal(result[0]!.arrive, 9 * 60);
  assert.deepEqual(
    result[0]!.trains.map((train: TransferTrainLeg) => train.trainId),
    ['CR:T1'],
  );
  assert.equal(result[1]!.arrive, 11 * 60 + 30);
  assert.deepEqual(
    result[1]!.trains.map((train: TransferTrainLeg) => train.trainId),
    ['CR:T3'],
  );
});

// 续乘剪枝
test('transferCalculate records reached stations in continuationBounds and prunes later revisits', () => {
  const trainSource: TransferTrainSourceFixture = {
    trainsMap: createTrainMap([
      ['T1', {
        network: 'CR',
        level: 'PS',
        prefix: 'T',
        stops: [
          { station: '甲站', arrive: 8 * 60, leave: 8 * 60 },
          { station: '乙站', arrive: 9 * 60, leave: 9 * 60 },
        ],
        route: {
          paths: [
            [[101, 2], [102, 2], [103, 2]],
          ],
          dists: [100],
        },
      }],
      ['T2', {
        network: 'CR',
        level: 'PS',
        prefix: 'T',
        stops: [
          { station: '乙站', arrive: 9 * 60 + 20, leave: 9 * 60 + 20 },
          { station: '丙站', arrive: 10 * 60, leave: 10 * 60 },
          { station: '乙站', arrive: 10 * 60 + 40, leave: 10 * 60 + 40 },
        ],
        route: {
          paths: [
            [[201, 2], [202, 2], [203, 2]],
            [[203, 2], [204, 2], [205, 2]],
          ],
          dists: [100, 100],
        },
      }],
      ['T3', {
        network: 'CR',
        level: 'PS',
        prefix: 'T',
        stops: [
          { station: '乙站', arrive: 11 * 60, leave: 11 * 60 },
          { station: '丁站', arrive: 11 * 60 + 30, leave: 11 * 60 + 30 },
        ],
        route: {
          paths: [
            [[301, 2], [302, 2], [303, 2]],
          ],
          dists: [100],
        },
      }],
      ['T4', {
        network: 'CR',
        level: 'PS',
        prefix: 'T',
        stops: [
          { station: '甲站', arrive: 8 * 60 + 10, leave: 8 * 60 + 10 },
          { station: '丁站', arrive: 12 * 60 + 30, leave: 12 * 60 + 30 },
        ],
        route: {
          paths: [
            [[401, 2], [402, 2], [403, 2]],
          ],
          dists: [100],
        },
      }],
    ]),
    stationNodes: new Map([
      [101, 'L1-A'],
      [102, 'L1-B'],
      [103, 'L1-C'],
      [201, 'L2-A'],
      [202, 'L2-B'],
      [203, 'L2-C'],
      [204, 'L2-D'],
      [205, 'L2-E'],
      [301, 'L3-A'],
      [302, 'L3-B'],
      [303, 'L3-C'],
      [401, 'L4-A'],
      [402, 'L4-B'],
      [403, 'L4-C'],
    ]),
    stationsById: createStationMap([
      ['甲站', { name: '甲站', pos: [0, 0] }],
      ['乙站', { name: '乙站', pos: [1000, 0] }],
      ['丙站', { name: '丙站', pos: [2000, 0] }],
      ['丁站', { name: '丁站', pos: [3000, 0] }],
    ]),
  };
  const trainFilter = {
    CR: { active: true },
    TR: { active: true },
    THSR: { active: true },
    G: { active: true },
    D: { active: true },
    C: { active: true },
    S: { active: true },
    Z: { active: true },
    T: { active: true },
    K: { active: true },
    O: { active: true },
    DC: { active: true },
    DJ: { active: true },
    PS: { active: true },
  };

  const result = transferCalculate(
    trainSource,
    trainFilter,
    'CR:甲站',
    'CR:丁站',
    7 * 60 + 50,
    15,
    2,
  );

  assert.equal(result.length, 2);
  assert.deepEqual(
    result[0]!.trains.map((train: TransferTrainLeg) => train.trainId),
    ['CR:T1', 'CR:T3'],
  );
  assert.equal(result[0]!.arrive, 11 * 60 + 30);
  assert.deepEqual(
    result[1]!.trains.map((train: TransferTrainLeg) => train.trainId),
    ['CR:T4'],
  );
  assert.equal(result[1]!.arrive, 12 * 60 + 30);
});

test('transferCalculate prunes train rides that pass through a previously reached station', () => {
  const trainSource: TransferTrainSourceFixture = {
    trainsMap: createTrainMap([
      ['T1', {
        network: 'CR',
        level: 'PS',
        prefix: 'T',
        stops: [
          { station: '始发站', arrive: 8 * 60, leave: 8 * 60 },
          { station: '甲站', arrive: 8 * 60 + 20, leave: 8 * 60 + 20 },
          { station: '乙站', arrive: 8 * 60 + 40, leave: 8 * 60 + 40 },
        ],
        route: {
          paths: [
            [[101, 2], [102, 2], [103, 2]],
            [[103, 2], [104, 2], [105, 2]],
          ],
          dists: [100, 100],
        },
      }],
      ['T2', {
        network: 'CR',
        level: 'PS',
        prefix: 'T',
        stops: [
          { station: '乙站', arrive: 8 * 60 + 55, leave: 8 * 60 + 55 },
          { station: '甲站', arrive: 9 * 60 + 15, leave: 9 * 60 + 15 },
          { station: '终点站', arrive: 9 * 60 + 35, leave: 9 * 60 + 35 },
        ],
        route: {
          paths: [
            [[201, 2], [202, 2], [203, 2]],
            [[203, 2], [204, 2], [205, 2]],
          ],
          dists: [100, 100],
        },
      }],
      ['T3', {
        network: 'CR',
        level: 'PS',
        prefix: 'T',
        stops: [
          { station: '始发站', arrive: 8 * 60 + 5, leave: 8 * 60 + 5 },
          { station: '终点站', arrive: 10 * 60, leave: 10 * 60 },
        ],
        route: {
          paths: [
            [[301, 2], [302, 2], [303, 2]],
          ],
          dists: [100],
        },
      }],
      ['T4', {
        network: 'CR',
        level: 'PS',
        prefix: 'T',
        stops: [
          { station: '始发站', arrive: 8 * 60 + 10, leave: 8 * 60 + 10 },
          { station: '终点站', arrive: 10 * 60 + 10, leave: 10 * 60 + 10 },
        ],
        route: {
          paths: [
            [[401, 2], [402, 2], [403, 2]],
          ],
          dists: [100],
        },
      }],
    ]),
    stationNodes: new Map([
      [101, 'R1-A'],
      [102, 'R1-B'],
      [103, 'R1-C'],
      [104, 'R1-D'],
      [105, 'R1-E'],
      [201, 'R2-A'],
      [202, 'R2-B'],
      [203, 'R2-C'],
      [204, 'R2-D'],
      [205, 'R2-E'],
      [301, 'R3-A'],
      [302, 'R3-B'],
      [303, 'R3-C'],
      [401, 'R4-A'],
      [402, 'R4-B'],
      [403, 'R4-C'],
    ]),
    stationsById: createStationMap([
      ['始发站', { name: '始发站', pos: [0, 0] }],
      ['甲站', { name: '甲站', pos: [0, 0] }],
      ['乙站', { name: '乙站', pos: [1000, 0] }],
      ['终点站', { name: '终点站', pos: [2000, 0] }],
    ]),
  };
  const trainFilter = {
    CR: { active: true },
    TR: { active: true },
    THSR: { active: true },
    G: { active: true },
    D: { active: true },
    C: { active: true },
    S: { active: true },
    Z: { active: true },
    T: { active: true },
    K: { active: true },
    O: { active: true },
    DC: { active: true },
    DJ: { active: true },
    PS: { active: true },
  };

  const result = transferCalculate(
    trainSource,
    trainFilter,
    'CR:始发站',
    'CR:终点站',
    7 * 60 + 50,
    15,
    3,
  );

  assert.ok(
    result.some((item: TransferResultItem) => item.trains.map((train: TransferTrainLeg) => train.trainId).join(',') === 'CR:T3'),
  );
  assert.ok(
    !result.some((item: TransferResultItem) =>
      item.trains.length === 2 &&
      item.trains[0]!.trainId === 'CR:T1' &&
      item.trains[0]!.to === '乙站' &&
      item.trains[1]!.trainId === 'CR:T2'
    ),
  );
});
