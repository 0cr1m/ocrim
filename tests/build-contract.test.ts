/** 构建路径、SFC 类型语法、离线产物契约和真实 HTTP 数据响应。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  resolveAppBasePath,
  resolveCloudflareWebAnalyticsToken,
  injectCloudflareWebAnalytics,
  createServiceWorkerOptions,
  MAXIMUM_OFFLINE_FILE_BYTES,
  MAXIMUM_OFFLINE_TOTAL_BYTES,
} from '../scripts/build-contract.mts';
import viteConfig from '../config/vite.config.mts';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { generateSW } from 'workbox-build';
import { prepareVersionedBrotli, prepareVersionedBrotliBytes } from '../preprocess/pipeline/data-process-5.ts';
import { isVersionedDataAssetPath } from '../core/codecs.ts';
import { encodeOsmHybrid } from '../core/codecs.ts';
import { brotliCompressSync, brotliDecompressSync } from 'node:zlib';
import { createServer, preview, type PreviewServer, type ViteDevServer } from 'vite';
import { resolveBuildSourcemap } from '../scripts/build-web.mts';

// 构建配置
test('explicit build modes override the inherited sourcemap setting for both app and SW', () => {
  assert.equal(resolveBuildSourcemap([]), false);
  assert.equal(resolveBuildSourcemap([], 'true'), true);
  assert.equal(resolveBuildSourcemap(['--sourcemap'], 'false'), true);
  assert.equal(resolveBuildSourcemap(['--no-sourcemap'], 'true'), false);
  assert.throws(() => resolveBuildSourcemap(['--sourcemap', '--no-sourcemap']));
  assert.throws(() => resolveBuildSourcemap(['--unknown']));
});

test('build base keeps root and subpath URLs consistent and rejects ambiguous or escaping paths', () => {
  assert.equal(resolveAppBasePath(''), '/');
  assert.equal(resolveAppBasePath('/'), '/');
  assert.equal(resolveAppBasePath('/ocrim/pages/'), '/ocrim/pages/');
  for (const value of ['ocrim/', '/ocrim', '//example.com/', '/a/../', '/a/%2e%2e/', '/a/%2f/', '/a/%5c/', '/a\\b/', '/a/?q=1/', '/a/#fragment/', '/a/%wrong/']) {
    assert.throws(() => resolveAppBasePath(value));
    assert.throws(() => createServiceWorkerOptions('/tmp/dist', value));
  }
  const rootOptions = createServiceWorkerOptions('/tmp/dist', '');
  assert.equal(rootOptions.navigateFallback, '/index.html');
  assert.equal(rootOptions.modifyURLPrefix?.[''], '/');
});

test('build base rejects literal and percent-encoded ASCII control characters', () => {
  for (const code of [...Array.from({ length: 32 }, (_, index) => index), 127]) {
    const literal = `/a${String.fromCharCode(code)}b/`;
    const encoded = `/a%${code.toString(16).padStart(2, '0')}b/`;
    assert.throws(() => resolveAppBasePath(literal), /ASCII control characters/);
    assert.throws(() => resolveAppBasePath(encoded), /ASCII control characters/);
    assert.throws(() => createServiceWorkerOptions('/tmp/dist', literal), /ASCII control characters/);
    assert.throws(() => createServiceWorkerOptions('/tmp/dist', encoded), /ASCII control characters/);
  }
  assert.equal(resolveAppBasePath('/地图/'), '/地图/');
});

test('offline build keeps one inline worker and waits for user activation within data budgets', () => {
  const options = createServiceWorkerOptions('/tmp/dist', '/config-test/', true);
  assert.equal(options.inlineWorkboxRuntime, true);
  assert.equal(options.skipWaiting, false);
  assert.equal(options.clientsClaim, false);
  assert.equal(options.cleanupOutdatedCaches, true);
  assert.equal(options.maximumFileSizeToCacheInBytes, 20 * 1024 * 1024);
  assert.equal(MAXIMUM_OFFLINE_FILE_BYTES, 20 * 1024 * 1024);
  assert.equal(MAXIMUM_OFFLINE_TOTAL_BYTES, 24 * 1024 * 1024);
  assert.equal(options.sourcemap, true);
  assert.equal(createServiceWorkerOptions('/tmp/dist', '/').sourcemap, false);
  assert.ok(options.globIgnores?.includes('**/*.map'));
  assert.ok(options.globPatterns?.some((pattern) => pattern.includes('wasm') && pattern.includes('br')));
  assert.ok(options.dontCacheBustURLsMatching?.test('OSM.0123456789ab.json.br'));
  assert.ok(options.dontCacheBustURLsMatching?.test('OSM.0123456789ab.bin.br'));
  assert.equal(options.dontCacheBustURLsMatching?.test('OSM.json.br'), false);
  assert.equal(options.dontCacheBustURLsMatching?.test('OSM.bin.br'), false);
});

