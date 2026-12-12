/** 下载任务的解析、重试、缓存提交、失败清理与任务隔离。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fetchArrayFromCache, runDownloadTR } from '../preprocess/download/download-TR.ts';
import { OSM_PLATFORM_DATA_VERSION } from '../preprocess/lib/osm-station-tags.ts';
import { PassThrough, Readable } from 'node:stream';
import { downloadFile, runDownloadOSMOsmium } from '../preprocess/download/download-OSM-osmium.ts';
import axios from 'axios';
import { fetchUrl } from '../preprocess/lib/netutils.ts';

// 台湾时刻表缓存
/** 原始时刻表仅接受有 string 车次名称的数组元素。 */
function isTrain(value: unknown): value is { train: string } {
  return value !== null && typeof value === 'object' && 'train' in value && typeof value.train === 'string';
}

test('TR raw cache validates arrays once and only fetches again for damaged or invalid cached data', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ocrim-tr-cache-'));
  let calls = 0;
  let validations = 0;
  const guard = (value: unknown): value is { train: string } => {
    validations += 1;
    return isTrain(value);
  };
  const request = async () => {
    calls += 1;
    return { status: 200, data: [{ train: '1' }] };
  };
  try {
    fs.mkdirSync(path.join(directory, 'downloads'));
    const readCache = () => fetchArrayFromCache('TRA.tmp.json', 'https://fixture.invalid/TRA', guard, 'train', { directory: path.join(directory, 'downloads'), request });
    assert.deepEqual(await readCache(), [{ train: '1' }]);
    assert.equal(validations, 1);
    assert.deepEqual(await readCache(), [{ train: '1' }]);
    assert.equal(validations, 2);
    assert.equal(calls, 1);
    for (const invalid of ['{', '[{"train":1}]', '{"train":"1"}']) {
      fs.writeFileSync(path.join(directory, 'downloads/TRA.tmp.json'), invalid);
      assert.deepEqual(await readCache(), [{ train: '1' }]);
    }
    assert.equal(calls, 4);
    assert.deepEqual(fs.readdirSync(path.join(directory, 'downloads')), ['TRA.tmp.json']);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('TR rejects non-array remote data and cleans temporary files after a failed cache commit', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ocrim-tr-write-'));
  const originalWrite = fs.writeFileSync;
  const originalRename = fs.renameSync;
  let data: unknown = { train: '1' };
  let calls = 0;
  const request = async () => {
    calls += 1;
    return { status: 200, data };
  };
  try {
    fs.mkdirSync(path.join(directory, 'downloads'));
    const readCache = () => fetchArrayFromCache('TRA.tmp.json', 'https://fixture.invalid/TRA', isTrain, 'train', { directory: path.join(directory, 'downloads'), request });
    await assert.rejects(readCache(), /must contain a valid .* array/);
    assert.deepEqual(fs.readdirSync(path.join(directory, 'downloads')), []);
    data = [{ train: '1' }];
    for (const failure of ['write', 'rename'] as const) {
      const storageError = new Error(`${failure} failed`);
      if (failure === 'write') {
        fs.writeFileSync = (...args) => {
          originalWrite(...args);
          throw storageError;
        };
      } else {
        fs.renameSync = () => { throw storageError; };
      }
      await assert.rejects(readCache(), (error) => error === storageError);
      assert.deepEqual(fs.readdirSync(path.join(directory, 'downloads')), []);
      fs.writeFileSync = originalWrite;
      fs.renameSync = originalRename;
    }
    assert.deepEqual(await readCache(), [{ train: '1' }]);
    assert.deepEqual(await readCache(), [{ train: '1' }]);
    assert.equal(calls, 4);
  } finally {
    fs.writeFileSync = originalWrite;
    fs.renameSync = originalRename;
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

// OSM 下载失败清理
test('osmium local stream and rename errors reject without retrying the request or leaving partial PBF files', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ocrim-osmium-write-'));
  const originalCreateStream = fs.createWriteStream;
  const originalRename = fs.renameSync;
  const destination = path.join(directory, 'map.osm.pbf');
  let calls = 0;
  const wait = async () => { throw new Error('unexpected download retry'); };
  const request: NonNullable<Parameters<typeof downloadFile>[3]['request']> = async (_url, options) => {
    assert.equal(options.headers['User-Agent'], 'ocrim/1.0');
    calls += 1;
    return { data: Readable.from([Buffer.from('valid PBF')]), headers: {} };
  };
  try {
    for (const failure of ['write', 'rename', 'open', 'close'] as const) {
      const storageError = new Error(`${failure} failed`);
      if (failure === 'write') {
        fs.createWriteStream = (...args) => {
          const output = originalCreateStream(...args);
          output._write = (_chunk, _encoding, callback) => callback(storageError);
          return output;
        };
      } else if (failure === 'rename') {
        fs.renameSync = () => { throw storageError; };
      } else if (failure === 'open') {
        fs.createWriteStream = () => { throw storageError; };
      } else {
        fs.createWriteStream = (...args) => {
          const output = originalCreateStream(...args);
          const destroy = output._destroy.bind(output);
          output._destroy = (error, callback) => destroy(error, () => callback(storageError));
          return output;
        };
      }
      await assert.rejects(downloadFile('https://fixture.invalid/map.pbf', destination, '测试', { osmiumBin: 'osmium', request, wait }), (error) => error === storageError);
      assert.deepEqual(fs.readdirSync(directory), []);
      fs.createWriteStream = originalCreateStream;
      fs.renameSync = originalRename;
    }
    assert.equal(calls, 4);
  } finally {
    fs.createWriteStream = originalCreateStream;
    fs.renameSync = originalRename;
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('osmium sends an optional configured contact and rejects invalid header values before making a request', async (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ocrim-osmium-contact-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const url = 'https://fixture.invalid/map.pbf';
  const destination = path.join(directory, 'map.osm.pbf');
  const headers: string[] = [];
  const request: NonNullable<Parameters<typeof downloadFile>[3]['request']> = async (_url, options) => {
    headers.push(options.headers['User-Agent']!);
    return { data: Readable.from([Buffer.from('valid PBF')]), headers: {} };
  };
  await assert.rejects(downloadFile(url, destination, '测试', {
    osmiumBin: 'osmium', request, contactEmail: 'invalid\r\naddress@example.invalid',
  }), /OSM_DOWNLOAD_CONTACT/);
  await downloadFile(url, destination, '测试', {
    osmiumBin: 'osmium', request, contactEmail: '  project@example.invalid  ',
  });
  assert.deepEqual(headers, ['ocrim/1.0 (project@example.invalid)']);
});

test('osmium still retries request and source-stream failures and only publishes the complete PBF', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ocrim-osmium-retry-'));
  const destination = path.join(directory, 'map.osm.pbf');
  let calls = 0;
  let retries = 0;
  const wait = async () => { retries += 1; };
  const request = async () => {
    calls += 1;
    if (calls === 1) throw new Error('temporary network failure');
    if (calls === 2 || calls === 3) {
      const data = new PassThrough();
      setImmediate(() => {
        data.write('partial PBF');
        data.destroy(calls === 2 ? new Error('response interrupted') : undefined);
      });
      return { data, headers: {} };
    }
    return { data: Readable.from([Buffer.from('complete PBF')]), headers: {} };
  };
  try {
    await downloadFile('https://fixture.invalid/map.pbf', destination, '测试', { osmiumBin: 'osmium', request, wait });
    assert.equal(calls, 4);
    assert.equal(retries, 3);
    assert.equal(fs.readFileSync(destination, 'utf8'), 'complete PBF');
    assert.deepEqual(fs.readdirSync(directory), ['map.osm.pbf']);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

// 完整任务隔离
/** 本测试只接受整数编号，不读全局任务状态。 */
function isRecord(value: unknown): value is { id: number } {
  return typeof value === 'object' && value !== null && 'id' in value && typeof value.id === 'number';
}

test('concurrent downloader tasks own independent directories, refresh policies and transports', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ocrim-download-tasks-'));
  const cwd = process.cwd();
  const globalGet = axios.get;
  try {
    const tasks = [1, 2].map((id) => {
      const directory = path.join(root, String(id));
      fs.mkdirSync(directory);
      let calls = 0;
      return { id, directory, calls: () => calls, request: async () => { calls += 1; return { data: [{ id }] }; } };
    });
    const read = (task: typeof tasks[number], refresh = false) => fetchArrayFromCache('train.json', 'fixture', isRecord, 'record', { ...task, refresh });
    assert.deepEqual(await Promise.all(tasks.map((task) => read(task))), [[{ id: 1 }], [{ id: 2 }]]);
    await Promise.all([read(tasks[0]!, true), read(tasks[1]!)]);
    assert.deepEqual(tasks.map((task) => task.calls()), [2, 1]);
    await Promise.all(tasks.map(async ({ id, directory }) => {
      const pbf = path.join(directory, 'map.pbf');
      await downloadFile('fixture', pbf, String(id), {
        osmiumBin: 'osmium', request: (async () => ({ data: Readable.from([`PBF ${id}`]), headers: {} })),
      });
      assert.equal(fs.readFileSync(pbf, 'utf8'), `PBF ${id}`);
    }));
    assert.equal(process.cwd(), cwd);
    assert.equal(axios.get, globalGet);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('complete cached tasks publish into their supplied directories with their supplied dates', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ocrim-download-date-'));
  try {
    await Promise.all([1, 2].map(async (id) => {
      const directory = path.join(root, String(id));
      const date = `2026-10-0${id}`;
      fs.mkdirSync(directory);
      fs.writeFileSync(path.join(directory, 'train_schedule_CR.json'), JSON.stringify({ G0: { stops: [] } }));
      await runDownloadTR({
        directory, trainDate: date,
        request: async (url) => ({ data: url.includes('/TrainType?')
          ? [{ TrainTypeID: '1', TrainTypeName: { Zh_tw: '自強' } }]
          : [{ GeneralTimetable: {
            GeneralTrainInfo: { TrainNo: String(id), TrainTypeID: '1' },
            ServiceDay: { Sunday: 1, Monday: 0, Tuesday: 0, Wednesday: 1, Thursday: 0, Friday: 1, Saturday: 0 },
            StopTimes: [{ StationName: { Zh_tw: '測試站' }, ArrivalTime: '10:00' }],
          } }] }),
      });
      const schedule = JSON.parse(fs.readFileSync(path.join(directory, 'trains-0.json'), 'utf8'));
      assert.equal(schedule.metadata.trainScheduleDate, date);
      assert.ok(schedule[`TR:${id}`]); assert.ok(schedule[`THSR:${id}`]);
      // Sunday(0) + Wednesday(3) + Friday(5) = 1 | 8 | 32 = 41
      assert.equal(schedule[`TR:${id}`].serviceWeekdays, 41);
      assert.equal(schedule[`THSR:${id}`].serviceWeekdays, 41);
      const payload = JSON.stringify({
        platformDataVersion: OSM_PLATFORM_DATA_VERSION,
        elements: [{ type: 'node', id, lat: id, lon: 0 }],
      });
      const osmiumDirectory = path.join(directory, 'osmium');
      fs.mkdirSync(path.join(osmiumDirectory, 'osmium/areas'), { recursive: true });
      for (const area of ['中国', '台湾', '老挝']) fs.writeFileSync(path.join(osmiumDirectory, 'osmium/areas', `${area}.json`), payload);
      await runDownloadOSMOsmium({ directory: osmiumDirectory, dataFetchDate: date,
        osmiumBin: process.execPath, skipDownload: true,
        request: (async () => { throw new Error('valid caches must not download'); }) });
      const data = JSON.parse(fs.readFileSync(path.join(osmiumDirectory, 'data-process-0.json'), 'utf8'));
      assert.equal(data.metadata.dataFetchDate, date);
      assert.ok(data.areas.length > 0);
      assert.ok(data.areas.every((area: { elements: { id: number }[] }) => area.elements[0]!.id === id));
    }));
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

// 网络重试
test('network fetch stops after configured attempts without changing a shared client', async () => {
  let callCount = 0;
  const delays: number[] = [];
  const logs: string[] = [];
  await assert.rejects(
    fetchUrl('https://example.invalid/test', {
      maxAttempts: 2,
      requestDelayMs: 3,
      initialRetryDelayMs: 7,
      maxRetryDelayMs: 10,
      timeoutMs: 1,
    }, {
      request: async (_url, config) => {
        assert.equal(config.timeout, 1);
        callCount += 1;
        throw new Error('offline');
      },
      wait: async (ms) => { delays.push(ms); },
      log: (message) => { logs.push(message); },
    }),
    /已尝试 2 次；最后错误：offline/,
  );
  assert.equal(callCount, 2);
  assert.deepEqual(delays, [3, 7, 3]);
  assert.equal(logs.length, 2);
});

test('network fetch returns the successful response after a non-200 retry', async () => {
  let attempts = 0;
  const response = await fetchUrl('https://fixture.invalid/test', { maxAttempts: 3 }, {
    request: async () => ({ status: ++attempts === 1 ? 503 : 200, data: 'ready' }),
    wait: async () => undefined,
    log: () => undefined,
  });
  assert.deepEqual(response, { status: 200, data: 'ready' });
  assert.equal(attempts, 2);
});
