import { decodeTrainRoute, TRAIN_ROUTE_PATH_ENCODING, OSM_WAY_DEFAULTS_ENCODING, TRAIN_ROUTE_SEGMENT_ENCODING, prepareTrainRoutes } from '../core/codecs.ts';

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, readdirSync, writeFileSync } from 'node:fs';

import { tmpdir } from 'node:os';

import { stripVTControlCharacters } from 'node:util';

import { join } from 'node:path';

import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';

import { brotliCompressSync, brotliDecompressSync, constants } from 'node:zlib';

import {
  getTodayDateStr, parseBrotliQuality, parseDownloadOptions, parseProjectName, parsePipelineOptions,
  parsePublishOptions,
} from '../preprocess/lib/pipeline-options.ts';

import {
  collectDownloadArgs,
  collectPipelineArgs, formatMissingPreprocessInputs, getMissingPreprocessInputs, inspectProject,
  runCancelablePrompt, terminalSupportsColor, type PromptIO,
} from '../preprocess/lib/interactive-options.ts';

import { removeDownloadFiles, writeDownloadJsonAtomic } from '../preprocess/lib/download-cache.ts';

import { mergeSchedule } from '../preprocess/lib/schedule.ts';

import { writeJSON } from '../preprocess/lib/json-io.ts';

import {
  buildCompactPublishedOsmData, buildDataProcess5Output, buildPackedPublishedTrainSchedule,
  runDataProcess5, prepareVersionedBrotli, prepareVersionedBrotliBytes, publishVersionedBrotliAssets,
} from '../preprocess/pipeline/data-process-5.ts';

import { createCoreFromOsmData } from '../core/rail.ts';
import { createCoreFromOsmData as createQueryCore, replaceTrainsAsync } from '../core/index.ts';

import type { RawTrainScheduleMap } from '../core/normalize/trains.ts';

import { encodeOsmHybrid, decodeOsmHybrid } from '../core/codecs.ts';

/** 用预置答案模拟交互终端，并保留输出供断言。 */
function fakePrompt(answers: string[]): { io: PromptIO; messages: string[] } {
  const pending = [...answers];
  const messages: string[] = [];
  return {
    io: {
      ask: async (question) => {
        messages.push(question);
        const answer = pending.shift();
        if (answer === undefined) throw new Error(`Missing test answer for ${question}`);
        return answer;
      },
      write: (message) => messages.push(message),
    },
    messages,
  };
}

test('pipeline parser preserves each CR source and rejects removed acquisition options', () => {
  const options = parsePipelineOptions(['--projectname=demo', '--download-cr=gtfs', '--train-date=2026-10-21', '--refresh', '--download-only']);
  assert.equal(options.downloadCr, 'gtfs');
  assert.equal(parsePipelineOptions(['--projectname=demo', '--download-cr=railgo']).downloadCr, 'railgo');
  assert.equal(parsePipelineOptions(['--projectname=demo', '--download-cr=lltskb']).downloadCr, 'lltskb');
  assert.equal(options.trainDate, '2026-10-21');
  assert.equal(options.refresh, true);
  for (const flag of ['railgo-database', 'railgo-parser-dir', 'railgo-python', 'railgo-mongo-uri']) {
    assert.throws(() => parsePipelineOptions(['--projectname=demo', '--download-cr=gtfs', `--${flag}=old`]), /Usage: npm run preprocess/);
  }
});

test('CR menus offer all three sources and accept future dates', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'ocrim-railgo-menu-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const [choice, source] of [['', 'gtfs'], ['2', 'railgo'], ['3', 'lltskb']]) {
    const prompt = fakePrompt(['0', 'demo', '0', choice!, '2026-10-21', 'y']);
    assert.deepEqual(await collectPipelineArgs(prompt.io, [], '2026-10-14', '11', root), [
      '--projectname=demo', `--download-cr=${source}`, '--train-date=2026-10-21', '--download-only',
    ]);
    assert.ok(prompt.messages.includes('  1. China Railway GTFS'));
    assert.ok(prompt.messages.includes('  3. 路路通（lltskb）'));
  }
  assert.equal(readdirSync(root).length, 0);
});

test('pipeline and standalone download menus use a dashed default project name', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'ocrim-railgo-project-menu-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const prompt = fakePrompt(['0', '', '0', '', '', 'y']);
  assert.deepEqual(await collectPipelineArgs(prompt.io, [], '2026-10-14', '11', root), [
    '--projectname=2026-10-14', '--download-cr=gtfs', '--train-date=2026-10-14', '--download-only',
  ]);
  assert.ok(prompt.messages.some((message) => message.includes('新项目名称 [2026-10-14]')));
  assert.equal(readdirSync(root).length, 0);
  const standalone = fakePrompt(['0', '', '', 'n']);
  assert.equal(await collectDownloadArgs(standalone.io, 'download-TR', { train: true }, [], '2026-10-14', root), null);
  assert.ok(standalone.messages.some((message) => message.includes('新项目名称 [2026-10-14]')));
});

test('GTFS cached project menus default to GTFS and request a fresh download for existing output', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'ocrim-railgo-cached-menu-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'demo', 'railgo'), { recursive: true });
  writeFileSync(join(root, 'demo', 'railgo', 'railgo.sqlite'), 'fixture snapshot');
  writeFileSync(join(root, 'demo', 'train_schedule_CR.json'), '{}');
  const prompt = fakePrompt(['1', '0', '', '2026-10-21', 'y']);
  assert.deepEqual(await collectPipelineArgs(prompt.io, ['demo'], '2026-10-14', '11', root), [
    '--projectname=demo', '--download-cr=gtfs', '--train-date=2026-10-21', '--refresh', '--download-only',
  ]);
});