test('Vite development port, build constants and SW navigation share the configured subpath', async () => {
  const previousBase = process.env.APP_BASE_PATH;
  const previousCartoKey = process.env.VUE_APP_CARTO_BASEMAP_API_KEY;
  const previousCloudflareToken = process.env.CLOUDFLARE_WEB_ANALYTICS_TOKEN;
  try {
    process.env.APP_BASE_PATH = '/config-test/';
    process.env.VUE_APP_CARTO_BASEMAP_API_KEY = 'config-test-key';
    process.env.CLOUDFLARE_WEB_ANALYTICS_TOKEN = '24af341eca544752b1b287ff16279b83';
    assert.equal(typeof viteConfig, 'function');
    if (typeof viteConfig !== 'function') throw new Error('Expected a Vite configuration function');
    const config = await viteConfig({ command: 'serve', mode: 'development' });
    assert.equal(config.base, '/config-test/');
    assert.equal(config.server?.port, 8080);
    assert.equal(config.server?.strictPort, true);
    assert.equal(config.envDir, 'local/env');
    assert.equal(config.publicDir, 'src/assets');
    assert.equal(config.build?.outDir, 'build/web');
    assert.equal(config.define?.['process.env.BASE_URL'], JSON.stringify(config.base));
    assert.equal(config.define?.['process.env.VUE_APP_CARTO_BASEMAP_API_KEY'], JSON.stringify('config-test-key'));
    assert.equal(config.define?.['process.env.VUE_APP_CLOUDFLARE_WEB_ANALYTICS_ENABLED'], JSON.stringify(''));
    assert.equal(config.define?.['process.env.NODE_ENV'], JSON.stringify('development'));
    assert.deepEqual(Object.keys(config.define || {}).sort(), [
      'process.env.BASE_URL',
      'process.env.NODE_ENV',
      'process.env.VUE_APP_CARTO_BASEMAP_API_KEY',
      'process.env.VUE_APP_CLOUDFLARE_WEB_ANALYTICS_ENABLED',
    ]);
    const production = await viteConfig({ command: 'build', mode: 'production' });
    assert.equal(production.envDir, false);
    assert.equal(production.define?.['process.env.VUE_APP_CARTO_BASEMAP_API_KEY'], JSON.stringify('config-test-key'));
    assert.equal(production.define?.['process.env.VUE_APP_CLOUDFLARE_WEB_ANALYTICS_ENABLED'], JSON.stringify('true'));
    process.env.CLOUDFLARE_WEB_ANALYTICS_TOKEN = 'off';
    const productionDisabledAnalytics = await viteConfig({ command: 'build', mode: 'production' });
    assert.equal(productionDisabledAnalytics.define?.['process.env.VUE_APP_CLOUDFLARE_WEB_ANALYTICS_ENABLED'], JSON.stringify(''));
    delete process.env.VUE_APP_CARTO_BASEMAP_API_KEY;
    delete process.env.CLOUDFLARE_WEB_ANALYTICS_TOKEN;
    const productionWithoutKey = await viteConfig({ command: 'build', mode: 'production' });
    assert.equal(productionWithoutKey.define?.['process.env.VUE_APP_CARTO_BASEMAP_API_KEY'], JSON.stringify(''));
    assert.equal(productionWithoutKey.define?.['process.env.VUE_APP_CLOUDFLARE_WEB_ANALYTICS_ENABLED'], JSON.stringify(''));
    assert.equal(createServiceWorkerOptions('/tmp/dist', config.base!).navigateFallback, '/config-test/index.html');
  } finally {
    if (previousBase === undefined) delete process.env.APP_BASE_PATH;
    else process.env.APP_BASE_PATH = previousBase;
    if (previousCartoKey === undefined) delete process.env.VUE_APP_CARTO_BASEMAP_API_KEY;
    else process.env.VUE_APP_CARTO_BASEMAP_API_KEY = previousCartoKey;
    if (previousCloudflareToken === undefined) delete process.env.CLOUDFLARE_WEB_ANALYTICS_TOKEN;
    else process.env.CLOUDFLARE_WEB_ANALYTICS_TOKEN = previousCloudflareToken;
  }
});

