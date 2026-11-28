import test from 'node:test';
import assert from 'node:assert/strict';
import { buildTrainDataChunks, applyTrainDataChunk, compactTemporaryRailgoGeometry } from '../src/data/browser/trainDataChunks.ts';
import { processTrainDataInWorker } from '../src/data/browser/trainDataWorker.ts';

test('worker compacts reference coordinates losslessly and leaves absent or invalid geometry unchanged', () => {
  const coordinates = [[-0, 200.125], [20037509, -20037509], [300, 400]];
  const geometry = { projection: 'EPSG:3857', coordinates };
  const invalid = [null, { projection: 'GCJ-02', coordinates },
    { projection: 'EPSG:3857', coordinates: [[1, 2]] },
    { projection: 'EPSG:3857', coordinates: [[1, 2], [NaN, 3]] },
    { projection: 'EPSG:3857', coordinates: [[1, 2], [20037510, 3]] }];
  const invalidBefore = structuredClone(invalid);
  const root = { 'CR:G1': { __temporaryRailgoGeometry: geometry }, 'CR:G2': { name: 'G2' },
    ...Object.fromEntries(invalid.map((value, index) => [`invalid${index}`, { __temporaryRailgoGeometry: value }])) };
  compactTemporaryRailgoGeometry(root);
  assert.deepEqual(geometry, { projection: 'EPSG:3857', coordinateEncoding: 'flat-xy-v1', coordinates: coordinates.flat() });
  assert.deepEqual(invalid, invalidBefore);
  assert.deepEqual(root['CR:G2'], { name: 'G2' });
  const packed = geometry.coordinates;
  compactTemporaryRailgoGeometry(root);
  assert.strictEqual(geometry.coordinates, packed, '已平铺的坐标无需重复处理');
  const reconstructed: Record<string, unknown> = {};
  for (const chunk of buildTrainDataChunks(root)) applyTrainDataChunk(reconstructed, structuredClone(chunk));
  assert.deepEqual(reconstructed, root);
});

test('worker chunks reconstruct dictionary data, empty indexes and special record keys without prototype writes', () => {
  const root = JSON.parse('{"__proto__":{"kept":true},"metadata":{"version":1}}') as Record<string, unknown>;
  root.routeSegments = Array.from({ length: 500 }, (_, index) => [Array.from({ length: 1000 }, () => index), index]);
  root.stationPinyinByName = {};
  for (let index = 0; index < 200; index++) root[`CR:G${index}`] = { name: `G${index}`, stops: [] };
  const reconstructed: Record<string, unknown> = {};
  const chunks = [...buildTrainDataChunks(root)];
  assert.ok(chunks.length > 10);
  for (const chunk of chunks) {
    const values = chunk.type === 'array' ? chunk.values : chunk.entries;
    if (chunk.type === 'entries') assert.ok(values.length <= 64);
    assert.ok(JSON.stringify(values).length * 2 <= 128 * 1024);
    applyTrainDataChunk(reconstructed, chunk);
  }
  assert.deepEqual(reconstructed, root);
  assert.equal(Object.getPrototypeOf(reconstructed), Object.prototype);
});

class FakeWorker {
  static current: FakeWorker;
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: ((event: ErrorEvent) => void) | null = null;
  onmessageerror: (() => void) | null = null;
  sent: unknown[] = [];
  terminated = false;
  constructor() { FakeWorker.current = this; }
  postMessage(value: unknown): void { this.sent.push(value); }
  terminate(): void { this.terminated = true; }
  emit(value: unknown): void { this.onmessage?.({ data: value } as MessageEvent); }
}

test('worker waits for parsing acknowledgement and reconstructs chunks before completing', async () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'Worker');
  Object.defineProperty(globalThis, 'Worker', { configurable: true, value: FakeWorker });
  let releaseParsing!: () => void;
  const parsing = new Promise<void>(resolve => { releaseParsing = resolve; });
  try {
    const promise = processTrainDataInWorker(new Uint8Array([1]), 'trains.json.br', () => parsing);
    const worker = FakeWorker.current;
    worker.emit({ type: 'ready' });
    worker.emit({ type: 'phase' });
    await Promise.resolve();
    assert.equal(worker.sent.length, 1, '解析进度处理完成之前不能确认下一批');
    releaseParsing();
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.deepEqual(worker.sent[1], { type: 'ack' });
    worker.emit({ type: 'chunk', chunk: { type: 'entries', entries: [['CR:G1', { name: 'G1' }]] } });
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.deepEqual(worker.sent[2], { type: 'ack' });
    worker.emit({ type: 'complete' });
    assert.deepEqual(await promise, { 'CR:G1': { name: 'G1' } });
    assert.equal(worker.terminated, true);
  } finally {
    if (original) Object.defineProperty(globalThis, 'Worker', original); else Reflect.deleteProperty(globalThis, 'Worker');
  }
});

test('worker cancellation terminates processing and ignores late chunks; constructor errors allow fallback', async () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'Worker');
  Object.defineProperty(globalThis, 'Worker', { configurable: true, value: FakeWorker });
  try {
    const controller = new AbortController();
    const promise = processTrainDataInWorker(new Uint8Array([1, 2]), 'trains.json.br', async () => undefined, controller.signal);
    const worker = FakeWorker.current;
    worker.emit({ type: 'ready' });
    assert.equal(worker.sent.length, 1);
    const reason = new Error('cancel background');
    controller.abort(reason);
    await assert.rejects(promise, error => error === reason);
    worker.emit({ type: 'chunk', chunk: { type: 'entries', entries: [['late', {}]] } });
    worker.emit({ type: 'complete' });
    await Promise.resolve();
    assert.equal(worker.terminated, true);
    assert.equal(worker.sent.length, 1);
    Object.defineProperty(globalThis, 'Worker', { configurable: true, value: class { constructor() { throw new Error('CSP'); } } });
    assert.equal(await processTrainDataInWorker(new Uint8Array([1]), 'trains.json.br', async () => undefined), undefined);
  } finally {
    if (original) Object.defineProperty(globalThis, 'Worker', original); else Reflect.deleteProperty(globalThis, 'Worker');
  }
});