test('publish CLI accepts project, compression, and opt-in RailGo comparison options', () => {
  assert.deepEqual(parsePublishOptions(['--projectname=demo']), { projectname: 'demo', quality: 11, railgoComparison: false });
  assert.deepEqual(parsePublishOptions(['--projectname=demo', '--brotli-quality=9', '--railgo-comparison']), {
    projectname: 'demo', quality: 9, railgoComparison: true,
  });
  for (const extra of ['--download-cr=gtfs', '--download-only', '--refresh', '--train-date=2026-10-15', '--brotli-quality=6', '--keep-intermediate']) {
    assert.throws(() => parsePublishOptions(['--projectname=demo', extra]), /Usage: npm run preprocess/);
  }
  assert.throws(() => parsePublishOptions(['--projectname=../escape']), /single directory name/);
  assert.throws(() => parsePublishOptions([]), /projectname is required/);
});

test('pipeline defaults to release quality 11 while preserving the explicit quality 9 fast path', () => {
  assert.equal(parseBrotliQuality([]), 11);
  assert.equal(parsePipelineOptions(['--projectname=autumn-map']).quality, 11);
  assert.equal(parsePipelineOptions(['--projectname=autumn-map', '--brotli-quality=9']).quality, 9);
  assert.equal(parseBrotliQuality(['--brotli-quality=9']), 9);
  assert.equal(parseBrotliQuality(['--brotli-quality', '11']), 11);
  for (const args of [['--brotli-quality=6'], ['--brotli-quality=11x'], ['--unknown'], ['11']]) {
    assert.throws(() => parseBrotliQuality(args));
  }
});

test('projectname selects a safe folder independently of train date', () => {
  assert.equal(parseProjectName(['--projectname=20260930']), '20260930');
  assert.equal(parseProjectName(['--projectname=autumn-map']), 'autumn-map');
  assert.equal(parseProjectName(['--projectname=伊春西']), '伊春西');
  for (const args of [[], ['--date=2026-09-30'], ['--projectname=../escape'], ['--projectname='], ['--unknown']]) {
    assert.throws(() => parseProjectName(args), /npm run preprocess -- --projectname=20260930/);
  }
  assert.equal(getTodayDateStr(new Date(2026, 8, 30)), '2026-09-30');
});

test('pipeline validates download source choices and optional train date', () => {
  const base = parsePipelineOptions(['--projectname=autumn-map', '--brotli-quality=11']);
  assert.equal(base.projectname, 'autumn-map');
  assert.equal(base.quality, 11);
  assert.equal(base.keepIntermediate, false);
  assert.equal(base.railgoComparison, false);
  assert.equal(parsePipelineOptions(['--projectname=autumn-map', '--railgo-comparison']).railgoComparison, true);
  assert.equal(base.trainDate, undefined);
  assert.deepEqual(
    parsePipelineOptions(['--projectname=autumn-map', '--download-osm=osmium', '--download-cr=gtfs', '--download-tr', '--train-date=2026-10-01', '--osmium-skip-download', '--keep-intermediate']),
    { projectname: 'autumn-map', quality: 11, keepIntermediate: true, railgoComparison: false, downloadOsm: 'osmium', downloadCr: 'gtfs', downloadTr: true, trainDate: '2026-10-01', refresh: false, osmiumSkipDownload: true, osmiumForce: false, downloadOnly: false },
  );
  for (const args of [
    ['--projectname=x', '--download-osm=bad'],
    ['--projectname=x', '--download-cr=bad'],
    ['--projectname=x', '--train-date=2026-10-01'],
    ['--projectname=x', '--download-cr=gtfs', '--train-date=2026-02-30'],
    ['--projectname=x', '--osmium-force'],
    ['--projectname=x', '--refresh'],
    ['--projectname=x', '--download-only'],
    ['--projectname=x', '--download-osm=osmium', '--refresh', '--osmium-skip-download'],
    ['--projectname=x', '--brotli-quality=6'],
  ]) assert.throws(() => parsePipelineOptions(args), /npm run preprocess -- --projectname=20260930/);
});

test('standalone download commands default train date to today', () => {
  const defaults = parseDownloadOptions('download-CR', ['--projectname=demo'], { train: true });
  assert.equal(defaults.trainDate, getTodayDateStr());
  assert.equal(defaults.refresh, false);
  assert.equal(parseDownloadOptions('download-CR:railgo', ['--projectname=demo', '--train-date=2026-10-01'], { train: true }).trainDate, '2026-10-01');
  assert.equal(parseDownloadOptions('download-OSM', ['--projectname=demo', '--refresh']).refresh, true);
  assert.throws(() => parseDownloadOptions('download-OSM:osmium', ['--projectname=demo', '--refresh', '--skip-download'], { osmium: true }));
  assert.throws(() => parseDownloadOptions('download-OSM', ['--projectname=demo', '--train-date=2026-10-01']), /npm run download-OSM -- --projectname=20260930/);
});

test('no-argument pipeline wizard downloads missing source without refresh', async () => {
  const { io, messages } = fakePrompt(['1', '2', 'y']);
  const args = await collectPipelineArgs(io, ['autumn-map'], '2026-09-30');
  assert.deepEqual(args, [
    '--projectname=autumn-map', '--download-osm=osmium', '--download-only',
  ]);
  assert.equal(parsePipelineOptions(args!).downloadOnly, true);
  assert.equal(parsePipelineOptions(args!).refresh, false);
  assert.ok(messages.some((message) => message.includes('2. 下载 OSM 数据')));
  assert.ok(!messages.some((message) => message.includes('2. 重新下载 OSM 数据')));
  assert.ok(messages.some((message) => message.includes('项目 autumn-map 的数据依赖')));
  assert.ok(messages.some((message) => message.includes('npm run preprocess -- --projectname=autumn-map')));
});

