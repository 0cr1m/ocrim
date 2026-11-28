import test from 'node:test';
import assert from 'node:assert/strict';
import { Worker } from 'node:worker_threads';
import { once } from 'node:events';
import { createCoreRuntime } from '../core/runtime.ts';
import { findShortestPath } from '../core/route.ts';
import {
  createRouteWorkerInitPayload as makeWorkerPayload,
  buildTaskQueue as makeTaskQueue,
  buildRoutedTrainSchedule,
  formatProcessingLine,
  startWorkers as runWorkers,
} from '../preprocess/pipeline/data-process-4.ts';
import type { WorkerRuntimeRef } from '../preprocess/pipeline/data-process-4.ts';
import type { TrainScheduleMap } from '../preprocess/contracts.ts';

import { createFixtureCore as ownCore } from './helpers/core.ts';
import type { CoreRuntime } from '../core/runtime.ts';
/** 故障注入发生在测试输入；跨公共边界前创建独立、只读的核心。 */
function ownedFixture(core: CoreRuntime) { return ownCore({ ...core.rail, trains: core.trains }); }
function createRouteWorkerInitPayload(core: CoreRuntime) { return makeWorkerPayload(ownedFixture(core)); }
function buildTaskQueue(core: CoreRuntime) { return makeTaskQueue(ownedFixture(core)); }
function startWorkers(...args: Parameters<typeof runWorkers>) {
  return runWorkers(args[0], args[1], args[2], ownCore({ ...args[3].rail, trains: args[3].trains }), ...args.slice(4) as [number?, Parameters<typeof runWorkers>[5]?]);
}

function createRouteStageFixture() {
  const core = createCoreRuntime({
    data: { ways: [], stations: {} },
    nodesArray: [[0, 0], [1000, 0]],
    stationsById: new Map([
      ['CR:甲', { id: 'CR:甲', name: '甲', pos: [0, 0] as [number, number], nodes: [0] }],
      ['CR:乙', { id: 'CR:乙', name: '乙', pos: [1000, 0] as [number, number], nodes: [1] }],
    ]),
    waysMap: new Map([[10, {
      len: 1,
      tags: { name: '测试线' },
      endpos: [[0, 0], [1, 180]] as Array<[number, number]>,
      ways: [{ tag: 'N' as const, nodes: [[0, 0], [1000, 0]] as Array<[number, number]> }],
    }]]),
  });
  core.trains = {
    trainsMap: new Map([['CR:G1', {
      id: 'CR:G1', name: 'G1', network: 'CR',
      stops: [
        { station: '甲', stationId: 'CR:甲', arrive: 0, leave: 0 },
        { station: '乙', stationId: 'CR:乙', arrive: 10, leave: 10 },
      ],
    }]]),
    trainIdsByName: new Map(),
  };
  const runtimeRef: WorkerRuntimeRef = {
    current: {
      activeWorkers: 1,
      taskId: 0,
      taskQueue: ['CR:G1'],
      result: {},
      failed: {},
      processing: [''],
    },
  };
  return { core, runtimeRef };
}

test('data-process-4 progress reserves wider fields for namespaced train IDs', () => {
  const line = formatProcessingLine(['CR:G1234', 'CR:5/S8508', '']);

  assert.equal(line.length, 36);
  assert.equal(line.slice(0, 12).trimEnd(), 'CR:G1234');
  assert.equal(line.slice(12, 24).trimEnd(), 'CR:5');
  assert.equal(line.slice(24), ' '.repeat(12));
});

test('data-process-4 removes trains without a calculated route and preserves successful routes', () => {
  const trains: TrainScheduleMap = {
    'CR:G1': {
      id: 'CR:G1',
      name: 'G1',
      network: 'CR',
      stops: [],
    },
    'CR:G2': {
      id: 'CR:G2',
      name: 'G2',
      network: 'CR',
      stops: [],
    },
    'CR:G3': {
      id: 'CR:G3',
      name: 'G3',
      network: 'CR',
      stops: [],
    },
  };
  const route = { paths: [], dists: [] };

  const output = buildRoutedTrainSchedule(trains, {
    'CR:G1': route,
    'CR:G2': route,
  });
  assert.deepEqual(Object.keys(output), ['CR:G1', 'CR:G2']);
  assert.equal(output['CR:G1']?.route, route);
  assert.equal(trains['CR:G2']?.route, undefined);
  assert.ok(Object.hasOwn(trains, 'CR:G3'));
});

