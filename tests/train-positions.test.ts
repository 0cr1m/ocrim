import test from 'node:test';
import assert from 'node:assert/strict';
import { createCoreFromOsmData, replaceTrainsAsync } from '../core/index.ts';
import { getTrainPositions } from '../core/trains.ts';
import { owned } from '../core/internal/runtime.ts';

/**
 * 功能：建立一条直线和跨午夜车次，验证时钟归一化与运行位置。
 * 输入：无。输出：独立 rail/trains core。
 * 副作用：无；每次构造独立数据，图坐标和时刻表不依赖系统时间。
 */
async function createPositionCore() {
  const runtime = createCoreFromOsmData({
    ways: [{
      tags: { name: '测试线' }, len: 1, endpos: [[0, 0], [1, 180]],
      ways: [{ nodes: [0, 0, 10000, 0] }],
    }],
    stations: {
      'CR:甲': { id: 'CR:甲', name: '甲', pos: [0, 0], nodes: [0] },
      'CR:乙': { id: 'CR:乙', name: '乙', pos: [1000, 0], nodes: [1] },
    },
  });
  await replaceTrainsAsync(runtime, {
    'CR:G1': {
      id: 'CR:G1', name: 'G1', network: 'CR',
      stops: [
        { stationId: 'CR:甲', station: '甲', arrive: '23:55', leave: '23:55' },
        { stationId: 'CR:乙', station: '乙', arrive: '00:05', leave: '00:05' },
      ],
      route: { paths: [[[0, 2], [0, 0], [1, 2]]], dists: [1] },
    },
  });
  const core = owned(runtime).core;
  // 位置算法的故障注入需要可写记录；正式异步装配后只在测试夹具中克隆。
  for (const [id, train] of core.trains!.trainsMap) {
    core.trains!.trainsMap.set(id, structuredClone(train));
  }
  return core;
}

test('train positions preserve midnight and normalize large positive and negative day offsets', async () => {
  const core = await createPositionCore();
  const midnight = getTrainPositions(core, 'CR:G1', 0);
  assert.equal(midnight.length, 1);
  assert.equal(midnight[0]?.x, 500);
  assert.equal(midnight[0]?.status, 'r');
  assert.equal(midnight[0]?.date, 1);
  for (const days of [-1e10, -2, -1, 1, 2, 1e10]) {
    assert.deepEqual(getTrainPositions(core, 'CR:G1', days * 1440), midnight);
  }
  const extended = await createPositionCore();
  const train = extended.trains?.trainsMap.get('CR:G1');
  assert.ok(train?.stops[1]);
  train.stops[1].arrive = train.stops[1].leave = 3 * 1440;
  const expected = getTrainPositions(extended, 'CR:G1', Number.MAX_VALUE % 1440);
  assert.ok(expected.length > 0, '极大时刻对照必须落在实际运行区间');
  assert.deepEqual(getTrainPositions(extended, 'CR:G1', Number.MAX_VALUE), expected);
});

test('train positions reject non-finite clocks and invalid trip bounds without looping', async () => {
  const core = await createPositionCore();
  for (const value of [NaN, Infinity, -Infinity]) {
    assert.deepEqual(getTrainPositions(core, 'CR:G1', value), []);
  }
  const train = core.trains?.trainsMap.get('CR:G1');
  assert.ok(train?.stops[0]);
  train.stops[0].arrive = Infinity;
  assert.deepEqual(getTrainPositions(core, 'CR:G1', 0), []);
});

test('inactive trains skip path caches and preserve five-minute station windows across midnight', async () => {
  const core = await createPositionCore();
  const train = core.trains?.trainsMap.get('CR:G1');
  assert.ok(train);
  for (const time of [720, 1429, 1451, 1429 - 1440, 1451 + 1440]) {
    assert.deepEqual(getTrainPositions(core, 'CR:G1', time), []);
    assert.equal(core.caches.trainRouteCache.has(train), false);
  }

  const departureWindow = getTrainPositions(core, 'CR:G1', 1430);
  assert.equal(departureWindow.length, 1);
  assert.equal(departureWindow[0]?.status, 's');
  assert.equal(departureWindow[0]?.x, 0);
  assert.equal(core.caches.trainRouteCache.has(train), true);
  const arrivalWindow = getTrainPositions(core, 'CR:G1', 1450);
  assert.equal(arrivalWindow.length, 1);
  assert.equal(arrivalWindow[0]?.status, 's');
  assert.equal(arrivalWindow[0]?.x, 1000);
  assert.deepEqual(getTrainPositions(core, 'CR:G1', 10), arrivalWindow);
});

test('train positions keep existing timeline bounds after a cached schedule is edited', async () => {
  const core = await createPositionCore();
  const midnight = getTrainPositions(core, 'CR:G1', 0);
  const train = core.trains?.trainsMap.get('CR:G1');
  assert.ok(train?.stops[0] && train.stops[1]);
  train.stops[0].arrive = Infinity;
  train.stops[1].leave = Infinity;
  assert.deepEqual(getTrainPositions(core, 'CR:G1', 0), midnight);
});