test('Cloudflare Web Analytics token validation and HTML injection stay opt-in and safe', () => {
  assert.equal(resolveCloudflareWebAnalyticsToken(undefined), '');
  assert.equal(resolveCloudflareWebAnalyticsToken('   '), '');
  assert.equal(resolveCloudflareWebAnalyticsToken('OFF'), '');
  assert.equal(
    resolveCloudflareWebAnalyticsToken(' 24af341eca544752b1b287ff16279b83 '),
    '24af341eca544752b1b287ff16279b83',
  );
  for (const invalid of ['short', 'bad token', '24af"341eca54', '<script>', "abc'def12345"]) {
    assert.throws(() => resolveCloudflareWebAnalyticsToken(invalid), /CLOUDFLARE_WEB_ANALYTICS_TOKEN/);
  }
  const baseHtml = '<!DOCTYPE html>\n<html>\n  <body>\n    <div id="app"></div>\n  </body>\n</html>';
  assert.equal(injectCloudflareWebAnalytics(baseHtml, ''), baseHtml);
  assert.equal(injectCloudflareWebAnalytics(baseHtml, 'off'), baseHtml);
  const injected = injectCloudflareWebAnalytics(baseHtml, '24af341eca544752b1b287ff16279b83');
  assert.ok(
    injected.includes(
      '<script type="module" src="https://static.cloudflareinsights.com/beacon.min.js" data-cf-beacon=\'{"token":"24af341eca544752b1b287ff16279b83"}\'></script>\n'
      + '    <!-- End Cloudflare Web Analytics -->\n'
      + '  </body>',
    ),
  );
});

// SFC 类型语法
const require = createRequire(import.meta.url);
const { checkVueSource }: { checkVueSource: (file: string, source: string) => string[] } = require('../scripts/check-vue-sfc-ts.cjs');

test('SFC stripping check accepts erasable types without duplicating semantic checking', () => {
  assert.deepEqual(checkVueSource('Valid.vue', '<script setup lang="ts">const count: number = 1;</script>'), []);
  assert.deepEqual(checkVueSource('Template.vue', '<template><div /></template>'), []);
  assert.deepEqual(checkVueSource('Semantic.vue', '<script setup lang="ts">const count: number = "wrong";</script>'), []);
});

test('SFC stripping check rejects non-erasable syntax and untyped script blocks', () => {
  assert.match(checkVueSource('Enum.vue', '<script setup lang="ts">enum Mode { A }</script>').join('\n'), /enum|strip-only/i);
  assert.match(checkVueSource('Parameter.vue', '<script lang="ts">class Model { constructor(public value: number) {} }</script>').join('\n'), /parameter property|strip-only/i);
  assert.match(checkVueSource('JavaScript.vue', '<script setup>const count = 1;</script>').join('\n'), /lang="ts"/);
});

// 离线产物
const root = path.resolve(import.meta.dirname, '..');

/** 构造包含精确整数几何的发布对象；无副作用，正式混合编码器负责验证格式。 */
function buildHybridRailFixture() {
  return {
    metadata: { fixture: true },
    ways: [{
      tags: { railway: 'rail', name: '测试线' },
      endpos: [[0, 0], [1, 180]], len: 10, osmWayIds: [42],
      ways: [{ nodes: [129580000, 48520000, 100000, 0], tag: 'N' }],
    }],
    stations: {},
  };
}

