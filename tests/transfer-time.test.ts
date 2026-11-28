/** FVT/LVT 的班次边界、跨日、接驳和全天曲线；不依赖 Top-K 换乘候选。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createCoreFromOsmData, replaceTrainsAsync, getStationFirstVisitTime, getStationLastVisitTime,
  minimalTransferTime, minimalTransferTimeAsync } from '../core/index.ts';
import type { CoreRuntime, TransferTimeRequest } from '../core/index.ts';
import { buildArrivalTimeChartPoints, findArrivalTime } from '../src/features/transfer/arrivalTimeChart.ts';

type Stop = [station: string, arrive: number, leave?: number];
async function fixture(trains: Stop[][], cities: Record<string, string> = {}): Promise<CoreRuntime> {
  const names = [...new Set(trains.flatMap(train => train.map(stop => stop[0])).concat(Object.keys(cities)))];
  const core = createCoreFromOsmData({ ways: [], stations: Object.fromEntries(names.map((name, index) => [`CR:${name}`, {
    id: `CR:${name}`, name, pos: [index * 1000, 0], ...(cities[name] ? { cityName: cities[name] } : {}),
  }])) });
  await replaceTrainsAsync(core, Object.fromEntries(trains.map((stops, index) => [`CR:G${index + 1}`, {
    id: `CR:G${index + 1}`, name: `G${index + 1}`, network: 'CR',
    stops: stops.map(([station, arrive, leave = arrive]) => ({ stationId: `CR:${station}`, station, arrive, leave })),
  }])));
  return core;
}
const request: TransferTimeRequest = { filter: {}, fromStationIds: 'CR:A', toStationIds: 'CR:C', allowCrossStationTransfers: false };

test('FVT and LVT preserve the last boardable minute without adding origin or destination buffers', async () => {
  const core = await fixture([[['A', 480], ['C', 540]]]);
  const first = getStationFirstVisitTime(core, { ...request, startTimeMinutes: 480, minimumTransferMinutes: 180 });
  assert.equal(first.get('CR:C'), 540);
  assert.equal(first.get('CR:A'), Infinity, 'a train-free origin state is not an arrival journey');
  const last = getStationLastVisitTime(core, { ...request, minimumTransferMinutes: 180 }, first);
  assert.equal(last.get('CR:A'), 480);
  assert.equal('set' in first, false);
  assert.equal('set' in last, false);
  assert.equal(getStationFirstVisitTime(core, { ...request, startTimeMinutes: 481 }).get('CR:C'), 1980);
  assert.deepEqual(minimalTransferTime(core, request), [
    { departL: 0, departR: 480, arrive: 540 }, { departL: 481, departR: 1439, arrive: 1980 },
  ]);
});

test('whole-day windows use exact transfer buffers, through-train dwell and overnight arrivals', async () => {
  const core = await fixture([
    [['A', 480], ['B', 510]], [['B', 525], ['C', 600]],
    [['A', 600], ['C', 660]], [['A', 1430], ['C', 1490]],
  ]);
  assert.deepEqual(minimalTransferTime(core, request), [
    { departL: 0, departR: 480, arrive: 600 }, { departL: 481, departR: 600, arrive: 660 },
    { departL: 601, departR: 1430, arrive: 1490 }, { departL: 1431, departR: 1439, arrive: 2040 },
  ]);
  assert.deepEqual(minimalTransferTime(core, { ...request, minimumTransferMinutes: 16 }), [
    { departL: 0, departR: 600, arrive: 660 }, { departL: 601, departR: 1430, arrive: 1490 },
    { departL: 1431, departR: 1439, arrive: 2100 },
  ]);
  const through = await fixture([[['A', 480], ['B', 510, 540], ['C', 600]]]);
  assert.equal(getStationFirstVisitTime(through, { ...request, startTimeMinutes: 480, minimumTransferMinutes: 180 }).get('CR:C'), 600);
  const late = await fixture([[['A', 1439], ['C', 1499]]]);
  assert.deepEqual(minimalTransferTime(late, request), [{ departL: 0, departR: 1439, arrive: 1499 }]);
});

test('station groups choose the earliest target and latest eligible source without merging identities', async () => {
  const core = await fixture([[['A', 480], ['C', 540]], [['B', 500], ['D', 550]]]);
  const groups = { ...request, fromStationIds: ['CR:A', 'CR:B'], toStationIds: ['CR:C', 'CR:D'] };
  assert.deepEqual(minimalTransferTime(core, groups), [
    { departL: 0, departR: 480, arrive: 540 }, { departL: 481, departR: 500, arrive: 550 },
    { departL: 501, departR: 1439, arrive: 1980 },
  ]);
});

test('walking access, egress and cross-station connections respect the switch and require a train ride', async () => {
  const access = await fixture([[['B', 480], ['C', 540]]], { A: '城', B: '城' });
  const settings = { ...request, allowCrossStationTransfers: true, crossStationSpeedKmh: 60 };
  assert.equal(minimalTransferTime(access, settings)[0]!.departR, 478, '2000m access takes two minutes');
  assert.deepEqual(minimalTransferTime(access, request), []);
  const egress = await fixture([[['A', 480], ['B', 540]]], { B: '城', C: '城' });
  assert.equal(minimalTransferTime(egress, settings)[0]!.arrive, 556);
  const cross = await fixture([[['A', 480], ['B', 510]], [['D', 526], ['C', 600]]], { B: '城', D: '城' });
  // B 与 D 在 fixture 中相距 1000 米，510 + 15 分钟中转 + 1 分钟接驳正好赶车。
  assert.equal(minimalTransferTime(cross, settings)[0]!.arrive, 600);
  assert.equal(minimalTransferTime(cross, { ...settings, minimumTransferMinutes: 16 })[0]!.arrive, 2040);
  const footOnly = await fixture([], { A: '城', C: '城' });
  assert.deepEqual(minimalTransferTime(footOnly, settings), []);
});

test('filters, missing stations, cancellation, progress and immutable snapshots stay isolated', async () => {
  const core = await fixture([[['A', 480], ['C', 540]]]);
  const snapshot = core.trains;
  assert.deepEqual(minimalTransferTime(core, { ...request, filter: { G: { active: false } } }), []);
  assert.deepEqual(minimalTransferTime(core, { ...request, fromStationIds: 'CR:unknown' }), []);
  const progress: number[] = [];
  let yields = 0;
  const asyncResult = await minimalTransferTimeAsync(core, request, { onProgress: value => progress.push(value), yieldControl: async () => { yields++; } });
  assert.deepEqual(asyncResult, minimalTransferTime(core, request));
  assert.ok(yields > 0);
  assert.equal(progress[0], 0);
  assert.equal(progress.at(-1), 1);
  assert.ok(progress.every((value, index) => index === 0 || value >= progress[index - 1]!));
  assert.equal(Reflect.set(asyncResult[0]!, 'arrive', 1), false);
  const cancelled = new Error('cancelled');
  let stop = false;
  await assert.rejects(minimalTransferTimeAsync(core, request, {
    yieldControl: async () => { stop = true; }, checkCancelled: () => { if (stop) throw cancelled; },
  }), error => error === cancelled);
  assert.strictEqual(core.trains, snapshot);
  assert.deepEqual(minimalTransferTime(core, request), asyncResult);
  for (const invalid of [{ minimumTransferMinutes: -1 }, { crossStationSpeedKmh: 0 }, { crossStationSpeedKmh: Infinity }]) {
    assert.throws(() => minimalTransferTime(core, { ...request, ...invalid }), RangeError);
  }
});

/** 独立的按发车事件扫描基准，直接保留列车实例上的乘车状态，不使用 FVT/LVT。 */
function scanArrival(core: CoreRuntime, departure: number, transfer: number): number {
  const connections = [...core.trains!.trainsMap.values()].flatMap(train => [0, 1, 2, 3].flatMap(day =>
    train.stops.slice(1).map((to, index) => ({
      instance: `${train.id}:${day}`, from: train.stops[index]!.stationId, to: to.stationId,
      leave: train.stops[index]!.leave + day * 1440, arrive: to.arrive + day * 1440,
    })))).sort((left, right) => left.leave - right.leave);
  const ready = new Map([['CR:A', departure]]);
  const boarded = new Set<string>();
  let arrival = Infinity;
  for (const connection of connections) {
    if ((ready.get(connection.from) ?? Infinity) > connection.leave && !boarded.has(connection.instance)) continue;
    boarded.add(connection.instance);
    ready.set(connection.to, Math.min(ready.get(connection.to) ?? Infinity, connection.arrive + transfer));
    if (connection.to === 'CR:C') arrival = Math.min(arrival, connection.arrive);
  }
  return arrival;
}

