/** RailGo 独立时刻表、快照 ZIP 校验及临时参考几何。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { baseTrain, createDatabase, zipDatabase } from './fixtures/cr-download.ts';
import { runDownloadCRRailgo } from '../preprocess/download/download-CR-railgo.ts';
import { prepareCrSource } from '../preprocess/lib/cr-sources.ts';
import { extractRailgoDatabase } from '../preprocess/lib/railgo-archive.ts';
import { parseRailgoTrainNumbers, withRailgoTrainNumbers } from '../preprocess/lib/railgo-train-numbers.ts';
import { readTemporaryRailgoGeometry, withTemporaryRailgoGeometry } from '../preprocess/lib/temporary-railgo-geometry.ts';

test('RailGo complete numbers match their exact codes and preserve legacy train identities', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ocrim-railgo-numbers-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const database = path.join(root, 'source.sqlite');
  createDatabase(database, [{ ...baseTrain, numberFull: '[" G4 ","G1","G4"]' }]);
  const old = {
    'CR:G1': { id: 'CR:G1', name: 'G1', network: 'CR', railgoCode: baseTrain.code, route: { kept: true } },
    'CR:other': { name: 'G1', network: 'CR', railgoCode: 'unknown' },
  };
  const result = withRailgoTrainNumbers(old, database);
  assert.deepEqual(Reflect.get(result['CR:G1'], 'numberFull'), ['G4', 'G1']);
  assert.strictEqual(result['CR:G1'].route, old['CR:G1'].route);
  assert.strictEqual(result['CR:other'], old['CR:other']);
  assert.equal(Reflect.get(old['CR:G1'], 'numberFull'), undefined);
  assert.strictEqual(withRailgoTrainNumbers(old, path.join(root, 'absent.sqlite')), old);
  for (const value of [null, undefined, '', '{', '[]', '{}', '[1,"G1"]', '[" "]']) {
    assert.equal(parseRailgoTrainNumbers(value, 'G1'), undefined);
  }
  assert.deepEqual(parseRailgoTrainNumbers('["G4","G4"]', 'G1'), ['G4', 'G1']);
  assert.deepEqual(parseRailgoTrainNumbers('["G1","G4"]', 'G1/G4'), ['G1', 'G4']);
});

test('RailGo uses its own service days, overnight stops and verified cache through the CLI', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ocrim-railgo-schedule-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const directory = path.join(root, 'local/projects/demo');
  const database = path.join(root, 'source.sqlite');
  createDatabase(database, [{
    ...baseTrain, numberFull: '["G1","G2"]',
    timetable: JSON.stringify([
      { station: '甲站', stationTelecode: 'AAA', day: 0, arrive: '23:00', depart: '23:00' },
      { station: '乙站', stationTelecode: 'BBB', day: 1, arrive: '23:58', depart: '00:04', runTime: 58 },
      { station: '丙站', stationTelecode: 'CCC', day: 1, arrive: '00:30', depart: '00:30' },
    ]),
  }, { ...baseTrain, code: 'not-today', number: 'G3', numberFull: '["G3"]', rundays: '["20261016"]' }]);
  fs.mkdirSync(directory, { recursive: true });
  fs.writeFileSync(path.join(directory, 'train_schedule_TR.json'), '{}');
  const transport = {
    getJson: async (url: string) => url.endsWith('/info') ? { latest_db: 64, db: '20261011' }
      : { code: 200, url: 'https://fixture.invalid/20261011.zip' },
    download: async (_url: string, destination: string) => fs.writeFileSync(destination, zipDatabase(fs.readFileSync(database))),
  };
  await runDownloadCRRailgo({ directory, trainDate: '2026-10-14', transport });
  const entry = fileURLToPath(new URL('../preprocess/pipeline/run.ts', import.meta.url));
  const cli = spawnSync(process.execPath, ['--import', import.meta.resolve('tsx'), entry,
    '--projectname=demo', '--download-cr=railgo', '--train-date=2026-10-15', '--download-only'],
  { cwd: root, encoding: 'utf8', timeout: 15000 });
  assert.equal(cli.status, 0, cli.stderr + cli.stdout);
  assert.equal(fs.existsSync(path.join(directory, 'gtfs')), false);
  const output = path.join(directory, 'trains-0.json');
  const merged = JSON.parse(fs.readFileSync(output, 'utf8'));
  assert.deepEqual(merged['CR:G1/G2'].numberFull, ['G1', 'G2']);
  assert.equal(merged['CR:G1/G2'].stops[1].cityName, '乙市');
  assert.equal(merged['CR:G1/G2'].stops[1].arrive, 1438);
  assert.equal(merged['CR:G1/G2'].stops[1].leave, 1444);
  assert.deepEqual(merged['CR:G3'].rundays, ['20261016']);
  assert.equal(merged.metadata.trainScheduleDate, '2026-10-15');
  await assert.rejects(runDownloadCRRailgo({ directory, trainDate: '2026-10-20', refresh: true, transport }), /没有 2026-10-20/);
  assert.deepEqual(JSON.parse(fs.readFileSync(output, 'utf8')), merged);
});

test('RailGo preserves disjoint multi-variant schedules for the same train number across dates', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ocrim-railgo-variants-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const directory = path.join(root, 'project');
  const database = path.join(root, 'source.sqlite');
  createDatabase(database, [
    {
      ...baseTrain,
      code: 'g13-old',
      number: 'G13',
      numberFull: '["G13"]',
      rundays: '["20261014","20261015"]',
      timetable: JSON.stringify([
        { station: '甲站', stationTelecode: 'AAA', day: 0, arrive: '08:00', depart: '08:00' },
        { station: '乙站', stationTelecode: 'BBB', day: 0, arrive: '09:00', depart: '09:00', runTime: 60 },
      ]),
    },
    {
      ...baseTrain,
      code: 'g13-new',
      number: 'G13',
      numberFull: '["G13"]',
      rundays: '["20261016","20261017"]',
      timetable: JSON.stringify([
        { station: '甲站', stationTelecode: 'AAA', day: 0, arrive: '08:15', depart: '08:15' },
        { station: '丙站', stationTelecode: 'CCC', day: 0, arrive: '09:45', depart: '09:45', runTime: 90 },
      ]),
    },
  ]);
  fs.mkdirSync(directory, { recursive: true });
  fs.writeFileSync(path.join(directory, 'train_schedule_TR.json'), '{}');
  const transport = {
    getJson: async (url: string) => url.endsWith('/info') ? { latest_db: 64, db: '20261011' }
      : { code: 200, url: 'https://fixture.invalid/20261011.zip' },
    download: async (_url: string, destination: string) => fs.writeFileSync(destination, zipDatabase(fs.readFileSync(database))),
  };
  await runDownloadCRRailgo({ directory, trainDate: '2026-10-14', transport });
  const merged = JSON.parse(fs.readFileSync(path.join(directory, 'trains-0.json'), 'utf8'));
  assert.equal(merged['CR:G13'].id, 'CR:G13');
  assert.deepEqual(merged['CR:G13'].rundays, ['20261014', '20261015']);
  assert.equal(merged['CR:G13#2'].id, 'CR:G13');
  assert.equal(merged['CR:G13#2'].name, 'G13');
  assert.deepEqual(merged['CR:G13#2'].rundays, ['20261016', '20261017']);
});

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

test('RailGo download URL retries transient invalid payloads and sanitizes error diagnostics', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ocrim-railgo-retry-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const database = path.join(root, 'source.sqlite');
  createDatabase(database);
  const archiveBytes = zipDatabase(fs.readFileSync(database));
  let downloadCalls = 0;
  const retryingTransport = {
    getJson: async (url: string) => {
      if (url.endsWith('/info')) return { latest_db: 72, db: '20261206' };
      downloadCalls++;
      if (downloadCalls === 1) return { code: 101, msg: '接口访问错误: Read timed out.' };
      if (downloadCalls === 2) return { code: 503, message: 'upstream busy' };
      if (downloadCalls === 3) return '<html>temporarily unavailable</html>';
      return { code: 200, url: 'https://fixture.invalid/20261206.zip' };
    },
    download: async (_url: string, destination: string) => fs.writeFileSync(destination, archiveBytes),
  };
  const prepared = await prepareCrSource(root, 'railgo', true, retryingTransport, 0);
  prepared.cleanup();
  assert.equal(downloadCalls, 4);

  let permanentCalls = 0;
  const deniedTransport = {
    getJson: async (url: string) => {
      if (url.endsWith('/info')) return { latest_db: 72, db: '20261206' };
      permanentCalls++;
      return { code: 403, msg: 'blocked https://secret.invalid/token?sig=abc', url: 'https://signed.invalid/secret?sig=xyz' };
    },
    download: async () => assert.fail('must not download on invalid response'),
  };
  await assert.rejects(
    prepareCrSource(root, 'railgo', true, deniedTransport, 0),
    (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.match(error.message, /RailGo 官方下载地址响应无效/);
      assert.match(error.message, /code=403/);
      assert.match(error.message, /message="blocked \[url\]"/);
      assert.ok(!error.message.includes('secret.invalid'));
      assert.ok(!error.message.includes('signed.invalid'));
      return true;
    },
  );
  assert.equal(permanentCalls, 1);
});
