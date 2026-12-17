import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { runDownloadCRLltskb } from '../preprocess/download/download-CR-lltskb.ts';
import { zipFiles } from './fixtures/cr-download.ts';

function encodeIndex(names: string[]): Buffer {
  const count = Buffer.alloc(2);
  count.writeUInt16BE(names.length);
  const entries = names.flatMap((name) => {
    const bytes = Buffer.from(name);
    const length = Buffer.alloc(2);
    length.writeUInt16BE(bytes.length);
    return [length, bytes];
  });
  return Buffer.concat([count, ...entries]);
}

function timetableRecord(trainIndex: number, first: number, last: number, stops: Buffer): Buffer {
  const train = Buffer.alloc(17);
  train[1] = trainIndex;
  for (const [offset, date] of [[5, first], [9, last]] as const) {
    for (let i = 0; i < 4; i++) train[offset + i] = (date >> (7 * i)) & 127;
  }
  train[16] = stops.length / 7;
  return Buffer.concat([train, stops]);
}

function archive(): Buffer {
  const stops = Buffer.from([0, 0, 23, 58, 0, 0, 0, 0, 1, 1, 24, 0, 0, 0]);
  const alternateStops = Buffer.from([0, 0, 23, 58, 0, 0, 0, 0, 1, 2, 30, 0, 0, 0]);
  const car = Buffer.from('CRH380A重连');
  const jlb = Buffer.alloc(23);
  jlb.writeUInt32BE(1);
  jlb[22] = car.length;
  return zipFiles([
    ['T0.dat', Buffer.concat([
      timetableRecord(0, 20261014, 20261016, stops),
      timetableRecord(1, 20261016, 20261016, alternateStops),
      timetableRecord(2, 20261016, 20261016, alternateStops),
    ])],
    ['s.i', encodeIndex(['甲站', '乙站'])],
    ['t.i', encodeIndex(['G1001/4F', 'G1001/G1004B', 'G1001/G1004'])],
    ['t.rule', '2 1\n'],
    ['jlb.dat', Buffer.concat([jlb, car, Buffer.from([5]), Buffer.from('G1001')])],
    ['station_name.js', "var station_names = '@jz|甲站|AAA|jiazhan|jz|0||甲市@yz|乙站|BBB|yizhan|yz|1||乙市';"],
  ]);
}

test('lltskb updates one terminal line and keeps redirected logs free of progress frames', async (t) => {
  for (const isTerminal of [true, false]) {
    await t.test(isTerminal ? 'terminal' : 'redirected', async (t) => {
      const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ocrim-lltskb-progress-'));
      t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
      t.mock.timers.enable({ apis: ['setInterval'] });
      const stdout = process.stdout;
      const originalIsTTY = Object.getOwnPropertyDescriptor(stdout, 'isTTY');
      Object.defineProperty(stdout, 'isTTY', { value: isTerminal, configurable: true });
      const output = t.mock.method(stdout, 'write', () => true);
      try {
        await runDownloadCRLltskb({
          directory,
          trainDate: '2026-10-14',
          transport: {
            async download(_url, destination, onProgress) {
              t.mock.timers.tick(1000);
              onProgress?.(1024, 2048);
              t.mock.timers.tick(1000);
              fs.writeFileSync(destination, archive());
            },
          },
        });
        const messages = output.mock.calls.map(({ arguments: [message] }) => message);
        const start = '路路通：正在从上游下载 an.db。';
        const convert = '路路通：正在从下载的 an.db 提取 2026-10-14 的时刻表。\n';
        const expected = isTerminal ? [
          start,
          '\r\x1b[2K路路通：正在等待上游发送数据。',
          '\r\x1b[2K路路通：已接收 1 KiB / 2 KiB。',
          '\n',
          convert,
        ] : [`${start}\n`, convert];
        assert.deepEqual(messages.slice(0, expected.length), expected);
        t.mock.timers.tick(1000);
        assert.equal(output.mock.callCount(), messages.length);
      } finally {
        output.mock.restore();
        if (originalIsTTY) Object.defineProperty(stdout, 'isTTY', originalIsTTY);
        else Reflect.deleteProperty(stdout, 'isTTY');
      }
    });
  }
});

