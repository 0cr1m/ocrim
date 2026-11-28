import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { brotliCompressSync } from 'node:zlib';
import { fetchBrotliJson, DataAssetLoadError } from '../src/data/browser/browserAssets.ts';

/**
 * 功能：模拟解码器先于慢下载失败，再恢复 WASM 网络，检查同页重试。
 * 输入：独立测试进程中的 fetch。输出：初次可读错误及重试成功数据。
 * 副作用：测试期间替换 fetch，结束后恢复；不访问网络。
 */
test('decoder warms before response headers and can retry after an early initialization failure', { timeout: 4000 }, async () => {
  const originalFetch = globalThis.fetch;
  const compressed = brotliCompressSync(Buffer.from(JSON.stringify({ recovered: true })));
  let wasmRequests = 0;
  let assetRequests = 0;
  let releaseHeaders: () => void = () => undefined;
  let headersReady = new Promise<void>((resolve) => { releaseHeaders = resolve; });
  globalThis.fetch = async (input) => {
    const url = String(input);
    if (url.endsWith('.wasm')) {
      wasmRequests += 1;
      releaseHeaders();
      if (wasmRequests === 1) throw new Error('temporary WASM network failure');
      return new Response(Uint8Array.from(readFileSync(new URL(url))), {
        headers: { 'content-type': 'application/wasm' },
      });
    }
    assert.equal(url, 'data/OSM.0123456789ab.json.br');
    assetRequests += 1;
    // 响应头等到 WASM 请求开始才返回，证明预热已与首个网络阶段重叠。
    await headersReady;
    return new Response(new ReadableStream<Uint8Array>({
      start(controller) {
        setTimeout(() => {
          controller.enqueue(compressed);
          controller.close();
        }, 100);
      },
    }), { headers: { 'content-length': String(compressed.length) } });
  };
  try {
    const assets = { dataManifest: { 'OSM.json': 'data/OSM.0123456789ab.json.br' } };
    await assert.rejects(fetchBrotliJson(assets, 'OSM.json'), (error: unknown) => {
      assert.ok(error instanceof DataAssetLoadError);
      assert.equal(error.recovery, 'retry');
      assert.equal(error.phase, 'decompressing');
      assert.match(error.message, /temporary WASM network failure/);
      return true;
    });
    headersReady = new Promise<void>((resolve) => { releaseHeaders = resolve; });
    assert.deepEqual(await fetchBrotliJson(assets, 'OSM.json'), { recovered: true });
    assert.equal(wasmRequests, 2);
    assert.equal(assetRequests, 2);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