test('versioned data path validation agrees with publishers and rejects every ambiguous path', () => {
  const publications = [
    ...['OSM.json', 'trains.json'].map((name) => ({ name, ...prepareVersionedBrotli(name, {}) })),
    { name: 'OSM.json', ...prepareVersionedBrotliBytes('OSM.json', encodeOsmHybrid(buildHybridRailFixture()), 'bin') },
  ];
  for (const { name, asset } of publications) {
    const canonical = `data/${asset.path}`;
    assert.equal(isVersionedDataAssetPath(name, canonical, asset.hash), true);
    assert.equal(isVersionedDataAssetPath(name, canonical), true);
    assert.equal(isVersionedDataAssetPath(name, canonical, '000000000000'), false);
    assert.equal(isVersionedDataAssetPath('other.json', canonical), false);
    assert.equal(isVersionedDataAssetPath(name, null), false);
    const otherName = name === 'OSM.json' ? 'trains.' : 'OSM.';
    for (const invalid of [
      '', '/' + canonical, './' + canonical, 'https://ocrim.invalid/' + canonical, '//ocrim.invalid/' + canonical,
      canonical + '?v=1', canonical + '#fragment', canonical + '\n',
      canonical.replace('data/', 'data/../data/'), canonical.replace('data/', 'data/./'),
      canonical.replace('data/', 'data//'), canonical.replace('data/', 'data%2f'),
      canonical.replace('data/', 'data%5c'), canonical.replace('data/', 'data\\'),
      canonical.replace(/^data\/[^.]+\./, 'data/' + otherName), canonical.replace(name === 'OSM.json' ? 'OSM.' : 'trains.', '%4fSM.'),
    ]) assert.equal(isVersionedDataAssetPath(name, invalid, asset.hash), false, invalid);
  }
});

