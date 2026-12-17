/** 数据传输、解码错误、缓存、取消和启动编排。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { brotliCompressSync, brotliDecompressSync } from 'node:zlib';
import {
  DataAssetLoadError,
  DataManifestLoadError,
  fetchBrotliJson,
  loadDataManifest,
  resolveDataAsset,
  fetchTrainData,
  type BrowserAssetsState,
} from '../src/data/browser/browserAssets.ts';
import { DataLoader } from '../src/data/DataLoader.ts';
import { replaceTrainsAsync, createCoreFromOsmData } from '../core/index.ts';
import { getEventListeners } from 'node:events';
import { awaitWithSignal } from '../src/platform/cancellation.ts';
import { createDataPipelineRuntime } from '../src/map/runtime/dataPipelineRuntime.ts';
import { createDefaultRuntimeConfig } from '../src/map/config/runtimeConfig.ts';
import { type DataSourceOptions, getDataLoadRecovery, type DataSource } from '../src/data/contracts.ts';
import { buildLoadingDataDateLines, formatLoadingDataDate, pickManifestAssetDate, pickMetadataDate } from '../src/data/loadingDates.ts';

// 浏览器数据传输
test('data loader returns independent cores when a dataset is reloaded', async () => {
  let rawData = { ways: [], stations: { 'CR:甲': { id: 'CR:甲', name: '甲', pos: [10, 20], nodes: [] } } };
  const loader = new DataLoader({
    fetchResource: async input => String(input).endsWith('data-manifest.json')
      ? new Response('', { status: 404 }) : new Response(JSON.stringify(rawData)),
    loadDecoder: async () => ({ decompress: bytes => bytes }),
  });
  const firstCore = await loader.loadOSMData();
  assert.equal(firstCore.rail.stationsById.get('CR:甲')?.name, '甲');

  rawData = { ways: [], stations: { 'CR:甲': { id: 'CR:甲', name: '已更新', pos: [30, 40], nodes: [] } } };
  const nextCore = await loader.loadOSMData();
  assert.notEqual(nextCore, firstCore);
  assert.equal(nextCore.rail.stationsById.get('CR:甲')?.name, '已更新');
  assert.equal(firstCore.rail.stationsById.get('CR:甲')?.name, '甲');
});

test('OSM byte loading reports parsing failures and retries without publishing a partial core', async () => {
  let data: unknown = null;
  const loader = new DataLoader({
    fetchResource: async input => String(input).endsWith('data-manifest.json')
      ? new Response('', { status: 404 }) : new Response(JSON.stringify(data)),
    loadDecoder: async () => ({ decompress: bytes => bytes }),
  });
  await assert.rejects(loader.loadOSMData(), error => error instanceof DataAssetLoadError && error.phase === 'parsing');
  data = { ways: [], stations: {} };
  const core = await loader.loadOSMData();
  assert.equal(core.rail.waysMap.size, 0);
  assert.equal(Object.isFrozen(core.rail.data), true);
});

test('OSM byte loading honours cancellation before decoding and publishing the core', async () => {
  const controller = new AbortController();
  const loader = new DataLoader({
    signal: controller.signal,
    fetchResource: async input => String(input).endsWith('data-manifest.json')
      ? new Response('', { status: 404 }) : new Response('{"ways":[],"stations":{}}'),
    loadDecoder: async () => ({ decompress: bytes => bytes }),
    onAssetStatus: status => { if (status.phase === 'parsing') controller.abort(); },
  });
  await assert.rejects(loader.loadOSMData(), error => error === controller.signal.reason);
});

test('custom OSM processors retain ownership of their returned raw objects', async () => {
  const raw = { ways: [], stations: { 'CR:甲': { id: 'CR:甲', name: '甲', pos: [0, 0], nodes: [] } } };
  const loader = new DataLoader({
    fetchResource: async input => String(input).endsWith('data-manifest.json')
      ? new Response('', { status: 404 }) : new Response('custom'),
    processCompressedData: async () => raw,
  });
  const core = await loader.loadOSMData();
  raw.stations['CR:甲'].name = '修改';
  assert.equal(core.rail.stationsById.get('CR:甲')?.name, '甲');
  assert.equal(Object.isFrozen(raw.stations['CR:甲']), false);
});

test('raw train cache can be released after normalization without losing runtime queries', async () => {
  let trainRequests = 0;
  const rawTrains = {
    'CR:G1': { id: 'CR:G1', name: 'G1', network: 'CR', stops: [
      { station: '甲', stationId: 'CR:甲', arrive: '08:00', leave: '08:00' },
      { station: '乙', stationId: 'CR:乙', arrive: '08:10', leave: '08:10' },
    ] },
  };
  const loader = new DataLoader({
    fetchResource: async input => String(input).endsWith('data-manifest.json')
      ? new Response('', { status: 404 }) : new Response(JSON.stringify({ ways: [], stations: {
      'CR:甲': { id: 'CR:甲', name: '甲', pos: [0, 0], nodes: [] },
      'CR:乙': { id: 'CR:乙', name: '乙', pos: [1, 0], nodes: [] },
    } })),
    loadDecoder: async () => ({ decompress: bytes => bytes }),
  });
  loader.fetchData = async () => {
    trainRequests += 1;
    return rawTrains;
  };
  const core = await loader.loadOSMData();
  const raw = await loader.fetchTrainData();
  assert.ok(raw);
  await replaceTrainsAsync(core, raw);
  loader.releaseTrainDataCache();
  assert.equal(core.trains?.trainsMap.get('CR:G1')?.stops[0]?.leave, 480);
  assert.equal(rawTrains['CR:G1'].stops[0]?.leave, '08:00');
  await loader.fetchTrainData();
  assert.equal(trainRequests, 2);
});

test('browser assets load the manifest from the data directory by default', async () => {
  const originalFetch = globalThis.fetch;
  let requestedUrl = '';
  globalThis.fetch = async (input: RequestInfo | URL) => {
    requestedUrl = String(input);
    return new Response(JSON.stringify({
      assets: {
        'OSM.json': 'data/OSM.0123456789ab.json.br',
      },
    }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  };

  try {
    const manifest = await loadDataManifest({});
    assert.equal(requestedUrl, 'data/data-manifest.json');
    assert.deepEqual(manifest, {
      'OSM.json': 'data/OSM.0123456789ab.json.br',
    });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('browser assets only fall back for a missing manifest and preserve resolution failures', async () => {
  const originalFetch = globalThis.fetch;

  try {
    globalThis.fetch = async () => new Response('', { status: 404 });
    assert.equal(await loadDataManifest({}), null);

    globalThis.fetch = async () => new Response('', {
      status: 503,
      statusText: 'Service Unavailable',
    });
    await assert.rejects(
      loadDataManifest({}),
      (error: unknown) => {
        assert.ok(error instanceof DataManifestLoadError);
        assert.match(error.message, /HTTP 503 Service Unavailable/);
        assert.ok(error.cause instanceof Error);
        return true;
      }
    );

    globalThis.fetch = async () => new Response('{"notAssets":true}', { status: 200 });
    await assert.rejects(loadDataManifest({}), /缺少合法的 assets 对象/);

    globalThis.fetch = async () => new Response('', {
      status: 503,
      statusText: 'Service Unavailable',
    });
    await assert.rejects(
      fetchBrotliJson({}, 'OSM.json'),
      (error: unknown) => {
        assert.ok(error instanceof DataAssetLoadError);
        assert.equal(error.phase, 'resolving');
        assert.ok(error.cause instanceof DataManifestLoadError);
        return true;
      }
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('browser asset paths fail before fetching when manifest URLs escape the publication contract', async () => {
  const originalFetch = globalThis.fetch;
  let requests = 0;
  globalThis.fetch = async () => {
    requests += 1;
    throw new Error('invalid assets must not be requested');
  };
  try {
    const path = 'data/OSM.0123456789ab.json.br';
    // 完整路径矩阵由发布契约测试覆盖；这里验证适配器在请求前拒绝错误。
    for (const assetPath of [
      'https://ocrim.invalid/' + path, 'data/../' + path, 'data/trains.0123456789ab.json.br',
    ]) {
      await assert.rejects(fetchBrotliJson({ dataManifest: { 'OSM.json': assetPath } }, 'OSM.json'), (error: unknown) => {
        assert.ok(error instanceof DataAssetLoadError);
        assert.equal(error.phase, 'resolving');
        assert.ok(error.cause instanceof DataManifestLoadError);
        return true;
      });
    }
    await assert.rejects(resolveDataAsset({ dataManifest: { 'OSM.json': { path, hash: '000000000000' } } }, 'OSM.json'), /发布格式/);
    assert.deepEqual(await resolveDataAsset({ dataManifest: { 'OSM.json': { path, hash: '0123456789ab' } } }, 'OSM.json'), { path, cache: 'force-cache' });
    assert.deepEqual(await resolveDataAsset({ dataManifest: null }, 'OSM.json'), { path: 'OSM.json.br', cache: 'no-cache' });
    assert.equal(requests, 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('invalid network manifest paths are not cached and can recover after a corrected manifest', async () => {
  const originalFetch = globalThis.fetch;
  let requests = 0;
  globalThis.fetch = async () => {
    requests += 1;
    return new Response(JSON.stringify({ assets: {
      'OSM.json': { path: requests === 1 ? '/data/OSM.0123456789ab.json.br' : 'data/OSM.0123456789ab.json.br', hash: '0123456789ab' },
    } }), { headers: { 'content-type': 'application/json' } });
  };
  try {
    const assets = {};
    await assert.rejects(loadDataManifest(assets), /缺少合法的 assets 对象/);
    assert.deepEqual(await resolveDataAsset(assets, 'OSM.json'), {
      path: 'data/OSM.0123456789ab.json.br', cache: 'force-cache',
    });
    assert.equal(requests, 2);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('browser assets preserve the resource and phase for HTTP failures', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response('', {
    status: 503,
    statusText: 'Service Unavailable',
  });

  try {
    await assert.rejects(
      fetchBrotliJson({
        dataManifest: {
          'OSM.json': 'data/OSM.0123456789ab.json.br',
        },
      }, 'OSM.json'),
      (error: unknown) => {
        assert.ok(error instanceof DataAssetLoadError);
        assert.equal(error.phase, 'downloading');
        assert.equal(error.url, 'OSM.json');
        assert.match(error.message, /HTTP 503 Service Unavailable/);
        assert.ok(error.cause instanceof Error);
        return true;
      }
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('browser assets distinguish decompression and JSON parsing failures', async () => {
  const originalFetch = globalThis.fetch;
  const wasmUrl = import.meta.resolve('brotli-dec-wasm/web/bg.wasm');
  const wasmBytes = readFileSync(new URL(wasmUrl));
  const copyToArrayBuffer = (bytes: Uint8Array): ArrayBuffer => {
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    return copy.buffer;
  };
  const assets = {
    dataManifest: {
      'trains.json': 'data/trains.abcdef012345.json.br',
    },
  };

  try {
    let assetBytes: Uint8Array = new Uint8Array([1, 2, 3, 4]);
    globalThis.fetch = async (input: RequestInfo | URL) => {
      if (String(input).endsWith('.wasm')) {
        return new Response(copyToArrayBuffer(wasmBytes), {
          status: 200,
          headers: { 'content-type': 'application/wasm' },
        });
      }
      return new Response(copyToArrayBuffer(assetBytes), { status: 200 });
    };
    await assert.rejects(
      fetchBrotliJson(assets, 'trains.json'),
      (error: unknown) => {
        assert.ok(error instanceof DataAssetLoadError);
        assert.equal(error.phase, 'decompressing');
        return true;
      }
    );

    const invalidJson = brotliCompressSync(Buffer.from('not-json', 'utf8'));
    assetBytes = invalidJson;
    await assert.rejects(
      fetchBrotliJson(assets, 'trains.json'),
      (error: unknown) => {
        assert.ok(error instanceof DataAssetLoadError);
        assert.equal(error.phase, 'parsing');
        assert.match(error.message, /JSON/);
        return true;
      }
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('unavailable worker processing falls back to the existing decoder with intact compressed bytes', async () => {
  const expected = { 'CR:G1': { name: 'G1', stops: [] } };
  const bytes = brotliCompressSync(Buffer.from(JSON.stringify(expected)));
  let fallbackCalls = 0;
  const actual = await fetchBrotliJson({ dataManifest: { 'trains.json': 'data/trains.abcdef012345.json.br' } }, 'trains.json', {
    fetchResource: async () => new Response(bytes),
    processCompressedData: async received => {
      assert.deepEqual(received, new Uint8Array(bytes));
      return undefined;
    },
    loadDecoder: async () => ({ decompress: compressed => {
      fallbackCalls += 1;
      return brotliDecompressSync(compressed);
    } }),
  });
  assert.deepEqual(actual, expected);
  assert.equal(fallbackCalls, 1);
});

// 请求与启动取消
/** 创建可由测试分别完成或拒绝的异步操作，无共享状态。 */
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