test('pipeline wizard refreshes only when selected output already exists', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'ocrim-refresh-menu-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'demo'));
  writeFileSync(join(root, 'demo', 'data-process-0.json'), '{}');
  const { io, messages } = fakePrompt(['1', '2', 'y']);
  assert.deepEqual(await collectPipelineArgs(io, ['demo'], '2026-10-01', '9', root), [
    '--projectname=demo', '--download-osm=osmium', '--refresh', '--download-only',
  ]);
  assert.ok(messages.some((message) => message.includes('2. 重新下载 OSM 数据')));
});

test('wizard selects TR directly without a source submenu', async () => {
  const tr = fakePrompt(['1', '1', '', 'y']);
  assert.deepEqual(await collectPipelineArgs(tr.io, ['demo'], '2026-09-30'), [
    '--projectname=demo', '--download-tr', '--train-date=2026-09-30', '--download-only',
  ]);
  assert.ok(tr.messages.some((message) => message.includes('台铁 + 台湾高铁')));
  assert.ok(!tr.messages.some((message) => message.includes('0. 台铁')));
});

test('existing project may select another train date, with today as the default', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'ocrim-train-date-menu-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'demo'));
  writeFileSync(join(root, 'demo', 'train-date.json'), '{"trainScheduleDate":"2026-09-30"}');
  const changed = fakePrompt(['1', '0', '', '2026-10-02', 'y']);
  assert.deepEqual(await collectPipelineArgs(changed.io, ['demo'], '2026-10-01', '9', root), [
    '--projectname=demo', '--download-cr=gtfs', '--train-date=2026-10-02', '--download-only',
  ]);
  assert.ok(!changed.messages.some((message) => message.includes('请新建项目')));
  const today = fakePrompt(['1', '1', '', 'y']);
  assert.deepEqual(await collectPipelineArgs(today.io, ['demo'], '2026-10-01', '9', root), [
    '--projectname=demo', '--download-tr', '--train-date=2026-10-01', '--download-only',
  ]);
});

test('merging schedules replaces a previous project train date', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'ocrim-train-date-merge-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const projectDir = join(root, 'downloads', 'demo');
  mkdirSync(projectDir, { recursive: true });
  writeFileSync(join(projectDir, 'train_schedule_CR.json'), '{}');
  writeFileSync(join(projectDir, 'train_schedule_TR.json'), '{}');
  writeFileSync(join(projectDir, 'train-date.json'), '{"trainScheduleDate":"2026-09-30"}');
  const previousCwd = process.cwd();
  try {
    process.chdir(root);
    mergeSchedule(join('downloads', 'demo'), '2026-10-02');
    assert.deepEqual(JSON.parse(readFileSync(join(projectDir, 'train-date.json'), 'utf8')), { trainScheduleDate: '2026-10-02' });
    const merged = JSON.parse(readFileSync(join(projectDir, 'trains-0.json'), 'utf8'));
    assert.equal(merged.metadata.trainScheduleDate, '2026-10-02');
  } finally {
    process.chdir(previousCwd);
  }
});

