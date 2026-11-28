/** 磁盘布局：构建清理不删除来源或环境，发布数据与静态源码独立。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { build } from 'vite';
import { resolveRepositoryPaths, STATIC_ASSETS_DIRECTORY, WEB_BUILD_DIRECTORY } from '../config/paths.mts';
import { publishedDataPlugin } from '../config/published-data.mts';
import { cleanBuild } from '../scripts/clean.mts';

test('clean removes both builds and preserves local projects, publication, environment and source', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ocrim-layout-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const paths = resolveRepositoryPaths(root);
  const retained = [path.join(paths.projects, 'demo/source.json'), path.join(paths.published, 'data-manifest.json'),
    path.join(paths.env, '.env.local'), path.join(paths.assets, 'icon.svg')];
  for (const file of [path.join(paths.web, 'index.html'), path.join(paths.core, 'index.js'), ...retained]) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, 'retained fixture');
  }
  cleanBuild(root);
  assert.equal(fs.existsSync(paths.build), false);
  for (const file of retained) assert.equal(fs.readFileSync(file, 'utf8'), 'retained fixture');
});

test('Vite copies only the manifest and referenced publication data', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ocrim-layout-build-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const paths = resolveRepositoryPaths(root);
  for (const directory of [paths.published, paths.projects, paths.env, path.join(paths.assets, 'img')]) {
    fs.mkdirSync(directory, { recursive: true });
  }
  const bytes = Buffer.from([0x8b, 0, 0xff, 0x41]);
  const hash = '0123456789ab';
  const osm = `OSM.${hash}.bin.br`;
  const trains = `trains.${hash}.json.br`;
  const manifest = JSON.stringify({ assets: {
    'OSM.json': { path: `data/${osm}`, hash, size: bytes.length },
    'trains.json': { path: `data/${trains}`, hash, size: bytes.length },
  } });
  for (const file of [osm, trains, 'trains.000000000000.json.br']) {
    fs.writeFileSync(path.join(paths.published, file), bytes);
  }
  fs.writeFileSync(path.join(paths.published, 'data-manifest.json'), manifest);
  fs.mkdirSync(path.join(paths.published, 'reports'));
  fs.writeFileSync(path.join(paths.published, 'reports/debug.txt'), 'private fixture');
  fs.writeFileSync(path.join(paths.projects, 'source.json'), 'source data');
  fs.writeFileSync(path.join(paths.env, '.env.local'), 'LOCAL_TEST=value');
  fs.writeFileSync(path.join(paths.assets, 'img/icon.svg'), '<svg/>');
  fs.writeFileSync(path.join(root, 'index.html'), '<!doctype html><title>fixture</title>');
  await build({ configFile: false, root, publicDir: STATIC_ASSETS_DIRECTORY, logLevel: 'silent', plugins: [publishedDataPlugin()], build: { outDir: WEB_BUILD_DIRECTORY } });
  const output = path.join(paths.web, 'data');
  assert.deepEqual(fs.readdirSync(output).sort(), ['data-manifest.json', osm, trains].sort());
  assert.deepEqual(fs.readFileSync(path.join(output, osm)), bytes);
  assert.deepEqual(fs.readFileSync(path.join(output, trains)), bytes);
  assert.equal(fs.readFileSync(path.join(output, 'data-manifest.json'), 'utf8'), manifest);
  assert.equal(fs.readFileSync(path.join(paths.web, 'img/icon.svg'), 'utf8'), '<svg/>');
  assert.equal(fs.existsSync(path.join(paths.web, 'local')), false);
  assert.equal(fs.existsSync(path.join(root, 'public')), false);
  assert.equal(fs.readFileSync(path.join(paths.projects, 'source.json'), 'utf8'), 'source data');
});