/** 推进微任务到状态/清理步骤，保持网络与绘制仍未完成。 */
async function flush(): Promise<void> { for (let index = 0; index < 32; index += 1) await Promise.resolve(); }

test('cancellable waits preserve reasons, consume late failures and release listeners on every outcome', async () => {
  const controller = new AbortController();
  const task = deferred<number>();
  const reason = new Error('cancelled by owner');
  const waiting = awaitWithSignal(task.promise, controller.signal);
  assert.equal(getEventListeners(controller.signal, 'abort').length, 1);
  controller.abort(reason);
  await assert.rejects(waiting, (error) => error === reason);
  assert.equal(getEventListeners(controller.signal, 'abort').length, 0);
  task.reject(new Error('late failure'));
  await flush();
  const active = new AbortController();
  assert.equal(await awaitWithSignal(Promise.resolve(3), active.signal), 3);
  await assert.rejects(awaitWithSignal(Promise.reject(reason), active.signal), (error) => error === reason);
  assert.equal(getEventListeners(active.signal, 'abort').length, 0);
  await assert.rejects(awaitWithSignal(Promise.reject(reason), controller.signal), (error) => error === reason);
});

test('manifest cancellation passes the signal to fetch and rejects without storing a late response', async () => {
  const controller = new AbortController();
  const response = deferred<Response>();
  const assets: BrowserAssetsState = {};
  const waiting = loadDataManifest(assets, async (_url, options) => {
    assert.equal(options?.signal, controller.signal);
    return response.promise;
  }, controller.signal);
  controller.abort();
  await assert.rejects(waiting, { name: 'AbortError' });
  assert.equal(assets.dataManifestPromise, null);
  response.resolve(new Response(JSON.stringify({ assets: {} })));
  await flush();
  assert.equal(assets.dataManifest, undefined);
  assert.deepEqual(await loadDataManifest(assets, async () => new Response(JSON.stringify({ assets: {} }))), {});
});