test('wizard offers processing only when all inputs are present and allows cancellation', async (t) => {
  const { io, messages } = fakePrompt(['1', '3', '4']);
  assert.equal(await collectPipelineArgs(io, ['demo'], '2026-09-30'), null);
  assert.ok(messages.some((message) => message.includes('尚不能预处理')));
  assert.equal(formatMissingPreprocessInputs(['train_schedule_CR.json', 'train_schedule_TR.json', 'trains-0.json']),
    '尚不能预处理，还需要：\n  - train_schedule_CR.json\n  - train_schedule_TR.json\n  - trains-0.json');
  assert.ok(!messages.some((message) => message.includes('3. 进行数据预处理')));
  const root = mkdtempSync(join(tmpdir(), 'ocrim-ready-project-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'demo'));
  for (const name of ['data-process-0.json', 'train_schedule_CR.json', 'train_schedule_TR.json', 'trains-0.json']) {
    writeFileSync(join(root, 'demo', name), '{}');
  }
  const release = fakePrompt(['1', '3', 'y']);
  assert.deepEqual(await collectPipelineArgs(release.io, ['demo'], '2026-09-30', undefined, root), [
    '--projectname=demo', '--brotli-quality=11',
  ]);
  assert.ok(release.messages.some((message) => message.includes('3. 进行数据预处理')));
  assert.ok(!release.messages.some((message) => message.includes('Brotli 压缩级别')));
  assert.ok(!release.messages.some((message) => /中间文件|--keep-intermediate/.test(message)));
  const fast = fakePrompt(['1', '3', 'y']);
  assert.deepEqual(await collectPipelineArgs(fast.io, ['demo'], '2026-09-30', '9', root), [
    '--projectname=demo', '--brotli-quality=9',
  ]);
  assert.ok(!fast.messages.some((message) => message.includes('Brotli 压缩级别')));
});

test('standalone download wizard prompts only for relevant options', async (t) => {
  const { io } = fakePrompt(['0', 'demo', '', 'y']);
  assert.deepEqual(await collectDownloadArgs(io, 'download-CR', { train: true }, [], '2026-09-30'), [
    '--projectname=demo', '--train-date=2026-09-30',
  ]);
  const root = mkdtempSync(join(tmpdir(), 'ocrim-standalone-menu-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'demo'));
  writeFileSync(join(root, 'demo', 'data-process-0.json'), '{}');
  const osmium = fakePrompt(['1', '2', 'y']);
  assert.deepEqual(await collectDownloadArgs(osmium.io, 'download-OSM:osmium', { osmium: true }, ['demo'], '2026-09-30', root), [
    '--projectname=demo', '--refresh',
  ]);
  const missing = fakePrompt(['1', '0']);
  assert.equal(await collectDownloadArgs(missing.io, 'download-TR', { train: true }, ['demo'], '2026-09-30', root), null);
  assert.ok(!missing.messages.some((message) => message.includes('2. 重新下载')));
  const spaced = fakePrompt(['0', 'my map', 'n']);
  assert.equal(await collectDownloadArgs(spaced.io, 'download-OSM', {}, [], '2026-09-30'), null);
  assert.ok(spaced.messages.some((message) => message.includes("'--projectname=my map'")));
});

test('refresh removes only listed files and atomic writes leave a complete target', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'ocrim-file-resume-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const oldFile = join(root, 'source.json');
  const keepFile = join(root, 'other.json');
  writeFileSync(oldFile, 'old');
  writeFileSync(keepFile, 'keep');
  assert.throws(() => removeDownloadFiles([oldFile, root]), /Refusing to remove non-file/);
  assert.equal(readFileSync(oldFile, 'utf8'), 'old');
  assert.deepEqual(removeDownloadFiles([oldFile, join(root, 'missing.json')]), [oldFile]);
  assert.equal(readFileSync(keepFile, 'utf8'), 'keep');
  writeDownloadJsonAtomic(oldFile, { complete: true });
  assert.deepEqual(JSON.parse(readFileSync(oldFile, 'utf8')), { complete: true });
  assert.deepEqual(readdirSync(root).sort(), ['other.json', 'source.json']);
});

test('project inventory shows source dependencies and shared Brotli outputs without intermediate stages', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'ocrim-project-overview-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const publishedRoot = join(root, 'public');
  mkdirSync(publishedRoot, { recursive: true });
  writeFileSync(join(publishedRoot, 'OSM.123456789abc.json.br'), 'data');
  mkdirSync(join(root, 'demo', 'osmium', 'pbf'), { recursive: true });
  writeFileSync(join(root, 'demo', 'data-process-0.json'), '{}');
  writeFileSync(join(root, 'demo', 'train_schedule_CR.json'), '{}');
  writeFileSync(join(root, 'demo', 'osmium', 'pbf', 'china.osm.pbf'), '{}');
  writeFileSync(join(root, 'demo', 'train-date.json'), '{"trainScheduleDate":"2026-10-01"}');
  const inventory = inspectProject('demo', root, publishedRoot);
  assert.equal(inventory.files['data-process-0.json']?.exists, true);
  assert.equal(inventory.files['train_schedule_TR.json']?.exists, false);
  assert.equal(inventory.osmiumPbfCount, 1);
  assert.equal(inventory.trainDate, '2026-10-01');
  assert.equal(inventory.publishedFiles.OSM?.exists, true);
  assert.deepEqual(getMissingPreprocessInputs(inventory), ['train_schedule_TR.json', 'trains-0.json']);
  rmSync(join(root, 'demo', 'train-date.json'));
  writeFileSync(join(root, 'demo', 'trains-0.json'), '{"CR:G1":{},"metadata":{"trainScheduleDate":"2026-10-02"}}');
  assert.equal(inspectProject('demo', root).trainDate, '2026-10-02');
  const { io, messages } = fakePrompt(['1', '4']);
  assert.equal(await collectPipelineArgs(io, ['demo'], '2026-09-30', '9', root), null);
  assert.ok(messages.some((message) => message.includes('data-process-0.json')));
  assert.ok(messages.some((message) => message.includes('train_schedule_CR.json')));
  assert.ok(messages.some((message) => message.includes('trains-0.json')));
  assert.ok(messages.some((message) => message.includes('CR + TR → trains-0.json')));
  assert.ok(messages.some((message) => message === '\nlocal/published/（共享发布目录，不一定来自当前项目）：'));
  assert.ok(messages.some((message) => message.startsWith('  - OSM.*.{json,bin}.br（')));
  assert.ok(messages.some((message) => message.startsWith('  - trains.*.json.br（')));
  assert.ok(messages.some((message) => message === '\n尚不能预处理，还需要：\n  - train_schedule_TR.json'));
  assert.ok(!messages.some((message) => message.includes('下载缓存') || message.includes('china.osm.pbf') || message.includes('railgo.sqlite')));
  assert.ok(!messages.some((message) => message.includes('data-process-1.json') || message.includes('data-process-5.json')));
});

test('interactive colors distinguish present, missing, and date while plain output stays clean', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'ocrim-color-menu-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'demo'));
  writeFileSync(join(root, 'demo', 'data-process-0.json'), '{}');
  writeFileSync(join(root, 'demo', 'train-date.json'), '{"trainScheduleDate":"2026-10-01"}');
  const colored = fakePrompt(['1', '4']);
  colored.io.colors = true;
  assert.equal(await collectPipelineArgs(colored.io, ['demo'], '2026-10-01', '9', root), null);
  const output = colored.messages.join('\n');
  assert.ok(output.includes('\x1b[32mdata-process-0.json\x1b[0m'));
  assert.ok(output.includes('\x1b[31mtrain_schedule_CR.json\x1b[0m'));
  assert.ok(output.includes('\x1b[32m已有\x1b[0m'));
  assert.ok(output.includes('\x1b[31m缺失\x1b[0m'));
  assert.ok(output.includes('\x1b[1;33m2026-10-01\x1b[0m'));
  assert.match(stripVTControlCharacters(output), / {2}- train_schedule_CR\.json/);
  const plain = fakePrompt(['1', '4']);
  assert.equal(await collectPipelineArgs(plain.io, ['demo'], '2026-10-01', '9', root), null);
  const plainOutput = plain.messages.join('\n');
  assert.equal(stripVTControlCharacters(plainOutput), plainOutput);
  assert.equal(terminalSupportsColor(false), false);
});

test('Ctrl-C abort cancels the interactive prompt without swallowing other errors', async () => {
  const messages: string[] = [];
  const abort = Object.assign(new Error('Aborted with Ctrl+C'), { name: 'AbortError', code: 'ABORT_ERR' });
  assert.equal(await runCancelablePrompt(async () => { throw abort; }, (message) => messages.push(message)), null);
  assert.ok(messages.some((message) => message.includes('已取消')));
  await assert.rejects(runCancelablePrompt(async () => { throw new Error('Other failure'); }, () => {}), /Other failure/);
});

test('both compression levels preserve JSON and publish matching content hashes and sizes', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'ocrim-compression-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const data = { stations: ['甲', '乙'], ways: Array.from({ length: 100 }, (_, id) => ({ id, len: id / 10 })) };
  assert.deepEqual(prepareVersionedBrotli('OSM.json', data).compressedData,
    prepareVersionedBrotli('OSM.json', data, 11).compressedData);
  for (const quality of [9, 11] as const) {
    const prepared = prepareVersionedBrotli('OSM.json', data, quality);
    publishVersionedBrotliAssets(dir, [prepared], { version: 1, assets: { 'OSM.json': prepared.asset } });
    const asset = prepared.asset;
    const compressed = readFileSync(join(dir, asset.path));
    assert.deepEqual(compressed, brotliCompressSync(Buffer.from(JSON.stringify(data)), {
      params: { [constants.BROTLI_PARAM_QUALITY]: quality },
    }));
    assert.deepEqual(JSON.parse(brotliDecompressSync(compressed).toString()), data);
    assert.equal(asset.hash, createHash('sha256').update(compressed).digest('hex').slice(0, 12));
    assert.equal(asset.size, compressed.length);
    assert.deepEqual(readdirSync(dir).sort(), [asset.path, 'data-manifest.json'].sort());
  }
});