test('SW verifier accepts publisher paths on a subpath and rejects ambiguous manifest URLs', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ocrim-sw-contract-'));
  try {
    for (const folder of ['scripts', 'config', 'build/web/data']) fs.mkdirSync(path.join(directory, folder), { recursive: true });
    fs.cpSync(path.join(root, 'core'), path.join(directory, 'core'), { recursive: true });
    for (const file of ['scripts/check-service-worker-build.mts', 'scripts/build-contract.mts', 'config/paths.mts']) {
      fs.copyFileSync(path.join(root, file), path.join(directory, file));
    }
    fs.symlinkSync(path.join(root, 'node_modules'), path.join(directory, 'node_modules'), process.platform === 'win32' ? 'junction' : 'dir');
    fs.writeFileSync(path.join(directory, 'build/web/index.html'), '<meta name="theme-color" content="#000">');
    fs.writeFileSync(path.join(directory, 'build/web/LICENSE.txt'), 'fixture project license');
    fs.writeFileSync(path.join(directory, 'build/web/THIRD_PARTY_NOTICES.txt'), 'fixture third-party notices');
    const assets = Object.fromEntries(['OSM.json', 'trains.json'].map((logicalName) => {
      const { asset, compressedData } = logicalName === 'OSM.json'
        ? prepareVersionedBrotliBytes(logicalName, encodeOsmHybrid(buildHybridRailFixture()), 'bin')
        : prepareVersionedBrotli(logicalName, {});
      fs.writeFileSync(path.join(directory, 'build/web/data', asset.path), compressedData);
      return [logicalName, { ...asset, path: `data/${asset.path}` }];
    }));
    const manifestPath = path.join(directory, 'build/web/data/data-manifest.json');
    fs.writeFileSync(manifestPath, JSON.stringify({ version: 1, assets }));
    const result = await generateSW(createServiceWorkerOptions(path.join(directory, 'build/web'), '/contract-subpath/'));
    assert.deepEqual(result.warnings, []);
    /** 执行正式检查入口；仅使用隔离生成目录，正常与异常清单共用同一 SW。 */
    const verify = (base = '/contract-subpath/') => spawnSync(process.execPath, [
      '--import=tsx', path.join(directory, 'scripts/check-service-worker-build.mts'),
    ], {
      cwd: root, encoding: 'utf8',
      env: { ...process.env, APP_BASE_PATH: base, SW_REQUIRE_OFFLINE_DATA: '1' },
    });
    const valid = verify();
    assert.equal(valid.status, 0, valid.stderr);
    const workerPath = path.join(directory, 'build/web/service-worker.js');
    const originalWorker = fs.readFileSync(workerPath, 'utf8');
    fs.writeFileSync(workerPath, originalWorker.replace('/contract-subpath/THIRD_PARTY_NOTICES.txt', '/contract-subpath/missing-notices.txt'));
    const missingNotices = verify();
    assert.notEqual(missingNotices.status, 0);
    assert.match(missingNotices.stderr, /Service Worker 缺少应用壳资源: THIRD_PARTY_NOTICES.txt/);
    fs.writeFileSync(workerPath, originalWorker);
    const orphanPath = path.join(directory, 'build/web/data/OSM.000000000000.bin.br');
    fs.writeFileSync(orphanPath, 'unreferenced binary data');
    const orphanResult = verify();
    assert.notEqual(orphanResult.status, 0);
    assert.match(orphanResult.stderr, /清单未引用的数据文件/);
    fs.rmSync(orphanPath);
    const reportPath = path.join(directory, 'build/web/data/reports/debug.txt');
    fs.mkdirSync(path.dirname(reportPath));
    fs.writeFileSync(reportPath, 'unreferenced report');
    const reportResult = verify();
    assert.notEqual(reportResult.status, 0);
    assert.match(reportResult.stderr, /清单未引用的数据文件: data\/reports\/debug.txt/);
    fs.rmSync(path.dirname(reportPath), { recursive: true });
    for (const wrongBase of ['/', '/wrong-subpath/']) {
      const invalidBase = verify(wrongBase);
      assert.notEqual(invalidBase.status, 0, wrongBase);
      assert.match(invalidBase.stderr, /Service Worker 缺少离线数据资源/, wrongBase);
    }
    const canonicalPath = assets['OSM.json']!.path;
    // CLI 接入只验证代表性错误，完整矩阵在路径契约测试中运行一次。
    for (const invalidPath of [
      'https://ocrim.invalid/' + canonicalPath,
      'data/../' + canonicalPath,
      canonicalPath.replace('OSM.', 'trains.'),
    ]) {
      fs.writeFileSync(manifestPath, JSON.stringify({
        version: 1, assets: { ...assets, 'OSM.json': { ...assets['OSM.json'], path: invalidPath } },
      }));
      const invalid = verify();
      assert.notEqual(invalid.status, 0, invalidPath);
      assert.match(invalid.stderr, /发布格式/, invalidPath);
    }
    fs.writeFileSync(manifestPath, JSON.stringify({ version: 1, assets }));
    const restored = verify();
    assert.equal(restored.status, 0, restored.stderr);
    const legacyOsm = prepareVersionedBrotli('OSM.json', buildHybridRailFixture());
    fs.rmSync(path.join(directory, 'build/web', assets['OSM.json']!.path));
    fs.writeFileSync(path.join(directory, 'build/web/data', legacyOsm.asset.path), legacyOsm.compressedData);
    fs.writeFileSync(manifestPath, JSON.stringify({ version: 1, assets: {
      ...assets, 'OSM.json': { ...legacyOsm.asset, path: `data/${legacyOsm.asset.path}` },
    } }));
    const legacyWorker = await generateSW(createServiceWorkerOptions(path.join(directory, 'build/web'), '/contract-subpath/'));
    assert.deepEqual(legacyWorker.warnings, []);
    const legacyResult = verify();
    assert.equal(legacyResult.status, 0, legacyResult.stderr);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

// 数据 HTTP 边界
for (const mode of ['development', 'preview'] as const) {
  for (const base of ['/', '/data-test/']) {
    test(`Vite ${mode} serves raw Brotli data at ${base}`, async () => {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ocrim-vite-data-'));
      const data = Buffer.from(JSON.stringify({ stations: { 测试站: { pos: [120, 30] } } }));
      const compressed = brotliCompressSync(data);
      const osm = 'data/OSM.0123456789ab.bin.br';
      const olderOsm = 'data/OSM.0123456789ab.json.br';
      const trains = 'data/trains.0123456789ab.json.br';
      const localFile = 'local/private/fixture.json';
      const privateFiles = [localFile, '.' + localFile];
      const assetPaths = [osm, olderOsm, trains, 'OSM.json.br', 'trains.json.br'];
      const fixtureManifest = (osmPath: string) => ({ assets: {
        'OSM.json': { path: osmPath, hash: '0123456789ab', size: compressed.length },
        'trains.json': { path: trains, hash: '0123456789ab', size: compressed.length },
      } });
      let server: ViteDevServer | PreviewServer | undefined;
      try {
        const directory = path.join(root, mode === 'development' ? 'src/assets' : 'build/web');
        const published = path.join(root, 'local/published');
        fs.mkdirSync(path.join(directory, 'data'), { recursive: true });
        for (const assetPath of assetPaths) {
          const file = mode === 'development' && assetPath.startsWith('data/')
            ? path.join(published, assetPath.slice('data/'.length)) : path.join(directory, assetPath);
          fs.mkdirSync(path.dirname(file), { recursive: true });
          fs.writeFileSync(file, compressed);
        }
        const manifestPath = path.join(mode === 'development' ? published : path.join(directory, 'data'), 'data-manifest.json');
        fs.writeFileSync(manifestPath, JSON.stringify(fixtureManifest(osm)));
        if (mode === 'development') {
          fs.writeFileSync(path.join(published, 'report.txt'), 'local fixture');
          for (const name of privateFiles) {
            const file = path.join(root, name);
            fs.mkdirSync(path.dirname(file), { recursive: true });
            fs.writeFileSync(file, '{"privateFixture":true}');
          }
        }
        fs.writeFileSync(path.join(directory, 'app.js.br'), compressed);
        assert.equal(typeof viteConfig, 'function');
        if (typeof viteConfig !== 'function') throw new Error('Expected a Vite configuration function');
        const config = {
          ...await viteConfig({ command: 'serve', mode: 'development' }),
          configFile: false as const,
          root,
          base,
          logLevel: 'silent' as const,
          optimizeDeps: { noDiscovery: true },
          server: { host: '127.0.0.1', port: 0, strictPort: true, hmr: false as const },
          preview: { host: '127.0.0.1', port: 0, strictPort: true },
        };
        if (mode === 'development') {
          const devServer = await createServer(config);
          server = devServer;
          await devServer.listen();
        } else {
          server = await preview(config);
        }
        const address = server.httpServer?.address();
        assert.ok(address && typeof address === 'object');
        const url = (assetPath: string) => `http://127.0.0.1:${address.port}${base}${assetPath}`;
        const assertRawAsset = async (assetPath: string) => {
          // fetch 与浏览器一样自动解码 Content-Encoding；字节相等才证明数据边界正确。
          const response = await fetch(url(`${assetPath}?cache-test=1`));
          assert.equal(response.status, 200, assetPath);
          assert.equal(response.headers.get('content-type'), 'application/octet-stream', assetPath);
          const bytes = Buffer.from(await response.arrayBuffer());
          assert.deepEqual(bytes, compressed, `${assetPath} must reach the application compressed`);
          assert.deepEqual(brotliDecompressSync(bytes), data);
          const head = await fetch(url(assetPath), { method: 'HEAD' });
          assert.equal(head.status, 200);
          assert.equal(head.headers.get('content-length'), String(compressed.length));
          assert.equal((await head.arrayBuffer()).byteLength, 0);
        };
        for (const assetPath of assetPaths) {
          if (mode === 'development' && assetPath === olderOsm) continue;
          await assertRawAsset(assetPath);
        }
        const manifestUrl = url('data/data-manifest.json');
        const manifest = await fetch(manifestUrl);
        assert.match(manifest.headers.get('content-type') || '', /application\/json/);
        assert.deepEqual(await manifest.json(), fixtureManifest(osm));
        if (mode === 'development') {
          for (const name of privateFiles) {
            const privateFile = await fetch(url(name));
            assert.equal(privateFile.status, 403, name);
            await privateFile.text();
          }
          assert.equal((await fetch(url('data/report.txt'))).status, 404);
          assert.equal((await fetch(url(olderOsm))).status, 404);
          assert.equal((await fetch(url(osm), { method: 'POST' })).status, 405);

          fs.writeFileSync(manifestPath, JSON.stringify(fixtureManifest(olderOsm)));
          await assertRawAsset(olderOsm);
          assert.equal((await fetch(url(osm))).status, 404);

          // Windows 的常规文件符号链接需要额外权限，目录联接仍可用于验证目录边界。
          if (process.platform !== 'win32') {
            const assetFile = path.join(published, path.basename(olderOsm));
            fs.rmSync(assetFile);
            fs.symlinkSync(path.join(root, localFile), assetFile);
            assert.equal((await fetch(url(olderOsm))).status, 404);
          }
          fs.unlinkSync(manifestPath);
          assert.equal((await fetch(manifestUrl)).status, 404);
          await assertRawAsset('OSM.json.br');

          fs.writeFileSync(manifestPath, JSON.stringify(fixtureManifest(osm)));
          fs.renameSync(published, `${published}-regular`);
          fs.symlinkSync(`${published}-regular`, published, process.platform === 'win32' ? 'junction' : 'dir');
          assert.equal((await fetch(manifestUrl)).status, 500);
        }
        const script = await fetch(url('app.js.br'));
        assert.equal(script.headers.get('content-encoding'), 'br');
        assert.deepEqual(Buffer.from(await script.arrayBuffer()), data);
      } finally {
        await server?.close();
        fs.rmSync(root, { recursive: true, force: true });
      }
    });
  }
}

test('Vite development serves pre-bundled deps under local/cache/vite/deps while keeping private local files 403', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ocrim-vite-deps-'));
  let server: ViteDevServer | undefined;
  try {
    fs.mkdirSync(path.join(root, 'local/private'), { recursive: true });
    fs.writeFileSync(path.join(root, 'local/private/secret.json'), '{"secret":true}');
    fs.mkdirSync(path.join(root, 'local/cache'), { recursive: true });
    fs.writeFileSync(path.join(root, 'local/cache/secret.txt'), 'secret');
    fs.symlinkSync(path.resolve(import.meta.dirname, '../node_modules'), path.join(root, 'node_modules'), 'junction');
    fs.writeFileSync(path.join(root, 'index.html'), '<!doctype html><script type="module" src="/entry.js"></script>');
    fs.writeFileSync(path.join(root, 'entry.js'), "import { ref } from 'vue'; console.log(ref(1));\n");

    assert.equal(typeof viteConfig, 'function');
    if (typeof viteConfig !== 'function') throw new Error('Expected a Vite configuration function');
    const baseConfig = await viteConfig({ command: 'serve', mode: 'development' });
    server = await createServer({
      ...baseConfig,
      configFile: false,
      root,
      base: '/',
      logLevel: 'silent',
      optimizeDeps: { include: ['vue'] },
      server: { host: '127.0.0.1', port: 0, strictPort: true, hmr: false },
    });
    await server.listen();
    const address = server.httpServer?.address();
    assert.ok(address && typeof address === 'object');
    const origin = `http://127.0.0.1:${address.port}`;

    // 请求入口模块触发 Vite 预构建依赖并返回带 /local/cache/vite/deps/ 的重写导入
    const entryResponse = await fetch(`${origin}/entry.js`);
    assert.equal(entryResponse.status, 200);
    const entryCode = await entryResponse.text();
    const match = /from\s+["']([^"']*\/local\/cache\/vite\/deps\/[^"']+)["']/.exec(entryCode);
    assert.ok(match, `expected pre-bundled vue import under local/cache/vite/deps, got: ${entryCode}`);

    const depResponse = await fetch(`${origin}${match[1]!}`);
    assert.equal(depResponse.status, 200, `pre-bundled dep ${match[1]} must not be blocked with 403`);
    assert.match(depResponse.headers.get('content-type') || '', /javascript/);
    assert.ok((await depResponse.text()).length > 0);

    // 非 JS 缓存元数据、同目录私有文件及路径穿越仍保持 403
    for (const blockedPath of [
      '/local/cache/vite/deps/_metadata.json',
      '/local/cache/secret.txt',
      '/local/private/secret.json',
      '/local/cache/vite/deps/../../../private/secret.json',
    ]) {
      const response = await fetch(`${origin}${blockedPath}`);
      assert.equal(response.status, 403, `${blockedPath} must remain 403`);
      await response.text();
    }
  } finally {
    await server?.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});