test('abort cancels an unread response body and suppresses later progress or decompression', async () => {
  const controller = new AbortController();
  const phases: string[] = [];
  let cancelled = false;
  let decoded = false;
  const body = new ReadableStream<Uint8Array>({ cancel: () => { cancelled = true; } });
  const waiting = fetchBrotliJson({ dataManifest: null }, 'OSM.json', {
    signal: controller.signal,
    fetchResource: async (_url, options) => {
      assert.equal(options?.signal, controller.signal);
      return new Response(body);
    },
    loadDecoder: async () => ({ decompress: (bytes) => { decoded = true; return bytes; } }),
    onStatus: (status) => { phases.push(status.phase); },
  });
  await flush();
  controller.abort();
  await assert.rejects(waiting, { name: 'AbortError' });
  assert.equal(cancelled, true);
  assert.equal(decoded, false);
  assert.deepEqual(phases, []);
  assert.equal(body.locked, false);
  assert.equal(getEventListeners(controller.signal, 'abort').length, 0);
});

test('cancellation during decoder initialization or status waits does not parse data or populate caches', async () => {
  for (const blockingStage of ['decoder', 'status'] as const) {
    const controller = new AbortController();
    const pause = deferred<void>();
    const phases: string[] = [];
    let decoded = false;
    const loader = new DataLoader({
      signal: controller.signal,
      fetchResource: async (url) => String(url).endsWith('data-manifest.json')
        ? new Response(null, { status: 404 }) : new Response(new Uint8Array([1])),
      loadDecoder: async () => {
        if (blockingStage === 'decoder') await pause.promise;
        return { decompress: () => { decoded = true; return new TextEncoder().encode('{}'); } };
      },
      onAssetStatus: async (status) => {
        phases.push(status.phase);
        if (blockingStage === 'status' && status.phase === 'decompressing') await pause.promise;
      },
    });
    const waiting = loader.fetchTrainData();
    await flush();
    assert.ok(phases.includes('decompressing'));
    controller.abort();
    await assert.rejects(waiting, { name: 'AbortError' });
    pause.resolve(); await flush();
    assert.equal(decoded, false);
    assert.equal(phases.includes('parsing'), false);
    await assert.rejects(loader.fetchTrainData(), { name: 'AbortError' });
    assert.equal(getEventListeners(controller.signal, 'abort').length, 0);
  }
  const controller = new AbortController();
  const response = deferred<object>();
  const assets: BrowserAssetsState<object> = {};
  const waiting = fetchTrainData(assets, () => response.promise, controller.signal);
  controller.abort(); await assert.rejects(waiting, { name: 'AbortError' });
  response.resolve({ late: true }); await flush();
  assert.equal(assets.trainData, undefined);
  assert.equal(assets.trainDataPromise, null);
});