test('publication keeps the old manifest and both old assets when a new asset or manifest fails', (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'ocrim-publication-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const oldAssets = [
    prepareVersionedBrotli('OSM.json', { version: 'old rail' }),
    prepareVersionedBrotli('trains.json', { version: 'old trains' }),
  ];
  const oldManifest = { version: 1, assets: Object.fromEntries(oldAssets.map(({ assetName, asset }) => [assetName, asset])) };
  publishVersionedBrotliAssets(directory, oldAssets, oldManifest);
  const manifestPath = join(directory, 'data-manifest.json');
  const originalManifest = readFileSync(manifestPath);
  const nextAssets = [
    prepareVersionedBrotliBytes('OSM.json', encodeOsmHybrid({ ways: [], version: 'new rail' }), 'bin'),
    prepareVersionedBrotli('trains.json', { version: 'new trains' }),
  ];
  const blockedPath = join(directory, nextAssets[1]!.asset.path);
  mkdirSync(blockedPath);
  assert.throws(() => publishVersionedBrotliAssets(directory, nextAssets, { version: 'new' }));
  assert.deepEqual(readFileSync(manifestPath), originalManifest);
  oldAssets.forEach(({ asset, compressedData }) => assert.deepEqual(readFileSync(join(directory, asset.path)), compressedData));
  assert.ok(!readdirSync(directory).some((file) => file.endsWith('.tmp')));
  rmSync(blockedPath, { recursive: true });

  const circularManifest: { self?: unknown } = {};
  circularManifest.self = circularManifest;
  assert.throws(() => publishVersionedBrotliAssets(directory, nextAssets, circularManifest), /circular/i);
  assert.deepEqual(readFileSync(manifestPath), originalManifest);
  oldAssets.forEach(({ asset }) => assert.doesNotThrow(() => readFileSync(join(directory, asset.path))));

  const nextManifest = { version: 1, assets: Object.fromEntries(nextAssets.map(({ assetName, asset }) => [assetName, asset])) };
  publishVersionedBrotliAssets(directory, nextAssets, nextManifest);
  assert.deepEqual(JSON.parse(readFileSync(manifestPath, 'utf8')), nextManifest);
  assert.deepEqual(readdirSync(directory).sort(), ['data-manifest.json', ...nextAssets.map(({ asset }) => asset.path)].sort());
});

test('JSON output serializes once and preserves an existing target when serialization fails', (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'ocrim-json-write-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const filePath = join(directory, 'output.json');
  let serializations = 0;
  writeJSON(filePath, { toJSON: () => { serializations += 1; return { text: '中文数据' }; } });
  assert.equal(serializations, 1);
  assert.equal(readFileSync(filePath, 'utf8'), JSON.stringify({ text: '中文数据' }, null, 2));
  const original = readFileSync(filePath);
  const circular: { self?: unknown } = {};
  circular.self = circular;
  assert.throws(() => writeJSON(filePath, circular), /circular/i);
  assert.deepEqual(readFileSync(filePath), original);
  assert.deepEqual(readdirSync(directory), ['output.json']);
});

test('stage 5 validates both inputs before changing the currently published dataset', async (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'ocrim-publish-validation-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const download = join(directory, 'downloads');
  const publishedRoot = join(directory, 'public');
  mkdirSync(join(download, 'demo'), { recursive: true });
  const oldAssets = [prepareVersionedBrotli('OSM.json', { old: 'rail' }), prepareVersionedBrotli('trains.json', { old: 'trains' })];
  publishVersionedBrotliAssets(publishedRoot, oldAssets, { version: 1, assets: Object.fromEntries(oldAssets.map(({ assetName, asset }) => [assetName, asset])) });
  const original = readFileSync(join(publishedRoot, 'data-manifest.json'));
  writeFileSync(join(download, 'demo', 'data-process-4.json'), JSON.stringify({ stations: {}, ways: [] }));
  writeFileSync(join(download, 'demo', 'trains-1.json'), JSON.stringify({ 'CR:G1': { id: 'CR:G1', name: 'G1', network: 'CR', stops: [{ station: '缺少ID' }] } }));
  await assert.rejects(runDataProcess5('demo', 9, { download, published: publishedRoot }), /stationId/);
  assert.deepEqual(readFileSync(join(publishedRoot, 'data-manifest.json')), original);
  assert.deepEqual(readdirSync(publishedRoot).sort(), ['data-manifest.json', ...oldAssets.map(({ asset }) => asset.path)].sort());
});

