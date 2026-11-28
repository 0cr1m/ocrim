/** GTFS 时刻、日历、RailGo 资料关联和下载失败隔离；不联网。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { Readable } from 'node:stream';
import axios from 'axios';
import { baseTrain, createDatabase, zipDatabase, zipFiles } from './fixtures/cr-download.ts';
import { readGtfsArchive } from '../preprocess/lib/gtfs.ts';
import { GTFS_RELEASE_API, GTFS_REPOSITORY, crSourceTransport, type CrSourceTransport } from '../preprocess/lib/cr-sources.ts';
import { parseGtfsDownloadOptions, runDownloadCRGtfs } from '../preprocess/download/download-CR-gtfs.ts';
import { loadCoreFromPublished } from '../preprocess/lib/core-loader.ts';
import { parseRailgoTrainNumbers, withRailgoTrainNumbers } from '../preprocess/lib/railgo-train-numbers.ts';
import { getTrainDisplayName } from '../core/rules.ts';

const csv = {
  'stops.txt': 'stop_id,stop_name\nAAA,甲\nBBB,乙\nCCC,丙\n',
  'trips.txt': `trip_id,trip_short_name,service_id\n${baseTrain.code},G1,S1\n`,
  'calendar_dates.txt': 'service_id,date,exception_type\nS1,20261014,1\nS1,20261015,1\n',
  'stop_times.txt': `trip_id,stop_sequence,stop_id,arrival_time,departure_time\n${baseTrain.code},1,AAA,06:30:00,06:30:00\n${baseTrain.code},2,BBB,11:24:00,11:24:00\n`,
  'translations.txt': 'table_name,field_name,language,record_id,translation\nstops,stop_name,zh-Latn-pinyin,AAA,GTFSjia\n',
};
function archive(overrides: Record<string, string> = {}, method = 8): Buffer {
  return zipFiles(Object.entries({ ...csv, ...overrides }), method);
}
function temp(t: { after(fn: () => void): void }): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ocrim-gtfs-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}
function parse(root: string, bytes: Buffer, date = '2026-10-14') {
  const file = path.join(root, 'feed.zip'); fs.writeFileSync(file, bytes);
  return readGtfsArchive(file, date);
}
function transportFor(database: string, gtfs = archive(), downloaded: string[] = []): CrSourceTransport {
  return {
    async getJson(url) {
      if (url === GTFS_RELEASE_API) return { tag_name: 'gtfs-fixture', published_at: '2026-10-14T00:00:00Z', assets: [{
        name: 'output_gtfs.zip', browser_download_url: `${GTFS_REPOSITORY}/releases/download/gtfs-fixture/output_gtfs.zip`,
        digest: `sha256:${createHash('sha256').update(gtfs).digest('hex')}`,
      }] };
      if (url.endsWith('/api/v2/info')) return { latest_db: 66, db: '20261025' };
      assert.equal(url, 'https://gateway.zenglingkun.cn/api/v2/url/db');
      return { code: 200, url: 'https://fixture.invalid/20261025.zip?signature=secret' };
    },
    async download(url, destination) {
      downloaded.push(url.includes('output_gtfs') ? 'gtfs' : 'railgo');
      fs.writeFileSync(destination, url.includes('output_gtfs') ? gtfs : zipDatabase(fs.readFileSync(database)));
    },
  };
}

test('GTFS selects exact service dates and keeps GTFS-only trains without RailGo car data', async (t) => {
  const root = temp(t), db = path.join(root, 'source.sqlite');
  // 不读取 RailGo 时刻表或开行日：即使它们损坏/不含当天，GTFS 仍决定车次。
  createDatabase(db, [{ ...baseTrain, timetable: '{', rundays: '["20261016"]' },
    { ...baseTrain, code: 'other', number: '5801', numberFull: '["5801"]' }]);
  const zip = archive({
    'trips.txt': csv['trips.txt'] + 'gtfs-only,5801,S1\nnot-today,G3,S2\n',
    'calendar_dates.txt': csv['calendar_dates.txt'] + 'S2,20261016,1\n',
    'stop_times.txt': csv['stop_times.txt'] + 'gtfs-only,1,AAA,22:18:00,22:18:00\ngtfs-only,2,CCC,32:54:00,32:54:00\n',
  });
  const directory = path.join(root, 'project');fs.mkdirSync(directory);
  fs.writeFileSync(path.join(directory, 'train_schedule_TR.json'), '{}');
  await runDownloadCRGtfs({ directory, trainDate: '2026-10-14', transport: transportFor(db, zip) });
  const result = JSON.parse(fs.readFileSync(path.join(directory, 'train_schedule_CR.json'), 'utf8'));
  assert.deepEqual(Object.keys(result).sort(), ['5801', 'G1']);
  assert.equal(result.G1.type, 'CR400BF-S');assert.equal(result.G1.carOwner, '上海动车段');
  assert.equal(result.G1.railgoCode, baseTrain.code);
  assert.equal(result.G1.stops[0].station, '甲');assert.equal(result['5801'].type, undefined);
  assert.deepEqual(result['5801'].stops.map((s: { arrive: number }) => s.arrive), [1338, 1974]);
  assert.deepEqual(result['5801'].rundays, ['20261014', '20261015']);
  const stations = JSON.parse(fs.readFileSync(path.join(directory, 'station_info.json'), 'utf8'));
  assert.equal(stations['甲'].pinyin, 'GTFSjia');assert.equal(stations['甲'].cityName, '甲市');
  assert.equal(stations['丙'].telecode, 'CCC');assert.equal(stations['丙'].cityName, '');
  const merged = JSON.parse(fs.readFileSync(path.join(directory, 'trains-0.json'), 'utf8'));
  assert.equal(merged['CR:5801'].stops[1].stationId, 'CR:丙');
  const converted = JSON.parse(fs.readFileSync(path.join(directory, 'gtfs/2026-10-14.json'), 'utf8'));
  assert.equal(converted.metadata.matchedTrains, 1);assert.equal(converted.metadata.selectedTrainCount, 2);
  assert.deepEqual(converted.metadata.missingTrainCodes, ['gtfs-only']);
  assert.ok(!JSON.stringify(converted.metadata).includes('secret'));
});

test('GTFS handles weekly calendars, removal/addition exceptions and rejects unavailable dates', (t) => {
  const root = temp(t);
  const zip = archive({
    'calendar.txt': 'service_id,monday,tuesday,wednesday,thursday,friday,saturday,sunday,start_date,end_date\nS1,1,1,1,1,1,0,0,20261012,20261016\n',
    'calendar_dates.txt': 'service_id,date,exception_type\nS1,20261014,2\nS1,20261017,1\n',
  });
  assert.throws(() => parse(root, zip), /没有 2026-10-14/);
  const result = parse(root, zip, '2026-10-17');
  assert.deepEqual(result.schedule.G1!.rundays, ['20261012', '20261013', '20261015', '20261016', '20261017']);
  assert.throws(() => parse(root, zip, '2026-11-01'), /没有 2026-11-01/);
});

test('RailGo complete numbers supplement exact GTFS identities and survive merged schedules', async (t) => {
  const root = temp(t), db = path.join(root, 'source.sqlite'), directory = path.join(root, 'project');
  createDatabase(db, [{ ...baseTrain, numberFull: '[" G4 ","G1","G4"]' },
    { ...baseTrain, code: 'wrong-code', number: 'G2', numberFull: '["G2","G3"]' }]);
  const zip = archive({
    'trips.txt': csv['trips.txt'] + 'gtfs-only,G2,S1\n',
    'stop_times.txt': csv['stop_times.txt'] + 'gtfs-only,1,AAA,06:00:00,06:00:00\ngtfs-only,2,BBB,08:00:00,08:00:00\n',
  });
  fs.mkdirSync(directory);fs.writeFileSync(path.join(directory, 'train_schedule_TR.json'), '{}');
  await runDownloadCRGtfs({ directory, trainDate: '2026-10-14', transport: transportFor(db, zip) });
  const result = JSON.parse(fs.readFileSync(path.join(directory, 'trains-0.json'), 'utf8'));
  assert.equal(result['CR:G1'].name, 'G1');
  assert.deepEqual(result['CR:G1'].numberFull, ['G4', 'G1']);
  assert.equal(result['CR:G2'].numberFull, undefined, '同名但 code 不同的 RailGo 记录不能补充');
  assert.equal(result['CR:G1'].stops[0].arrive, 390);
  const old = { 'CR:G1': { id: 'CR:G1', name: 'G1', network: 'CR', railgoCode: baseTrain.code, route: { kept: true } } };
  const supplemented = withRailgoTrainNumbers(old, db);
  assert.deepEqual(Reflect.get(supplemented['CR:G1'], 'numberFull'), ['G4', 'G1']);
  assert.strictEqual(supplemented['CR:G1'].route, old['CR:G1'].route);
  assert.equal(Reflect.get(old['CR:G1'], 'numberFull'), undefined);
  assert.strictEqual(withRailgoTrainNumbers(old, path.join(root, 'absent.sqlite')), old);
});

test('RailGo complete numbers ignore malformed fields and preserve a missing primary number', () => {
  for (const value of [null, undefined, '', '{', '[]', '{}', '[1,"G1"]', '[" "]']) {
    assert.equal(parseRailgoTrainNumbers(value, 'G1'), undefined);
  }
  assert.deepEqual(parseRailgoTrainNumbers('["G4","G4"]', 'G1'), ['G4', 'G1']);
  assert.deepEqual(parseRailgoTrainNumbers('["G1","G4"]', 'G1/G4'), ['G1', 'G4']);
});

test('GTFS preserves long journeys, valid overnight stops, seconds, and diagnoses the shared-day midnight bug', (t) => {
  const root = temp(t);
  for (const [arrival, departure] of [['47:59:00', '24:05:00'], ['23:59:00', '24:05:00']] as const) {
    const zip = archive({ 'stop_times.txt': `trip_id,stop_sequence,stop_id,arrival_time,departure_time\n${baseTrain.code},3,CCC,53:30:30,53:03:00\n${baseTrain.code},1,AAA,17:58:00,17:58:00\n${baseTrain.code},2,BBB,${arrival},${departure}\n` });
    const result = parse(root, zip);
    assert.deepEqual(result.schedule.G1!.stops.map(({ arrive, leave }) => [arrive, leave]), [[1078, 1078], [1439, 1445], [3210.5, 3210.5]]);
    assert.equal(result.correctedArrivals.length, arrival.startsWith('47') ? 1 : 0);
  }
  assert.throws(() => parse(root, archive({ 'stop_times.txt': csv['stop_times.txt'].replace('11:24:00,11:24:00', '05:24:00,05:24:00') })), /时刻倒序/);
});

test('GTFS CSV supports BOM, commas, escaped quotes and line breaks without evaluating text', (t) => {
  const result = parse(temp(t), archive({ 'stops.txt': '\uFEFFstop_id,stop_name\r\nAAA,"甲,站"\r\nBBB,"乙""站\n大厅"\r\n' }));
  assert.deepEqual(result.schedule.G1!.stops.map((s) => s.station), ['甲,站', '乙"站大厅']);
});

test('GTFS records incomplete trains without discarding a matched train whose RailGo car is empty', async (t) => {
  const root = temp(t), db = path.join(root, 'source.sqlite'), directory = path.join(root, 'project');
  createDatabase(db, [{ ...baseTrain, car: '', carOwner: null }]);
  await runDownloadCRGtfs({ directory, trainDate: '2026-10-14', transport: transportFor(db, archive({
    'trips.txt': csv['trips.txt'] + 'incomplete,G3,S1\n',
  })) });
  const converted = JSON.parse(fs.readFileSync(path.join(directory, 'gtfs/2026-10-14.json'), 'utf8'));
  assert.equal(converted.trains.G1.type, undefined);
  assert.equal(converted.trains.G1.carOwner, undefined);
  assert.equal(converted.metadata.matchedTrains, 1);
  assert.equal(converted.metadata.trainsWithCar, 0);
  assert.deepEqual(converted.metadata.skippedTrains, [{ code: 'incomplete', number: 'G3', reason: '不足两个停站' }]);
});

test('GTFS rejects invalid references, dates, duplicate identities, stop order and malformed CSV', (t) => {
  const root = temp(t);
  for (const override of [
    { 'trips.txt': csv['trips.txt'] + `${baseTrain.code},G2,S1\n` },
    { 'trips.txt': csv['trips.txt'] + 'other,G1,S1\n', 'stop_times.txt': csv['stop_times.txt'] + csv['stop_times.txt'].split('\n').slice(1).join('\n').replaceAll(baseTrain.code, 'other') },
    { 'trips.txt': csv['trips.txt'].replace(',S1', ',unknown') },
    { 'stop_times.txt': csv['stop_times.txt'].replace(',BBB,', ',unknown,') },
    { 'stop_times.txt': csv['stop_times.txt'].replace(',2,BBB', ',1,BBB') },
    { 'stop_times.txt': csv['stop_times.txt'].replace('11:24:00', '11:99:00') },
    { 'calendar_dates.txt': csv['calendar_dates.txt'].replace('20261014', '20260230') },
    { 'calendar_dates.txt': csv['calendar_dates.txt'] + 'S1,20261014,2\n' },
    { 'stops.txt': 'stop_id,stop_name\nAAA,"unterminated' },
  ]) assert.throws(() => parse(root, archive(override)));
});

test('GTFS ignores unneeded ZIP paths and validates selected members, CRC and compression', (t) => {
  const root = temp(t);
  for (const method of [0, 8]) assert.equal(Object.keys(parse(root, archive({ '../outside.txt': 'ignored', 'shapes.txt': 'unused' }, method)).schedule).length, 1);
  const corrupt = archive({}, 0);corrupt[30 + 'stops.txt'.length] = corrupt[30 + 'stops.txt'.length]! ^ 1;
  for (const bytes of [corrupt, zipFiles([...Object.entries(csv), ['stops.txt', csv['stops.txt']]]), archive().subarray(0, 30), zipFiles([['../stops.txt', csv['stops.txt']]])]) {
    assert.throws(() => parse(root, bytes), /GTFS/);
  }
  assert.ok(!fs.existsSync(path.join(root, '../outside.txt')));
});

test('GTFS caches both verified snapshots, reselects another date offline, and refreshes both explicitly', async (t) => {
  const root = temp(t), db = path.join(root, 'source.sqlite'), directory = path.join(root, 'project');
  createDatabase(db);const downloads: string[] = [], transport = transportFor(db, archive(), downloads);
  await runDownloadCRGtfs({ directory, trainDate: '2026-10-14', transport });
  await runDownloadCRGtfs({ directory, trainDate: '2026-10-15', transport: {
    getJson: async () => assert.fail('cache must not contact server'), download: async () => assert.fail('cache must not download'),
  } });
  assert.deepEqual(downloads, ['gtfs', 'railgo']);
  await runDownloadCRGtfs({ directory, trainDate: '2026-10-15', refresh: true, transport });
  assert.deepEqual(downloads, ['gtfs', 'railgo', 'gtfs', 'railgo']);
  for (const file of ['gtfs/feed.zip', 'railgo/railgo.sqlite']) {
    const target = path.join(directory, file), bytes = fs.readFileSync(target);fs.appendFileSync(target, 'damage');
    await assert.rejects(runDownloadCRGtfs({ directory, trainDate: '2026-10-15', transport }), /缓存校验失败/);
    fs.writeFileSync(target, bytes);
  }
});

test('GTFS source, checksum, calendar and RailGo failures leave existing caches and outputs intact', async (t) => {
  const root = temp(t), db = path.join(root, 'source.sqlite'), directory = path.join(root, 'project');
  createDatabase(db);const transport = transportFor(db);
  await runDownloadCRGtfs({ directory, trainDate: '2026-10-14', transport });
  const files = ['gtfs/feed.zip', 'gtfs/source.json', 'gtfs/2026-10-14.json', 'railgo/railgo.sqlite', 'railgo/source.json', 'train_schedule_CR.json', 'station_info.json', 'train-date.json'];
  const before = files.map((file) => fs.readFileSync(path.join(directory, file)));
  const invalidDb = path.join(root, 'invalid.sqlite');fs.writeFileSync(invalidDb, 'not SQLite');
  const cases: CrSourceTransport[] = [
    transportFor(db, archive({ 'calendar_dates.txt': 'service_id,date,exception_type\nS1,20261016,1\n' })),
    transportFor(db, archive({ 'stop_times.txt': csv['stop_times.txt'].replace('11:24:00', '11:99:00') })),
    transportFor(invalidDb),
    { ...transport, download: async () => { throw new Error('interrupted'); } },
    { ...transport, download: async (_url, dest) => { fs.writeFileSync(dest, 'invalid checksum'); } },
    { ...transport, getJson: async (url) => url === GTFS_RELEASE_API ? { tag_name: 'bad', published_at: '2026-10-14', assets: [] } : transport.getJson(url) },
    { ...transport, getJson: async (url) => url.endsWith('/info') ? { latest_db: 66, db: '20260230' } : transport.getJson(url) },
    { ...transport, getJson: async (url) => url.endsWith('/url/db') ? { code: 200, url: 'http://fixture.invalid/20261025.zip' } : transport.getJson(url) },
  ];
  for (const failing of cases) {
    await assert.rejects(runDownloadCRGtfs({ directory, refresh: true, trainDate: '2026-10-14', transport: failing }));
    files.forEach((file, i) => assert.deepEqual(fs.readFileSync(path.join(directory, file)), before[i]));
    for (const source of ['gtfs', 'railgo']) assert.ok(!fs.readdirSync(path.join(directory, source)).some((n) => n.startsWith('.download-')));
  }
});

test('GTFS CLI validates inputs and preserves the legacy command as the combined downloader', () => {
  for (const args of [[], ['--projectname=../bad'], ['--projectname=demo', '--train-date=2026-02-30'], ['--projectname=demo', '--database=old']]) {
    assert.throws(() => parseGtfsDownloadOptions(args), /Usage: npm run download-CR:gtfs/);
  }
  assert.equal(parseGtfsDownloadOptions(['--projectname=demo', '--train-date=2026-10-14', '--refresh'])?.refresh, true);
});

test('CR transport retries transient resets, removes partial files, and leaves auth failures and existing files intact', async (t) => {
  const root = temp(t), destination = path.join(root, 'download.zip');
  let calls = 0;
  const reset = () => Object.assign(new Error('connection reset'), { code: 'ECONNRESET' });
  const get = t.mock.method(axios, 'get', async (): Promise<{ data: unknown }> => {
    calls++;
    if (calls === 1) throw reset();
    return { data: { version: 1 } };
  });
  assert.deepEqual(await crSourceTransport.getJson('https://fixture.invalid/info'), { version: 1 });
  assert.equal(calls, 2);
  calls = 0;
  get.mock.mockImplementation(async () => {
    calls++;
    return { data: calls === 1 ? Readable.from((async function* () { yield Buffer.from('partial'); throw reset(); })()) : Readable.from(['complete']) };
  });
  await crSourceTransport.download('https://fixture.invalid/file', destination);
  assert.equal(calls, 2);assert.equal(fs.readFileSync(destination, 'utf8'), 'complete');
  await assert.rejects(crSourceTransport.download('https://fixture.invalid/file', destination), /下载失败/);
  assert.equal(fs.readFileSync(destination, 'utf8'), 'complete');
  calls = 0;
  get.mock.mockImplementation(async () => { calls++;throw Object.assign(new Error('denied'), { isAxiosError: true, response: { status: 403 } }); });
  await assert.rejects(crSourceTransport.getJson('https://fixture.invalid/info'), /元数据获取失败/);
  assert.equal(calls, 1);
});

test('GTFS CLI dispatch, merged identities, complete preprocess and self-check preserve car and OSM route', async (t) => {
  const root = temp(t), db = path.join(root, 'source.sqlite'), directory = path.join(root, 'local/projects/demo');
  createDatabase(db, [{ ...baseTrain, numberFull: '["G1","G4"]' }]);await runDownloadCRGtfs({ directory, trainDate: '2026-10-14', transport: transportFor(db) });
  fs.writeFileSync(path.join(directory, 'train_schedule_TR.json'), '{}');
  fs.writeFileSync(path.join(directory, 'data-process-0.json'), JSON.stringify({ metadata: { dataFetchDate: '2026-10-15' }, areas: [{ name: '中国', elements: [
    { type: 'node', id: 1, lon: 116, lat: 39, tags: { railway: 'station', name: '甲站' } },
    { type: 'node', id: 2, lon: 116.01, lat: 39, tags: { railway: 'station', name: '乙站' } },
    { type: 'node', id: 3, lon: 116, lat: 39 }, { type: 'node', id: 4, lon: 116.005, lat: 39 }, { type: 'node', id: 5, lon: 116.01, lat: 39 },
    { type: 'way', id: 10, nodes: [3, 4, 5], tags: { railway: 'rail', name: '测试线', maxspeed: '350', passenger: 'yes' } },
  ] }] }));
  const entry = fileURLToPath(new URL('../preprocess/pipeline/run.ts', import.meta.url));
  const run = (args: string[]) => spawnSync(process.execPath, ['--import', import.meta.resolve('tsx'), entry, '--projectname=demo', ...args], { cwd: root, encoding: 'utf8', timeout: 30000 });
  const download = run(['--download-cr=gtfs', '--train-date=2026-10-15', '--download-only']);
  assert.equal(download.status, 0, download.stderr);
  assert.ok(!fs.existsSync(path.join(directory, 'data-process-1.json')));
  const inputs = fs.readdirSync(directory).sort();
  const kept = run(['--download-cr=railgo', '--train-date=2026-10-15', '--brotli-quality=9', '--keep-intermediate']);
  assert.equal(kept.status, 0, kept.stderr + kept.stdout);
  assert.deepEqual(fs.readdirSync(directory).sort(), [...inputs,
    'data-process-1.json', 'data-process-2.json', 'data-process-2-near-points-different-ways.json',
    'data-process-3.json', 'data-process-4.json', 'data-process-5.json', 'trains-1.json',
  ].sort());

  fs.writeFileSync(path.join(directory, 'trains-1.json.95516418-8647-4ed4-a3f5-a017850f15f4.tmp'), 'partial');
  const full = run([]);
  assert.equal(full.status, 0, full.stderr + full.stdout);
  assert.match(full.stdout, /Brotli quality: 11/);
  assert.deepEqual(fs.readdirSync(directory).sort(), inputs);

  const published = path.join(root, 'local/published');
  const core = await loadCoreFromPublished({ baseDir: published });
  const train = core.trains!.trainsMap.get('CR:G1')!;
  assert.deepEqual(train.numberFull, ['G1', 'G4']);
  assert.equal(getTrainDisplayName(train.name, train.numberFull), 'G1/G4');
  assert.deepEqual(core.trains!.trainIdsByName.get('G4'), ['CR:G1']);
  assert.equal(train.type, 'CR400BF-S');assert.ok(train.route);
  assert.ok(Reflect.get(train, '__temporaryRailgoGeometry'));
  for (const check of ['self-check2.ts', 'self-check3.ts']) {
    const checked = spawnSync(process.execPath, ['--import', import.meta.resolve('tsx'), fileURLToPath(new URL(`../preprocess/validation/${check}`, import.meta.url))], { cwd: root, encoding: 'utf8', timeout: 20000 });
    assert.equal(checked.status, 0, checked.stderr + checked.stdout);
  }

  const publishedFiles = fs.readdirSync(published).sort();
  const manifest = fs.readFileSync(path.join(published, 'data-manifest.json'));
  fs.writeFileSync(path.join(directory, 'trains-0.json'), 'invalid');
  const failed = run([]);
  assert.equal(failed.status, 1, failed.stderr + failed.stdout);
  assert.match(failed.stdout, /Writing .*data-process-2\.json/);
  assert.deepEqual(fs.readdirSync(directory).sort(), inputs);
  assert.deepEqual(fs.readdirSync(published).sort(), publishedFiles);
  assert.deepEqual(fs.readFileSync(path.join(published, 'data-manifest.json')), manifest);
});