test('startup cancels an injected source that ignores its signal without publishing late core or starting layers', async () => {
  const controller = new AbortController();
  const result = deferred<ReturnType<typeof createCoreFromOsmData>>();
  const core = createCoreFromOsmData({ ways: [], stations: {} });
  let options: DataSourceOptions | undefined;
  const events: string[] = [];
  const source = {
    loadDataManifest: async () => null,
    loadOSMData: () => result.promise,
    fetchTrainData: async () => ({}), releaseTrainDataCache: () => undefined,
  };
  const runtime = createDataPipelineRuntime({
    getSignal: () => controller.signal,
    createDataLoader: (input) => { options = input; return source; },
    dataLoaderService: { get: () => source, set: (value) => value },
    coreService: { get: () => null, set: (value) => { events.push('core'); return value; } },
    mapService: { get: () => ({ attachCore: () => { events.push('attach'); }, refresh: () => undefined }) },
    layerStateService: { get: () => ({}) }, trainLayerService: { get: () => ({ setCore: () => undefined }) },
    jsonConfig: { value: createDefaultRuntimeConfig() },
    updateLoadingStatusText: () => undefined, waitForNextPaint: async () => undefined,
    logElapsed: () => undefined, registerMapEvents: () => { events.push('events'); },
    initializeLayerRuntimeState: () => { events.push('state'); }, mountStyleLayers: async () => { events.push('mount'); },
    prepareInitialColorScheme: async () => undefined, startTrainLayerTicker: () => { events.push('ticker'); },
  });
  const waiting = runtime.initializeDataPipeline();
  await flush(); assert.equal(options?.signal, controller.signal);
  controller.abort(); await assert.rejects(waiting, { name: 'AbortError' });
  result.resolve(core); await flush();
  assert.deepEqual(events, []);
  await assert.rejects(Promise.resolve(options!.onAssetStatus!({ url: 'OSM.json', phase: 'parsing' })), { name: 'AbortError' });
});