test('stage 5 only publishes RailGo comparison geometry on request and still fills in train numbers', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'ocrim-publish-railgo-comparison-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const download = join(root, 'projects');
  const published = join(root, 'published');
  const project = join(download, 'demo');
  mkdirSync(join(project, 'railgo'), { recursive: true });
  const database = new DatabaseSync(join(project, 'railgo', 'railgo.sqlite'));
  try {
    database.exec('CREATE TABLE trains (code TEXT PRIMARY KEY, numberFull TEXT, route TEXT)');
    database.prepare('INSERT INTO trains VALUES (?, ?, ?)').run('test-code', '["G1","G2"]', '[[116.4,39.9],[116.5,39.9]]');
  } finally {
    database.close();
  }
  writeJSON(join(project, 'data-process-4.json'), {
    ways: [{ id: 0, len: 1, tags: { name: '' }, neighbour: [], oneway: 0, endpos: [[0, 0], [1, 180]], ways: [{ tag: 'N', nodes: [0, 0, 1000, 0] }] }],
    stations: {
      'CR:甲': { id: 'CR:甲', name: '甲', networkId: 'CR', pos: [0, 0], nodes: [0] },
      'CR:乙': { id: 'CR:乙', name: '乙', networkId: 'CR', pos: [1000, 0], nodes: [1] },
    },
  });
  const trainsPath = join(project, 'trains-1.json');
  writeJSON(trainsPath, { 'CR:G1': {
    id: 'CR:G1', name: 'G1', network: 'CR', railgoCode: 'test-code',
    stops: [{ stationId: 'CR:甲', station: '甲', leave: 480 }, { stationId: 'CR:乙', station: '乙', arrive: 490 }],
    route: { paths: [[[0, 0]]], dists: [1] },
    __temporaryRailgoGeometry: { projection: 'EPSG:3857', coordinates: [[0, 0], [1, 1]] },
  } });
  const original = readFileSync(trainsPath);
  const readPublishedTrain = () => {
    const manifest = JSON.parse(readFileSync(join(published, 'data-manifest.json'), 'utf8'));
    const asset = manifest.assets['trains.json'].path;
    return JSON.parse(brotliDecompressSync(readFileSync(join(published, asset.slice('data/'.length)))).toString())['CR:G1'];
  };

  await runDataProcess5('demo', 9, { download, published });
  const withoutComparison = readPublishedTrain();
  assert.equal(Object.hasOwn(withoutComparison, '__temporaryRailgoGeometry'), false);
  assert.deepEqual(withoutComparison.numberFull, ['G1', 'G2']);

  await runDataProcess5('demo', 9, { download, published, railgoComparison: true });
  const { __temporaryRailgoGeometry: comparison, ...withComparison } = readPublishedTrain();
  assert.equal(comparison.projection, 'EPSG:3857');
  assert.ok(comparison.coordinates[0][0] > 10_000_000);
  assert.deepEqual(withComparison, withoutComparison);
  assert.deepEqual(readFileSync(trainsPath), original);
});

test('published route packing preserves source records and all four path kinds', () => {
  const source = {
    metadata: { trainScheduleDate: '2026-10-01' },
    stationPinyinByName: { 甲: { initials: 'j' } },
    'CR:G1': { stops: [], route: { paths: [[[2, 0], [2, 1], [2, 2], [2, 3]], []], dists: [10, 0] } },
  };
  const original = structuredClone(source);
  const output = buildPackedPublishedTrainSchedule(source);
  assert.deepEqual(source, original);
  assert.deepEqual(output.metadata, { ...source.metadata, routePathEncoding: TRAIN_ROUTE_PATH_ENCODING });
  assert.deepEqual((output['CR:G1'] as typeof source['CR:G1']).route.paths, [[8, 9, 10, 11], []]);
  assert.notEqual(output['CR:G1'], source['CR:G1']);
  assert.notEqual((output['CR:G1'] as typeof source['CR:G1']).route, source['CR:G1'].route);
  assert.throws(() => buildPackedPublishedTrainSchedule(output), /未编码/);
});

test('OSM publication compacts canonical ways and keeps optional legacy data unchanged', () => {
  const source = {
    metadata: { dataFetchDate: '2026-10-01' },
    ways: [{ tags: { name: '', electrified: 0 }, neighbour: [], oneway: 0, len: 1,
      osmWayIds: [123], endpos: [[0, 0], [1, 180]], ways: [{ tag: 'N', nodes: [0, 0, 10, 0] }] }],
    stations: {},
  };
  const before = structuredClone(source);
  const compact = buildCompactPublishedOsmData(source);
  assert.equal(compact.metadata?.wayDefaultsEncoding, OSM_WAY_DEFAULTS_ENCODING);
  assert.equal(Object.hasOwn(compact.ways[0]!, 'neighbour'), false);
  assert.equal(Object.hasOwn(compact.ways[0]!, 'oneway'), false);
  assert.equal(Object.hasOwn(compact.ways[0]!.tags as object, 'name'), false);
  assert.deepEqual(createCoreFromOsmData(compact).rail, createCoreFromOsmData(source).rail);
  assert.notEqual(compact, source);
  assert.notEqual(compact.metadata, source.metadata);
  assert.notEqual(compact.ways[0], source.ways[0]);
  assert.deepEqual(source, before);
  assert.throws(() => buildCompactPublishedOsmData(compact), /未编码/);
  assert.throws(() => buildCompactPublishedOsmData({ ...source, metadata: { wayDefaultsEncoding: 'other-v1' } }), /未知 OSM 默认字段编码/);

  for (const field of ['neighbour', 'oneway', 'tags.name', 'metadata']) {
    const legacy: { metadata?: Record<string, unknown>; ways: Array<Record<string, unknown> & { tags: Record<string, unknown> }>; stations: {} } = structuredClone(source);
    if (field === 'metadata') delete legacy.metadata;
    else if (field === 'tags.name') delete legacy.ways[0]!.tags.name;
    else delete legacy.ways[0]![field];
    const original = structuredClone(legacy);
    const output = buildCompactPublishedOsmData(legacy);
    assert.deepEqual(output, legacy);
    assert.deepEqual(createCoreFromOsmData(output).rail, createCoreFromOsmData(legacy).rail);
    assert.deepEqual(legacy, original);
  }
  const mixed = { ...source, ways: [source.ways[0]!, { ...source.ways[0]!, tags: {} }] };
  assert.deepEqual(buildCompactPublishedOsmData(mixed), mixed, 'one noncanonical way keeps the entire dataset legacy');
  assert.throws(() => buildCompactPublishedOsmData({ ...mixed, ways: [...mixed.ways, { tags: {}, neighbour: null }] }), /neighbour/);
});

