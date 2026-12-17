/** 下载路路通离线数据包，转换所选日期后生成项目 CR 时刻表。 */
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { PROJECTS_DIRECTORY } from '../../config/paths.mts';
import { crSourceTransport, type CrSourceTransport } from '../lib/cr-sources.ts';
import { writeDownloadJsonAtomic } from '../lib/download-cache.ts';
import { resolveDownloadOptions } from '../lib/interactive-options.ts';
import { readLltskbArchive } from '../lib/lltskb.ts';
import { validateTrainDate } from '../lib/pipeline-options.ts';
import { mergeSchedule } from '../lib/schedule.ts';

const ARCHIVE_URL = 'http://down.lltskb.com/an.db';

export interface LltskbDownloadOptions {
  directory: string;
  trainDate: string;
  refresh?: boolean;
  transport?: Pick<CrSourceTransport, 'download'>;
}

function readCachedLltskbLastModified(metadataPath: string): string | undefined {
  if (!fs.existsSync(metadataPath)) return undefined;
  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(metadataPath, 'utf8'));
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      const raw = (parsed as Record<string, unknown>).lastModified;
      if (typeof raw === 'string' && raw.trim()) return raw.trim();
    }
  } catch { /* ignore invalid cache metadata */ }
  return undefined;
}

async function downloadLltskbArchive(file: string, transport: Pick<CrSourceTransport, 'download'>): Promise<string | undefined> {
  const output = process.stdout;
  const isTerminal = output.isTTY === true;
  const startMessage = '路路通：正在从上游下载 an.db。';
  output.write(isTerminal ? startMessage : `${startMessage}\n`);
  let received = 0;
  let total: number | undefined;
  const progress = isTerminal ? setInterval(() => {
    if (received === 0) {
      output.write('\r\x1b[2K路路通：正在等待上游发送数据。');
      return;
    }
    const size = `${(received / 1024).toFixed(0)} KiB`;
    const expected = total ? ` / ${(total / 1024).toFixed(0)} KiB` : '';
    output.write(`\r\x1b[2K路路通：已接收 ${size}${expected}。`);
  }, 1000) : undefined;
  try {
    const result = await transport.download(ARCHIVE_URL, file, isTerminal ? (loaded, expected) => {
      received = loaded;
      total = expected;
    } : undefined);
    return result?.lastModified;
  } finally {
    if (progress) {
      clearInterval(progress);
      output.write('\n');
    }
  }
}

export async function runDownloadCRLltskb(options: LltskbDownloadOptions): Promise<void> {
  const trainDate = validateTrainDate(options.trainDate);
  const directory = path.resolve(options.directory);
  const root = path.join(directory, 'lltskb');
  const cache = path.join(root, 'an.db');
  const sourceMetadataPath = path.join(root, 'source.json');
  fs.mkdirSync(root, { recursive: true });
  const staging = options.refresh || !fs.existsSync(cache) || fs.statSync(cache).size === 0
    ? fs.mkdtempSync(path.join(root, '.download-')) : undefined;
  try {
    const archive = staging ? path.join(staging, 'an.db') : cache;
    const downloadedLastModified = staging
      ? await downloadLltskbArchive(archive, options.transport ?? crSourceTransport)
      : undefined;
    const dataLastModified = staging
      ? downloadedLastModified
      : readCachedLltskbLastModified(sourceMetadataPath);
    const archiveOrigin = staging ? '下载的' : '缓存的';
    console.log(`路路通：正在从${archiveOrigin} an.db 提取 ${trainDate} 的时刻表。`);
    const { schedule, stations, stationEntries, selectedTrainCount } = readLltskbArchive(archive, trainDate);
    if (staging) {
      fs.renameSync(archive, cache);
      writeDownloadJsonAtomic(sourceMetadataPath, {
        source: 'lltskb',
        sourceUrl: ARCHIVE_URL,
        ...(downloadedLastModified ? { lastModified: downloadedLastModified } : {}),
        downloadedAt: new Date().toISOString(),
      }, true);
    }
    writeDownloadJsonAtomic(path.join(root, `${trainDate.replaceAll('-', '')}.json`), schedule, true);
    writeDownloadJsonAtomic(path.join(root, 'station_name.json'), stationEntries, true);
    writeDownloadJsonAtomic(path.join(directory, 'station_info.json'), stations, true);
    writeDownloadJsonAtomic(path.join(directory, 'train_schedule_CR.json'), schedule, true);
    mergeSchedule(directory, trainDate, dataLastModified);
    const totalEntries = Object.keys(schedule).length;
    const variantSuffix = totalEntries > selectedTrainCount ? `（含多日期版本共 ${totalEntries} 条）` : '';
    console.log(`路路通：${trainDate} 共 ${selectedTrainCount} 个车次${variantSuffix}，车站资料 ${stationEntries.length} 条。`);
  } finally {
    if (staging) fs.rmSync(staging, { recursive: true, force: true });
  }
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  if (args.includes('--help')) {
    console.log('Usage: npm run download-CR:lltskb -- --projectname=<项目> [--train-date=YYYY-MM-DD] [--refresh]');
  } else {
    const options = await resolveDownloadOptions('download-CR:lltskb', args, { train: true });
    if (options) await runDownloadCRLltskb({
      directory: path.join(PROJECTS_DIRECTORY, options.projectname), trainDate: options.trainDate!, refresh: options.refresh,
    });
  }
}
