/** RailGo 补充快照的 ZIP 校验及临时参考几何。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { baseTrain, createDatabase, zipDatabase } from './fixtures/cr-download.ts';
import { extractRailgoDatabase } from '../preprocess/lib/railgo-archive.ts';
import { readTemporaryRailgoGeometry, withTemporaryRailgoGeometry } from '../preprocess/lib/temporary-railgo-geometry.ts';
test('TEMP_RAILGO_GEOMETRY projects GCJ-02 paths, ignores unusable geometry and preserves OSM routes', (t) => {
  const geometry = readTemporaryRailgoGeometry('[[116.404,39.915],[116.414,39.925]]');
  assert.ok(geometry);
  // 已知北京 GCJ/WGS 对照点；容差 2m，避免把 GCJ 经纬度直接当作 WGS 投影。
  const wgsLon = 116.3977555, wgsLat = 39.9135957;
  const expectedX = 6378137 * wgsLon * Math.PI / 180;
  const expectedY = 6378137 * Math.log(Math.tan(Math.PI / 4 + wgsLat * Math.PI / 360));
  assert.ok(Math.hypot(geometry.coordinates[0]![0] - expectedX, geometry.coordinates[0]![1] - expectedY) < 2);
  const outsideChina = readTemporaryRailgoGeometry('[[0,0],[1,1]]')!;
  assert.ok(Math.abs(outsideChina.coordinates[0]![0]) < 0.1);
  assert.ok(Math.abs(outsideChina.coordinates[0]![1]) < 0.1);
  for (const raw of [null, '', '{', 'null', '[]', '[[1,2]]', '[[1,2],[1,2]]', '[[1,2],[181,3]]',
    '[[1,2],[2,90]]', '[[1,2],[null,3],[4,5]]', '[[1,2],["2",3]]']) assert.equal(readTemporaryRailgoGeometry(raw), null);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ocrim-railgo-geometry-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const database = path.join(root, 'railgo.sqlite');
  createDatabase(database);
  const route = { paths: [[[0, 0]]], dists: [1] };
  const original = { metadata: {}, 'CR:G1': { network: 'CR', railgoCode: baseTrain.code, route },
    'TR:1': { network: 'TR', railgoCode: baseTrain.code }, 'CR:missing': { network: 'CR', railgoCode: 'missing' } };
  assert.strictEqual(withTemporaryRailgoGeometry(original, path.join(root, 'absent.sqlite')), original);
  const enriched = withTemporaryRailgoGeometry(original, database);
  const train = enriched['CR:G1'] as Record<string, unknown>;
  assert.ok(train.__temporaryRailgoGeometry);
  assert.strictEqual(train.route, route);
  assert.equal('__temporaryRailgoGeometry' in original['CR:G1'], false);
  assert.strictEqual(enriched['TR:1'], original['TR:1']);
  assert.strictEqual(enriched['CR:missing'], original['CR:missing']);
});

test('RailGo ZIP extraction accepts stored/deflate and rejects duplicate, missing, truncated and corrupt members', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ocrim-railgo-zip-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const bytes = Buffer.from('SQLite format 3\0fixture');
  for (const method of [0, 8]) {
    const archive = path.join(root, `valid-${method}.zip`);
    const database = path.join(root, `valid-${method}.sqlite`);
    fs.writeFileSync(archive, zipDatabase(bytes, ['railgo.sqlite', '../outside.sqlite'], method));
    await extractRailgoDatabase(archive, database);
    assert.deepEqual(fs.readFileSync(database), bytes);
    assert.ok(!fs.existsSync(path.join(root, '../outside.sqlite')));
  }
  const corrupt = zipDatabase(bytes, ['railgo.sqlite'], 0);
  const corruptOffset = 30 + 'railgo.sqlite'.length;
  corrupt[corruptOffset] = corrupt[corruptOffset]! ^ 1;
  for (const [index, zip] of [zipDatabase(bytes, ['../railgo.sqlite']), zipDatabase(bytes, ['railgo.sqlite', 'railgo.sqlite']), corrupt,
    zipDatabase(bytes).subarray(0, 40)].entries()) {
    const archive = path.join(root, `invalid-${index}.zip`);
    fs.writeFileSync(archive, zip);
    await assert.rejects(extractRailgoDatabase(archive, path.join(root, `invalid-${index}.sqlite`)));
  }
});