test('stage 5 rejects broken cross-file route references and publishes a complete valid bundle', async (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'ocrim-publish-bundle-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const download = join(directory, 'downloads');
  const publishedRoot = join(directory, 'public');
  const project = join(download, 'demo');
  const published = publishedRoot;
  mkdirSync(project, { recursive: true });
  const oldAssets = [prepareVersionedBrotli('OSM.json', { old: 'rail' }), prepareVersionedBrotli('trains.json', { old: 'trains' })];
  publishVersionedBrotliAssets(published, oldAssets, { version: 1, assets: Object.fromEntries(oldAssets.map(({ assetName, asset }) => [assetName, asset])) });
  const previousManifest = readFileSync(join(published, 'data-manifest.json'));
  const railway = {
    metadata: { dataFetchDate: '2026-10-01' },
    ways: [{ id: 0, len: 1000, tags: { name: '' }, neighbour: [], oneway: 0, endpos: [[0, 0], [1, 180]], ways: [{ tag: 'N', nodes: [0, 0, 10000, 0] }] }],
    stations: {
      'CR:甲': { id: 'CR:甲', name: '甲', networkId: 'CR', pos: [0, 0] as [number, number], nodes: [0] },
      'CR:乙': { id: 'CR:乙', name: '乙', networkId: 'CR', pos: [1000, 0] as [number, number], nodes: [1] },
    },
  };
  const train = { id: 'CR:G1', name: 'G1', network: 'CR', stops: [
    { stationId: 'CR:甲', station: '甲', leave: '08:00' },
    { stationId: 'CR:乙', station: '乙', arrive: '08:10' },
  ], route: { paths: [[[99, 0]]], dists: [1000] } };
  writeFileSync(join(project, 'data-process-4.json'), JSON.stringify(railway));
  for (const route of [{ dists: [1000] }, { paths: [null], dists: [1000] }, { paths: [[null]], dists: [1000] }, { paths: [[]] }]) {
    writeFileSync(join(project, 'trains-1.json'), JSON.stringify({ 'CR:G1': { ...train, route } }));
    await assert.rejects(runDataProcess5('demo', 9, { download, published: publishedRoot }), /CR:G1.*路径/);
    assert.deepEqual(readFileSync(join(published, 'data-manifest.json')), previousManifest);
    oldAssets.forEach(({ asset }) => assert.doesNotThrow(() => readFileSync(join(published, asset.path))));
  }
  writeFileSync(join(project, 'trains-1.json'), JSON.stringify({ 'CR:G1': train }));
  await assert.rejects(runDataProcess5('demo', 9, { download, published: publishedRoot }), /无效线路或节点引用/);
  assert.deepEqual(readFileSync(join(published, 'data-manifest.json')), previousManifest);
  oldAssets.forEach(({ asset }) => assert.doesNotThrow(() => readFileSync(join(published, asset.path))));
  writeFileSync(join(project, 'trains-1.json'), JSON.stringify({
    metadata: { routePathEncoding: TRAIN_ROUTE_PATH_ENCODING },
    'CR:G1': { ...train, route: { paths: [[99 * 4]], dists: [1000] } },
  }));
  await assert.rejects(runDataProcess5('demo', 9, { download, published: publishedRoot }), /无效线路或节点引用/);
  assert.deepEqual(readFileSync(join(published, 'data-manifest.json')), previousManifest);
  oldAssets.forEach(({ asset }) => assert.doesNotThrow(() => readFileSync(join(published, asset.path))));

  for (const [path, way] of [
    [[], railway.ways[0]],
    [[[0, 2], [1, 3]], railway.ways[0]],
    [[[0, 0]], { ...railway.ways[0], len: 0 }],
    [[[0, 0]], { ...railway.ways[0], ways: [{ tag: 'N', nodes: [0, 0, 0, 0] }] }],
    [[[0, 0]], { ...railway.ways[0], ways: [{ tag: 'N', nodes: [0, 0] }] }],
  ] as const) {
    writeFileSync(join(project, 'data-process-4.json'), JSON.stringify({ ...railway, ways: [way] }));
    writeFileSync(join(project, 'trains-1.json'), JSON.stringify({ 'CR:G1': { ...train, route: { paths: [path], dists: [1000] } } }));
    await assert.rejects(runDataProcess5('demo', 9, { download, published: publishedRoot }), /CR:G1 第 1 个区间缺少可运行的正长度线路/);
    assert.deepEqual(readFileSync(join(published, 'data-manifest.json')), previousManifest);
    oldAssets.forEach(({ asset }) => assert.doesNotThrow(() => readFileSync(join(published, asset.path))));
  }
  writeFileSync(join(project, 'data-process-4.json'), JSON.stringify(railway));
  train.route.paths = [[[0, 2], [0, 0], [0, 1], [1, 3]]];
  writeFileSync(join(project, 'trains-1.json'), JSON.stringify({ 'CR:G1': train }));
  for (const malformed of [{ neighbour: null }, { oneway: '0' }, { tags: { name: 0 } }]) {
    writeFileSync(join(project, 'data-process-4.json'), JSON.stringify({ ...railway, ways: [{ ...railway.ways[0], ...malformed }] }));
    await assert.rejects(runDataProcess5('demo', 9, { download, published: publishedRoot }), /OSM 线路 0/);
    assert.deepEqual(readFileSync(join(published, 'data-manifest.json')), previousManifest);
    oldAssets.forEach(({ asset }) => assert.doesNotThrow(() => readFileSync(join(published, asset.path))));
  }
  for (const wayDefaultsEncoding of ['other-v1', OSM_WAY_DEFAULTS_ENCODING]) {
    writeFileSync(join(project, 'data-process-4.json'), JSON.stringify({ ...railway, metadata: { ...railway.metadata, wayDefaultsEncoding } }));
    await assert.rejects(runDataProcess5('demo', 9, { download, published: publishedRoot }), /未知 OSM 默认字段编码|未编码/);
    assert.deepEqual(readFileSync(join(published, 'data-manifest.json')), previousManifest);
  }
  writeFileSync(join(project, 'data-process-4.json'), JSON.stringify(railway));
  await runDataProcess5('demo', 9, { download, published: publishedRoot });
  const manifest = JSON.parse(readFileSync(join(published, 'data-manifest.json'), 'utf8'));
  const decodedAssets: Record<string, unknown> = {};
  for (const logicalName of ['OSM.json', 'trains.json']) {
    const asset = manifest.assets[logicalName];
    const compressed = readFileSync(join(publishedRoot, asset.path.slice('data/'.length)));
    assert.equal(compressed.length, asset.size);
    assert.equal(createHash('sha256').update(compressed).digest('hex').slice(0, 12), asset.hash);
    const data = logicalName === 'OSM.json'
      ? decodeOsmHybrid(brotliDecompressSync(compressed))
      : JSON.parse(brotliDecompressSync(compressed).toString());
    decodedAssets[logicalName] = data;
    if (logicalName === 'OSM.json') {
      assert.equal(data.ways[0].id, undefined);
      assert.equal(Object.hasOwn(data.ways[0], 'neighbour'), false);
      assert.equal(Object.hasOwn(data.ways[0], 'oneway'), false);
      assert.equal(Object.hasOwn(data.ways[0].tags, 'name'), false);
      assert.equal(data.metadata.wayDefaultsEncoding, OSM_WAY_DEFAULTS_ENCODING);
      assert.deepEqual(asset.metadata, data.metadata);
    }
    else {
      assert.deepEqual(data['CR:G1'].stops, train.stops);
      assert.deepEqual(data['CR:G1'].route.paths, [0]);
      assert.deepEqual(decodeTrainRoute(data['CR:G1'].route, prepareTrainRoutes(data)).paths, train.route.paths);
      assert.equal(data.metadata.routePathEncoding, TRAIN_ROUTE_PATH_ENCODING);
      assert.equal(data.metadata.routeSegmentEncoding, TRAIN_ROUTE_SEGMENT_ENCODING);
      assert.deepEqual(asset.metadata, data.metadata);
    }
  }
  assert.equal(manifest.version, 1);
  const core = createCoreFromOsmData(decodedAssets['OSM.json'] as Record<string, unknown>);
  assert.deepEqual(core.rail, createCoreFromOsmData(buildDataProcess5Output(railway, '2026-10-01')).rail);
  const runtime = await replaceTrainsAsync(
    createQueryCore(decodedAssets['OSM.json']), decodedAssets['trains.json'] as RawTrainScheduleMap,
  );
  assert.deepEqual(runtime.trainsMap.get('CR:G1')?.route, train.route);
  assert.deepEqual(JSON.parse(readFileSync(join(project, 'trains-1.json'), 'utf8'))['CR:G1'], train);
  assert.deepEqual(JSON.parse(readFileSync(join(project, 'data-process-4.json'), 'utf8')), railway);
  assert.deepEqual(readdirSync(published).sort(), ['data-manifest.json', ...Object.values(manifest.assets).map((asset: any) => asset.path.slice('data/'.length))].sort());

  // 同站或同坐标的零距离区间无需运动，不应被正长度要求误拒绝。
  for (const sameStation of [true, false]) {
    const nextRailway = structuredClone(railway);
    const nextTrain = structuredClone(train);
    nextTrain.route = { paths: [[]], dists: [0] };
    if (sameStation) nextTrain.stops[1]!.stationId = 'CR:甲';
    else nextRailway.stations['CR:乙'].pos = [0, 0];
    writeFileSync(join(project, 'data-process-4.json'), JSON.stringify(nextRailway));
    writeFileSync(join(project, 'trains-1.json'), JSON.stringify({ 'CR:G1': nextTrain }));
    await assert.doesNotReject(runDataProcess5('demo', 9, { download, published: publishedRoot }));
  }

  // 原有最小旧格式仍可发布；不能借压缩给原本缺省的字段补值。
  const legacyRailway = structuredClone(railway);
  delete (legacyRailway.ways[0] as Record<string, unknown>).neighbour;
  writeFileSync(join(project, 'data-process-4.json'), JSON.stringify(legacyRailway));
  writeFileSync(join(project, 'trains-1.json'), JSON.stringify({ 'CR:G1': train }));
  await runDataProcess5('demo', 9, { download, published: publishedRoot });
  const legacyManifest = JSON.parse(readFileSync(join(published, 'data-manifest.json'), 'utf8'));
  const legacyOutput = decodeOsmHybrid(brotliDecompressSync(readFileSync(join(publishedRoot, legacyManifest.assets['OSM.json'].path.slice('data/'.length))))) as typeof legacyRailway;
  assert.equal(Object.hasOwn(legacyOutput.metadata, 'wayDefaultsEncoding'), false);
  assert.equal(Object.hasOwn(legacyOutput.ways[0]!, 'neighbour'), false);
  assert.equal(legacyOutput.ways[0]!.oneway, 0);
  assert.equal(legacyOutput.ways[0]!.tags.name, '');
  assert.deepEqual(createCoreFromOsmData(legacyOutput).rail, createCoreFromOsmData(buildDataProcess5Output(legacyRailway, '2026-10-01')).rail);
});