test('lltskb filters service dates before stripping suffixes and warns on same-day variants through the CLI', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ocrim-lltskb-schedule-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const directory = path.join(root, 'local/projects/demo');
  fs.mkdirSync(directory, { recursive: true });
  fs.writeFileSync(path.join(directory, 'train_schedule_TR.json'), '{}');
  const bytes = archive();
  const transport = {
    download: async (url: string, destination: string) => {
      assert.equal(url, 'http://down.lltskb.com/an.db');
      fs.writeFileSync(destination, bytes);
    },
  };
  const warnings = t.mock.method(console, 'warn', () => {});
  await runDownloadCRLltskb({ directory, trainDate: '2026-10-14', transport });
  assert.equal(warnings.mock.callCount(), 0);
  const source = path.join(directory, 'train_schedule_CR.json');
  assert.deepEqual(Object.keys(JSON.parse(fs.readFileSync(source, 'utf8'))), ['G1001/G1004']);
  const entry = fileURLToPath(new URL('../preprocess/pipeline/run.ts', import.meta.url));
  const cli = spawnSync(process.execPath, ['--import', import.meta.resolve('tsx'), entry,
    '--projectname=demo', '--download-cr=lltskb', '--train-date=2026-10-16', '--download-only'],
  { cwd: root, encoding: 'utf8', timeout: 15000 });
  assert.equal(cli.status, 0, cli.stderr + cli.stdout);
  assert.deepEqual(cli.stderr.split('\n').filter((line) => line.startsWith('路路通警告')), [
    '路路通警告：2026-10-16 的 G1001/G1004 有多个后缀版本，保留 G1001/4F，跳过 G1001/G1004B。',
    '路路通警告：2026-10-16 的 G1001/G1004 有多个后缀版本，保留 G1001/4F，跳过 G1001/G1004。',
  ]);
  assert.deepEqual(Object.keys(JSON.parse(fs.readFileSync(source, 'utf8'))), ['G1001/G1004']);
  const output = path.join(directory, 'trains-0.json');
  const merged = JSON.parse(fs.readFileSync(output, 'utf8'));
  const train = merged['CR:G1001/G1004'];
  assert.equal(train.type, 'CRH380A重联');
  assert.equal(train.stops[0].cityName, '甲市');
  assert.equal(train.stops[1].arrive, '01:24');
  assert.equal(merged.metadata.trainScheduleDate, '2026-10-16');
  await assert.rejects(runDownloadCRLltskb({ directory, trainDate: '2026-10-15', refresh: true, transport }), /没有 2026-10-15/);
  assert.deepEqual(JSON.parse(fs.readFileSync(output, 'utf8')), merged);
  assert.deepEqual(fs.readFileSync(path.join(directory, 'lltskb/an.db')), bytes);
  assert.ok(!fs.readdirSync(path.join(directory, 'lltskb')).some((file) => file.startsWith('.download-')));
});

test('lltskb materializes multi-date rundays and emits #2 variant when timetable changes within the window', async (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ocrim-lltskb-multidate-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  fs.writeFileSync(path.join(directory, 'train_schedule_TR.json'), '{}');

  const stopsBefore = Buffer.from([0, 0, 8, 0, 0, 0, 0, 0, 1, 9, 0, 0, 0, 0]);
  const stopsAfter = Buffer.from([0, 0, 8, 30, 0, 0, 0, 0, 1, 9, 45, 0, 0, 0]);
  const bytes = zipFiles([
    ['T0.dat', Buffer.concat([
      timetableRecord(0, 20261014, 20261015, stopsBefore),
      timetableRecord(1, 20261016, 20261018, stopsAfter),
    ])],
    ['s.i', encodeIndex(['甲站', '乙站'])],
    ['t.i', encodeIndex(['G13', 'G13B'])],
    ['t.rule', ''],
    ['jlb.dat', Buffer.alloc(4)],
    ['station_name.js', "var station_names = '@jz|甲站|AAA|jiazhan|jz|0||甲市@yz|乙站|BBB|yizhan|yz|1||乙市';"],
  ]);

  await runDownloadCRLltskb({
    directory,
    trainDate: '2026-10-14',
    transport: {
      download: async (_url, destination) => {
        fs.writeFileSync(destination, bytes);
        return { lastModified: '2026-10-14T14:46:10.000Z' };
      },
    },
  });
  const merged = JSON.parse(fs.readFileSync(path.join(directory, 'trains-0.json'), 'utf8'));
  assert.equal(merged.metadata.dataLastModified, '2026-10-14T14:46:10.000Z');
  assert.equal(merged['CR:G13'].id, 'CR:G13');
  assert.deepEqual(merged['CR:G13'].rundays, ['20261014', '20261015']);
  assert.equal(merged['CR:G13#2'].id, 'CR:G13');
  assert.equal(merged['CR:G13#2'].name, 'G13');
  assert.deepEqual(merged['CR:G13#2'].rundays, ['20261016', '20261017', '20261018']);

  // 复用缓存时应沿用 source.json 中记录的数据包 Last-Modified
  await runDownloadCRLltskb({
    directory,
    trainDate: '2026-10-16',
    transport: {
      download: async () => { throw new Error('cached an.db should not redownload'); },
    },
  });
  const cachedMerged = JSON.parse(fs.readFileSync(path.join(directory, 'trains-0.json'), 'utf8'));
  assert.equal(cachedMerged.metadata.dataLastModified, '2026-10-14T14:46:10.000Z');
});