// 加载日期展示
test('loading date lines prefer the schedule date and retain the pending fallback', () => {
  const trainDate = pickManifestAssetDate({
    'trains.json': {
      path: 'trains.hash.json.br',
      metadata: {
        dataFetchDate: '2026-07-07',
        trainScheduleDate: '2026-07-08',
      },
    },
  }, 'trains.json', ['trainScheduleDate', 'dataFetchDate']);
  const osmDate = pickMetadataDate({ metadata: { dataFetchDate: '2026-07-07' } }, ['dataFetchDate']);
  assert.deepEqual(buildLoadingDataDateLines({ osm: osmDate, trains: trainDate }), [
    '线路数据获取日期：2026-07-07',
    '车次数据获取日期：2026-07-08',
  ]);
  const legacyDate = pickManifestAssetDate({ 'OSM.json': 'OSM.json.br' }, 'OSM.json', ['dataFetchDate']);
  assert.deepEqual(
    buildLoadingDataDateLines({ osm: trainDate, trains: legacyDate }),
    [
      '线路数据获取日期：2026-07-08',
      '车次数据获取日期：读取中',
    ],
  );

  // 存在 dataLastModified 时优先使用数据包 Last-Modified 并格式化为本地 YYYY-MM-DD HH:mm
  const isoTimestamp = '2026-12-17T14:46:10.000Z';
  const manifestModified = pickManifestAssetDate({
    'trains.json': {
      path: 'trains.hash.json.br',
      metadata: {
        dataFetchDate: '2026-12-17',
        trainScheduleDate: '2026-12-17',
        dataLastModified: isoTimestamp,
      },
    },
  }, 'trains.json', ['dataLastModified', 'trainScheduleDate', 'dataFetchDate']);
  assert.equal(manifestModified, isoTimestamp);
  const formatted = formatLoadingDataDate(isoTimestamp);
  assert.match(formatted, /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/);
  assert.equal(formatLoadingDataDate('2026-12-17'), '2026-12-17');
  assert.deepEqual(buildLoadingDataDateLines({ osm: '2026-12-17', trains: manifestModified }), [
    '线路数据获取日期：2026-12-17',
    `车次数据获取日期：${formatted}`,
  ]);
});