/** 独立连接扫描：保留各乘车段数的可赶车时刻，按实际发车顺序更新车上最小段数。 */
function scanFewestRides(core: CoreRuntime, departure: number, deadline: number, transfer: number): number {
  const connections = [...core.trains!.trainsMap.values()].flatMap(train => [0, 1, 2, 3].flatMap(day =>
    train.stops.slice(1).map((to, index) => ({
      instance: `${train.id}:${day}`, from: train.stops[index]!.stationId, to: to.stationId,
      leave: train.stops[index]!.leave + day * 1440, arrive: to.arrive + day * 1440,
    })))).sort((left, right) => left.leave - right.leave);
  const ready = new Map([['CR:A', new Map([[0, departure]])]]);
  const onboard = new Map<string, number>();
  let fewest = Infinity;
  for (const connection of connections) {
    if (connection.arrive > deadline) continue;
    let rides = onboard.get(connection.instance) ?? Infinity;
    for (const [count, time] of ready.get(connection.from) ?? []) if (time <= connection.leave) rides = Math.min(rides, count + 1);
    if (!Number.isFinite(rides)) continue;
    onboard.set(connection.instance, rides);
    const times = ready.get(connection.to) ?? new Map<number, number>();
    times.set(rides, Math.min(times.get(rides) ?? Infinity, connection.arrive + transfer));
    ready.set(connection.to, times);
    if (connection.to === 'CR:C') fewest = Math.min(fewest, rides);
  }
  return fewest;
}

