/** 分发边界：实际 bundle/Worker 的许可完整保留，未使用的工具包不混入声明。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { build } from 'vite';
import { collectThirdPartyNotices, createThirdPartyNoticesPlugins } from '../scripts/third-party-notices.mts';

const root = path.resolve(import.meta.dirname, '..');

test('notices preserve both licenses, NOTICE and module copyright without including unused dependencies', t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ocrim-notices-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const dependency = path.join(directory, 'node_modules/dual-license');
  fs.mkdirSync(dependency, { recursive: true });
  fs.writeFileSync(path.join(dependency, 'package.json'), JSON.stringify({ name: 'dual-license', version: '1.2.3', license: 'MIT OR Apache-2.0' }));
  fs.writeFileSync(path.join(dependency, 'LICENSE-MIT'), 'complete MIT text');
  fs.writeFileSync(path.join(dependency, 'LICENSE-APACHE'), 'complete Apache text');
  fs.writeFileSync(path.join(dependency, 'NOTICE'), 'required upstream attribution');
  fs.mkdirSync(path.join(dependency, 'nested'));
  fs.writeFileSync(path.join(dependency, 'nested/package.json'), '{"type":"module"}');
  const moduleId = path.join(dependency, 'nested/index.js');
  fs.writeFileSync(moduleId, '/* Copyright 2026 Example contributors */ export const value = 1;');
  const unused = path.join(directory, 'node_modules/unused-tool');
  fs.mkdirSync(unused, { recursive: true });
  fs.writeFileSync(path.join(unused, 'package.json'), '{"name":"unused-tool","version":"1.0.0"}');
  fs.writeFileSync(path.join(unused, 'LICENSE'), 'unused tool license');

  const notices = collectThirdPartyNotices(directory, [moduleId, moduleId + '?commonjs-entry', '\0virtual-module']);
  assert.match(notices, /dual-license@1\.2\.3 \(MIT OR Apache-2\.0\)/);
  for (const expected of ['complete MIT text', 'complete Apache text', 'required upstream attribution', 'Copyright 2026 Example contributors']) {
    assert.ok(notices.includes(expected), expected);
  }
  assert.equal(notices.match(/dual-license@/g)?.length, 1);
  assert.equal(notices.includes('unused tool license'), false);
  assert.equal(notices.includes(directory), false);
  fs.unlinkSync(path.join(dependency, 'LICENSE-MIT'));
  fs.unlinkSync(path.join(dependency, 'LICENSE-APACHE'));
  assert.throws(() => collectThirdPartyNotices(directory, [moduleId]), /Missing license text.*dual-license@1\.2\.3/);
});

test('Web build includes Worker, WASM, static icon and generated Workbox runtime notices with its own license', async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ocrim-notices-build-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  fs.symlinkSync(path.join(root, 'node_modules'), path.join(directory, 'node_modules'), process.platform === 'win32' ? 'junction' : 'dir');
  fs.writeFileSync(path.join(directory, 'index.html'), '<div id="app"></div><script type="module" src="/main.js"></script>');
  fs.writeFileSync(path.join(directory, 'main.js'), 'import { createApp } from "vue"; createApp({ template: "license fixture" }).mount("#app"); new Worker(new URL("./worker.js", import.meta.url), { type: "module" });');
  fs.writeFileSync(path.join(directory, 'worker.js'), 'import Queue from "fastpriorityqueue"; import brotli from "brotli-dec-wasm"; globalThis.onmessage = () => globalThis.postMessage([new Queue().size, brotli]);');
  const notices = createThirdPartyNoticesPlugins(root, { staticResources: true, serviceWorker: true });
  await build({ configFile: false, root: directory, publicDir: false, logLevel: 'silent', plugins: [notices.main], worker: { plugins: notices.worker }, build: { outDir: 'dist' } });
  const output = path.join(directory, 'dist');
  assert.equal(fs.readFileSync(path.join(output, 'LICENSE.txt'), 'utf8'), fs.readFileSync(path.join(root, 'LICENSE'), 'utf8'));
  const text = fs.readFileSync(path.join(output, 'THIRD_PARTY_NOTICES.txt'), 'utf8');
  for (const expected of ['@vue/runtime-dom@', 'fastpriorityqueue@', 'brotli-dec-wasm@', 'LICENSE-MIT.txt', 'LICENSE-Apache.txt', 'workbox-precaching@', 'workbox-core@', 'workbox-routing@', 'workbox-strategies@', 'Copyright 2018 Google LLC', 'Lucide Icons and Contributors', 'Cole Bemis', 'Dropbox, Inc.', 'tdxlogo.png']) {
    assert.ok(text.includes(expected), expected);
  }
  assert.equal(text.includes('workbox-build@'), false);
  assert.equal(text.includes('typescript@'), false);
  assert.equal(text.includes(path.join(root, 'local')), false);
});

test('a Brotli package update cannot silently reuse an older WASM dependency license snapshot', t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ocrim-wasm-notices-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const dependency = path.join(directory, 'node_modules/brotli-dec-wasm');
  fs.mkdirSync(dependency, { recursive: true });
  fs.mkdirSync(path.join(directory, 'licenses'));
  fs.writeFileSync(path.join(dependency, 'package.json'), '{"name":"brotli-dec-wasm","version":"99.0.0","license":"MIT"}');
  fs.writeFileSync(path.join(dependency, 'LICENSE'), 'MIT text');
  const moduleId = path.join(dependency, 'index.js');
  fs.writeFileSync(moduleId, 'export const value = 1;');
  fs.writeFileSync(path.join(directory, 'licenses/brotli-wasm.txt'), 'Package: brotli-dec-wasm@2.3.2\n');
  assert.throws(() => collectThirdPartyNotices(directory, [moduleId]), /Update licenses\/brotli-wasm\.txt for brotli-dec-wasm@99\.0\.0/);
});