// 注入传输和启动依赖
test('injected data transports keep concurrent train caches private and retry a failed manifest', async () => {
  const globalFetch = globalThis.fetch;
  const requests: string[] = [];
  const phases: string[] = [];
  let failManifest = true;
  const train = { 'CR:G1': { name: 'G1', stops: [] } };
  const compressed = brotliCompressSync(Buffer.from(JSON.stringify(train)));
  const createLoader = () => new DataLoader({
    fetchResource: async (input) => {
      const url = String(input);
      requests.push(url);
      if (url.endsWith('data-manifest.json')) {
        if (failManifest) throw new Error('offline');
        return new Response(JSON.stringify({ assets: { 'trains.json': 'data/trains.0123456789ab.json.br' } }));
      }
      return new Response(compressed, { headers: { 'content-length': String(compressed.length) } });
    },
    loadDecoder: async () => ({ decompress: (bytes) => brotliDecompressSync(bytes) }),
    onAssetStatus: (status) => { phases.push(status.phase); },
  });
  const first = createLoader();
  await assert.rejects(first.loadDataManifest(), /offline/);
  failManifest = false;
  const [left, right] = await Promise.all([first.fetchTrainData(), first.fetchTrainData()]);
  assert.equal(left, right);
  assert.deepEqual(left, train);
  assert.equal(requests.filter((url) => url.endsWith('.br')).length, 1);
  first.releaseTrainDataCache();
  await first.fetchTrainData();
  await createLoader().fetchTrainData();
  assert.equal(requests.filter((url) => url.endsWith('.br')).length, 3);
  assert.equal(requests.filter((url) => url.endsWith('data-manifest.json')).length, 3);
  assert.deepEqual(phases.slice(0, 4), ['downloading', 'downloaded', 'decompressing', 'parsing']);
  assert.equal(globalThis.fetch, globalFetch);
});