test('journeys minimize transfers after fixing earliest arrival and latest departure, including later intermediate arrivals and train-instance scans', async () => {
  const cases: Array<{ trains: Stop[][]; ids: string[] }> = [
    { trains: [[['A', 500], ['X', 510]], [['X', 525], ['B', 540]], [['A', 500], ['B', 550]], [['B', 565], ['C', 600]]], ids: ['CR:G3', 'CR:G4'] },
    { trains: [[['A', 500], ['P', 510]], [['P', 525], ['X', 540]], [['A', 500], ['B', 555]], [['X', 555], ['B', 570], ['C', 600]]], ids: ['CR:G3', 'CR:G4'] },
    { trains: [[['A', 480], ['C', 600]], [['A', 500], ['B', 530]], [['B', 545], ['C', 600]]], ids: ['CR:G2', 'CR:G3'] },
    { trains: [[['A', 500], ['B', 530]], [['B', 545], ['C', 600]], [['A', 500], ['C', 620]]], ids: ['CR:G1', 'CR:G2'] },
  ];
  for (const { trains, ids } of cases) {
    const core = await fixture(trains);
    const ranges = await minimalTransferTimeAsync(core, request, { includeJourneys: true });
    assert.deepEqual(ranges.map(({ journey: _journey, ...range }) => range), minimalTransferTime(core, request));
    for (const range of ranges) {
      const first = getStationFirstVisitTime(core, { ...request, startTimeMinutes: range.departL });
      const latest = getStationLastVisitTime(core, request, first).get('CR:A')!;
      const journey = range.journey!, rides = journey.filter(leg => leg.kind === 'train');
      assert.equal(journey[0]!.leave, latest, '少换乘不能牺牲最晚出发');
      assert.equal(journey.at(-1)!.arrive, range.arrive, '少换乘不能牺牲最早到达');
      assert.equal(rides.length, scanFewestRides(core, latest, range.arrive, 15));
      assert.deepEqual(rides.map(leg => leg.trainId), ids);
    }
  }
});

test('latest-departure priority survives the midnight chart cutoff even when an earlier direct train needs fewer transfers', async () => {
  const core = await fixture([[['A', 0], ['C', 110]], [['A', 10], ['B', 40]], [['B', 55], ['C', 110]]]);
  const ranges = await minimalTransferTimeAsync(core, request, { includeJourneys: true });
  const last = ranges.at(-1)!;
  assert.equal(last.departR, 1439);
  assert.equal(last.arrive, 1550);
  assert.equal(last.journey![0]!.leave, 1450, '窗口截到23:59，方案仍应选择次日00:10的最晚出发');
  assert.deepEqual(last.journey!.map(leg => leg.trainId), ['CR:G2', 'CR:G3']);
});

test('all 1440 departure minutes agree with an independent connection scan including competing paths', async () => {
  const core = await fixture([
    [['A', 0], ['B', 40, 60], ['C', 120]], [['A', 480], ['B', 525]],
    [['B', 540], ['D', 590], ['C', 630]], [['A', 560], ['C', 650]],
    [['A', 1100], ['D', 1140], ['C', 1190]], [['A', 1430], ['C', 1520]],
  ]);
  const ranges = minimalTransferTime(core, request);
  assert.equal(ranges[0]!.departL, 0);
  assert.equal(ranges.at(-1)!.departR, 1439);
  for (let minute = 0; minute < 1440; minute++) assert.equal(findArrivalTime(ranges, minute), scanArrival(core, minute, 15), `departure ${minute}`);
  for (let index = 1; index < ranges.length; index++) {
    assert.equal(ranges[index]!.departL, ranges[index - 1]!.departR + 1);
    assert.ok(ranges[index]!.arrive > ranges[index - 1]!.arrive);
  }
});