test('data-process-4 skips a train whose stop has no rail graph nodes', () => {
  const { core } = createRouteStageFixture();
  core.rail.stationsById.get('CR:乙')!.nodes = [];
  const queue = buildTaskQueue(core);
  assert.deepEqual(queue.taskQueue, []);
  assert.match(queue.failed['CR:G1']!, /has no rail graph nodes/);
});

test('data-process-4 rejects disconnected stations before dispatching workers', () => {
  const { core } = createRouteStageFixture();
  core.rail.waysMap.clear();
  const queue = buildTaskQueue(core);
  assert.deepEqual(queue.taskQueue, []);
  assert.match(queue.failed['CR:G1']!, /甲.*乙.*no shared local rail component/);
});

test('data-process-4 connectivity uses the actual mode-specific railway restrictions', () => {
  const { core } = createRouteStageFixture();
  core.rail.waysMap.get(10)!.tags.name = '测试高速线';
  const first = core.trains!.trainsMap.get('CR:G1')!;
  core.trains!.trainsMap.set('CR:G2', { ...first, id: 'CR:G2', name: 'G2', highSpeed: 1 });
  const queue = buildTaskQueue(core);
  assert.deepEqual(queue.taskQueue, ['CR:G2']);
  assert.match(queue.failed['CR:G1']!, /no shared local rail component/);
  assert.equal(queue.failed['CR:G2'], undefined);
});

test('data-process-4 retains a multi-node station when any node remains connected', () => {
  const { core } = createRouteStageFixture();
  core.rail.nodesArray.push([2000, 0]);
  core.rail.stationsById.get('CR:乙')!.nodes = [2, 1];
  const queue = buildTaskQueue(core);
  assert.deepEqual(queue.taskQueue, ['CR:G1']);
  assert.deepEqual(queue.failed, {});
});

test('path search returns immediately when a stop has no graph nodes', () => {
  const core = createCoreRuntime({
    data: { ways: [], stations: {} },
    nodesArray: [[0, 0]],
    stationsById: new Map(),
    stationNodes: new Map(),
    waysMap: new Map(),
  });
  assert.equal(findShortestPath(core, [[0], []], false), null);
});

test('data-process-4 skips a timed-out train and finishes the stage', async () => {
  const { core, runtimeRef } = createRouteStageFixture();
  await startWorkers(
    1,
    createRouteWorkerInitPayload(core),
    runtimeRef,
    core,
    200,
    () => new Worker(
      'const { parentPort } = require("node:worker_threads"); parentPort.on("message", message => { if (message.requestReady) parentPort.postMessage({ type: "ready" }); });',
      { eval: true },
    ),
  );
  assert.match(runtimeRef.current.failed['CR:G1']!, /timed out after 200 ms/);
  assert.equal(runtimeRef.current.result['CR:G1'], undefined);
  assert.equal(runtimeRef.current.activeWorkers, 0);
});

test('data-process-4 replaces a crashed worker and keeps later trains', async () => {
  const { core, runtimeRef } = createRouteStageFixture();
  const firstTrain = core.trains!.trainsMap.get('CR:G1')!;
  core.trains!.trainsMap.set('CR:G2', { ...firstTrain, id: 'CR:G2', name: 'G2' });
  runtimeRef.current.taskQueue.push('CR:G2');
  await startWorkers(
    1,
    createRouteWorkerInitPayload(core),
    runtimeRef,
    core,
    1000,
    () => new Worker(
      'const { parentPort } = require("node:worker_threads"); parentPort.on("message", message => { if (message.requestReady) parentPort.postMessage({ type: "ready" }); else if (message.trainId === "CR:G1") throw new Error("route crashed"); else parentPort.postMessage({ trainId: message.trainId, result: { err: null, shortestPaths: { paths: [], dists: [] } } }); });',
      { eval: true },
    ),
  );
  assert.match(runtimeRef.current.failed['CR:G1']!, /route crashed/);
  assert.ok(runtimeRef.current.result['CR:G2']);
  assert.deepEqual(Object.keys(buildRoutedTrainSchedule({
    'CR:G1': { id: 'CR:G1', name: 'G1', network: 'CR', stops: [] },
    'CR:G2': { id: 'CR:G2', name: 'G2', network: 'CR', stops: [] },
  }, runtimeRef.current.result)), ['CR:G2']);
});