test('data startup accepts a minimal data source and stops dependent steps after failure', async () => {
  const events: string[] = [];
  const core = createCoreFromOsmData({ ways: [], stations: {} });
  let options: DataSourceOptions | undefined;
  let failTrains = true;
  const source: DataSource = {
    loadDataManifest: async () => { events.push('manifest'); return null; },
    loadOSMData: async () => { events.push('osm'); return core; },
    fetchTrainData: async () => { events.push('trains'); if (failTrains) throw new Error('train failed'); return {}; },
    releaseTrainDataCache: () => { events.push('release'); },
  };
  let storedSource: DataSource | null = null;
  const runtime = createDataPipelineRuntime({
    createDataLoader: (params) => { options = params; return source; },
    dataLoaderService: { get: () => storedSource, set: (value) => { storedSource = value; return value; } },
    coreService: { get: () => core, set: (value) => value },
    mapService: { get: () => ({ attachCore: () => { events.push('attach'); }, refresh: () => undefined }) },
    layerStateService: { get: () => ({}) },
    trainLayerService: { get: () => ({ setCore: () => { events.push('train-core'); } }) },
    jsonConfig: { value: createDefaultRuntimeConfig() },
    updateLoadingStatusText: () => undefined,
    waitForNextPaint: async () => undefined,
    logElapsed: () => undefined,
    registerMapEvents: () => { events.push('events'); },
    initializeLayerRuntimeState: () => { events.push('layers'); },
    mountStyleLayers: async () => { events.push('mount'); },
    prepareInitialColorScheme: async () => { events.push('scheme'); },
    startTrainLayerTicker: () => { events.push('ticker'); },
  });
  await assert.rejects(runtime.initializeDataPipeline(), /train failed/);
  assert.equal(storedSource, source);
  assert.equal(typeof options?.onAssetStatus, 'function');
  assert.deepEqual(events, ['manifest', 'osm', 'layers', 'scheme', 'mount', 'attach', 'train-core', 'events', 'trains']);
  failTrains = false;
  events.length = 0;
  await runtime.initializeDataPipeline();
  assert.deepEqual(events.slice(-3), ['trains', 'release', 'ticker']);
  assert.ok(core.trains);
});


test('data failure recovery uses explicit metadata and defaults unknown failures to retry', () => {
  assert.equal(getDataLoadRecovery(Object.assign(new Error('换一个传输实现'), { recovery: 'reload' })), 'reload');
  for (const error of [new Error('刷新页面后重试'), null, undefined, 'reload', { recovery: 'unsupported' }]) {
    assert.equal(getDataLoadRecovery(error), 'retry');
  }
});