test('overlapping train-instance scans preserve earlier boarding stops, repeated stations and daily instances', async () => {
  const grouped = await fixture([[['A', 100], ['B', 200], ['C', 300]]]);
  const groups = { ...request, fromStationIds: ['CR:B', 'CR:A'], toStationIds: 'CR:B' };
  assert.equal(getStationFirstVisitTime(grouped, { ...groups, startTimeMinutes: 0 }).get('CR:B'), 200);
  assert.equal(minimalTransferTime(grouped, groups)[0]!.departR, 100);
  const loop = await fixture([[['A', 0], ['B', 40], ['A', 80], ['D', 100], ['C', 150]]]);
  const ranges = await minimalTransferTimeAsync(loop, request, { includeJourneys: true });
  assert.deepEqual(ranges.map(({ journey: _journey, ...range }) => range), [
    { departL: 0, departR: 80, arrive: 150 }, { departL: 81, departR: 1439, arrive: 1590 },
  ]);
  for (let minute = 0; minute < 1440; minute++) assert.equal(findArrivalTime(ranges, minute), scanArrival(loop, minute, 15));
  assert.equal(ranges[0]!.journey![0]!.leave, 80);
});

test('chart geometry contains only slope-minus-one segments and upward vertical jumps at the exact cutoff', async () => {
  const core = await fixture([[['A', 0], ['C', 60]], [['A', 480], ['C', 540]]]);
  const ranges = minimalTransferTime(core, request);
  assert.equal(findArrivalTime(ranges, 0), 60);
  assert.equal(findArrivalTime(ranges, 1), 540);
  assert.equal(findArrivalTime(ranges, 480), 540);
  assert.equal(findArrivalTime(ranges, 481), 1500);
  const points = buildArrivalTimeChartPoints(ranges);
  assert.deepEqual(points.slice(0, 3), [
    { departure: 0, duration: 60 }, { departure: 0, duration: 540 }, { departure: 480, duration: 60 },
  ]);
  for (let index = 1; index < points.length; index++) {
    const dx = points[index]!.departure - points[index - 1]!.departure;
    const dy = points[index]!.duration - points[index - 1]!.duration;
    assert.ok(dx === 0 ? dy > 0 : dx > 0 && dy === -dx, `invalid chart segment ${dx}, ${dy}`);
  }
  assert.deepEqual(buildArrivalTimeChartPoints([]), []);
  assert.equal(findArrivalTime([], 0), null);
});

test('optional FVT journeys stay valid throughout each departure window, including buffers and cross-station access', async () => {
  const cases = [
    { core: await fixture([[['A', 480], ['B', 510]], [['B', 525], ['C', 600]], [['A', 1430], ['C', 1490]]]), options: request },
    { core: await fixture([[['B', 480], ['C', 540]]], { A: '城', B: '城' }), options: { ...request, allowCrossStationTransfers: true, crossStationSpeedKmh: 60 } },
    { core: await fixture([[['A', 480], ['B', 510]], [['D', 526], ['C', 600]]], { B: '城', D: '城' }), options: { ...request, allowCrossStationTransfers: true, crossStationSpeedKmh: 60 } },
  ];
  for (const { core, options } of cases) {
    const ranges = await minimalTransferTimeAsync(core, options, { includeJourneys: true });
    assert.deepEqual(ranges.map(({ journey: _journey, ...range }) => range), minimalTransferTime(core, options));
    for (const range of ranges) {
      const legs = range.journey!;
      assert.ok(legs.length && legs.some(leg => leg.kind === 'train'));
      assert.equal(legs[0]!.fromStationId, 'CR:A');
      assert.ok(legs[0]!.leave >= range.departR, '该方案能覆盖窗口内每个出发分钟');
      assert.equal(legs.at(-1)!.toStationId, 'CR:C');
      assert.equal(legs.at(-1)!.arrive, range.arrive);
      for (let index = 1; index < legs.length; index++) {
        assert.equal(legs[index]!.fromStationId, legs[index - 1]!.toStationId);
        assert.ok(legs[index]!.leave >= legs[index - 1]!.arrive + (legs[index - 1]!.kind === 'train' ? 15 : 0));
      }
      assert.equal(Reflect.set(legs[0]!, 'leave', -1), false);
    }
  }
  assert.deepEqual((await minimalTransferTimeAsync(cases[1]!.core, cases[1]!.options, { includeJourneys: true }))[0]!.journey!.map(leg => leg.kind), ['cross', 'train']);
  assert.deepEqual((await minimalTransferTimeAsync(cases[2]!.core, cases[2]!.options, { includeJourneys: true }))[0]!.journey!.map(leg => leg.kind), ['train', 'cross', 'train']);
});