test('data-process-4 completes a worker route and skips an unreachable route', async () => {
  const success = createRouteStageFixture();
  await startWorkers(1, createRouteWorkerInitPayload(success.core), success.runtimeRef, success.core, 1000);
  assert.ok(success.runtimeRef.current.result['CR:G1']);

  const failure = createRouteStageFixture();
  failure.core.rail.waysMap.clear();
  await startWorkers(1, createRouteWorkerInitPayload(failure.core), failure.runtimeRef, failure.core, 1000);
  assert.match(failure.runtimeRef.current.failed['CR:G1']!, /甲 -> 乙/);
  assert.equal(failure.runtimeRef.current.result['CR:G1'], undefined);
});

test('data-process-4 fails on worker initialization errors', async () => {
  const { core, runtimeRef } = createRouteStageFixture();
  await assert.rejects(startWorkers(
    1,
    createRouteWorkerInitPayload(core),
    runtimeRef,
    core,
    100,
    () => new Worker(
      'const { parentPort } = require("node:worker_threads"); parentPort.on("message", () => {});',
      { eval: true },
    ),
  ), /initialization timed out/);
});

test('preprocess worker loads TypeScript through the tsx entrypoint', async (t) => {
  const worker = new Worker(new URL('../preprocess/workers/worker-entry.mjs', import.meta.url));

  t.after(async () => {
    await worker.terminate();
  });

  const result = await new Promise<unknown>((resolve, reject) => {
    const timeout = setTimeout(() => {
      reject(new Error('preprocess worker smoke test timed out'));
    }, 5000);

    worker.once('error', (error) => {
      clearTimeout(timeout);
      reject(error);
    });

    worker.once('message', (message: unknown) => {
      clearTimeout(timeout);
      resolve(message);
    });

    worker.once('online', () => {
      worker.postMessage({
        nodesArray: [],
        waysMap: new Map(),
        stationNodes: new Map(),
        adjacencyList: new Map(),
      });
      worker.postMessage({ trainId: 'smoke' });
    });
  });

  assert.deepEqual(result, {
    trainId: 'smoke',
    result: { err: 'invalid worker task payload' },
  });
});

test('lean worker graph preserves forward and reverse routes, distances, and failures', { timeout: 10000 }, async (t) => {
  const core = createCoreRuntime({
    data: { ways: [], stations: {} },
    nodesArray: [[0, 0], [1000, 0], [2000, 0], [3000, 0]],
    stationsById: new Map(),
    stationNodes: new Map([[0, 'CR:甲'], [1, 'CR:乙'], [2, 'CR:丙'], [3, 'CR:丁']]),
    waysMap: new Map([
      [10, { len: 1, tags: { name: '测试线' }, endpos: [[0, 0], [1, 180]], ways: [{ tag: 'N', nodes: [[0, 0], [1000, 0]] }] }],
      [11, { len: 1, tags: { name: '测试线' }, endpos: [[1, 0], [2, 180]], ways: [{ tag: 'N', nodes: [[1000, 0], [2000, 0]] }] }],
    ]),
  });
  const payload = createRouteWorkerInitPayload(core);
  assert.deepEqual([...payload.waysMap], [[10, { len: 1 }], [11, { len: 1 }]]);
  assert.equal(core.rail.waysMap.get(10)?.tags.name, '测试线');

  const worker = new Worker(new URL('../preprocess/workers/worker-entry.mjs', import.meta.url));
  t.after(async () => { await worker.terminate(); });
  worker.postMessage(payload);

  for (const stopCoors of [[[0], [2]], [[2], [0]]]) {
    const expected = findShortestPath(core, stopCoors, false);
    assert.ok(expected);
    assert.deepEqual(expected.dists, [2]);
    const response = once(worker, 'message');
    worker.postMessage({
      trainId: 'CR:test',
      schedule: stopCoors.map(([node], i) => ({
        station: core.rail.stationNodes.get(node!)!.slice(3),
        stationId: core.rail.stationNodes.get(node!)!,
        arrive: i * 10,
        leave: i * 10,
      })),
      stopCoors,
      trainlevel: false,
    });
    const [message] = await response;
    assert.deepEqual(message, { trainId: 'CR:test', result: { err: null, shortestPaths: expected } });
  }

  const response = once(worker, 'message');
  worker.postMessage({
    trainId: 'CR:unreachable',
    schedule: [{ station: '甲', stationId: 'CR:甲', arrive: 0, leave: 0 }, { station: '丁', stationId: 'CR:丁', arrive: 10, leave: 10 }],
    stopCoors: [[0], [3]],
    trainlevel: false,
  });
  assert.deepEqual((await response)[0], { trainId: 'CR:unreachable', result: { err: '甲 -> 丁' } });
});