test('map readiness precedes train loading, a failed background task retries without rebuilding the map', async () => {
  const events: string[] = [];
  const states: string[] = [];
  const core = createCoreFromOsmData({ ways: [], stations: {} });
  let attempt = 0;
  let rejectTrains!: (reason: Error) => void;
  let source: DataSource | null = null;
  const runtime = createDataPipelineRuntime({
    createDataLoader: () => ({
      loadDataManifest: async () => null, loadOSMData: async () => core,
      fetchTrainData: () => {
        attempt += 1; events.push('fetch-trains');
        return attempt === 1 ? new Promise((_, reject) => { rejectTrains = reject; }) : Promise.resolve({});
      }, releaseTrainDataCache: () => { events.push('release'); },
    }),
    dataLoaderService: { get: () => source, set: value => (source = value) },
    coreService: { get: () => core, set: value => value },
    mapService: { get: () => ({ attachCore: () => { events.push('attach'); }, refresh: () => undefined }) },
    layerStateService: { get: () => ({}) },
    trainLayerService: { get: () => ({ setCore: () => undefined }) },
    jsonConfig: { value: createDefaultRuntimeConfig() }, updateLoadingStatusText: () => undefined,
    waitForNextPaint: async () => { events.push('paint'); }, logElapsed: () => undefined,
    registerMapEvents: () => { events.push('events'); }, initializeLayerRuntimeState: () => { events.push('layers'); },
    mountStyleLayers: async () => { events.push('mount'); }, prepareInitialColorScheme: async () => undefined,
    startTrainLayerTicker: () => { events.push('ticker'); }, onMapReady: () => { events.push('map-ready'); },
    onTrainLoadingState: state => { states.push(state.status); },
  });
  const startup = runtime.initializeDataPipeline();
  while (!rejectTrains) await Promise.resolve();
  assert.equal(core.trains, null);
  assert.deepEqual(events.slice(-3), ['paint', 'map-ready', 'fetch-trains']);
  assert.ok(events.indexOf('events') < events.indexOf('map-ready'));
  assert.ok(events.indexOf('mount') < events.indexOf('map-ready'));
  assert.equal(events.includes('ticker'), false);
  rejectTrains(new Error('temporary download failure'));
  await startup;
  assert.equal(states.at(-1), 'error');
  const firstRetry = runtime.retryTrainsRuntime();
  assert.strictEqual(runtime.retryTrainsRuntime(), firstRetry);
  await firstRetry;
  assert.equal(attempt, 2);
  assert.equal(events.filter(event => event === 'mount').length, 1);
  assert.equal(states.at(-1), 'ready');
  assert.ok(core.trains);
  assert.equal(events.at(-1), 'ticker');
});

test('cancelling after map readiness ignores a late background result and does not start the train ticker', async () => {
  const cancellation = new AbortController();
  const core = createCoreFromOsmData({ ways: [], stations: {} });
  let resolveTrains!: (value: Record<string, never>) => void;
  let source: DataSource | null = null;
  let ticker = 0;
  const states: string[] = [];
  const runtime = createDataPipelineRuntime({
    getSignal: () => cancellation.signal,
    createDataLoader: () => ({ loadDataManifest: async () => null, loadOSMData: async () => core,
      fetchTrainData: () => new Promise(resolve => { resolveTrains = resolve; }), releaseTrainDataCache: () => undefined }),
    dataLoaderService: { get: () => source, set: value => (source = value) },
    coreService: { get: () => core, set: value => value },
    mapService: { get: () => ({ attachCore: () => undefined, refresh: () => undefined }) },
    layerStateService: { get: () => ({}) }, trainLayerService: { get: () => ({ setCore: () => undefined }) },
    jsonConfig: { value: createDefaultRuntimeConfig() }, updateLoadingStatusText: () => undefined,
    waitForNextPaint: async () => undefined, logElapsed: () => undefined, registerMapEvents: () => undefined,
    initializeLayerRuntimeState: () => undefined, mountStyleLayers: async () => undefined,
    prepareInitialColorScheme: async () => undefined, startTrainLayerTicker: () => { ticker += 1; },
    onMapReady: () => undefined, onTrainLoadingState: state => { states.push(state.status); },
  });
  const startup = runtime.initializeDataPipeline();
  while (!resolveTrains) await Promise.resolve();
  const reason = new Error('unmount');
  cancellation.abort(reason);
  await assert.rejects(startup, error => error === reason);
  resolveTrains({});
  await Promise.resolve();
  assert.equal(core.trains, null);
  assert.equal(ticker, 0);
  assert.deepEqual(states, ['loading']);
});
