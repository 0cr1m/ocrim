/** 从 China Railway GTFS 读取指定开行日的 CR 时刻表。 */
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { PROJECTS_DIRECTORY } from '../../config/paths.mts';
import { getTodayDateStr, validateProjectName, validateTrainDate } from '../lib/pipeline-options.ts';
import { resolveDownloadOptions } from '../lib/interactive-options.ts';
import { writeDownloadJsonAtomic } from '../lib/download-cache.ts';
import { mergeSchedule } from '../lib/schedule.ts';
import { readGtfsArchive } from '../lib/gtfs.ts';
import { crSourceTransport, prepareCrSource, type CrSourceTransport } from '../lib/cr-sources.ts';

const USAGE = `Usage: npm run download-CR:gtfs -- --projectname=<项目> [--train-date=YYYY-MM-DD] [--refresh]
默认复用校验后的 GTFS 发布包，--refresh 获取最新版本。`;

export interface GtfsDownloadOptions {
  directory: string;
  trainDate: string;
  refresh?: boolean;
  transport?: CrSourceTransport;
}

export function parseGtfsDownloadOptions(args: string[]): GtfsDownloadOptions | null {
  try {
    const { values } = parseArgs({ args, options: { projectname: { type: 'string' }, 'train-date': { type: 'string' },
      refresh: { type: 'boolean', default: false }, help: { type: 'boolean', default: false } } });
    if (values.help) { console.log(USAGE); return null; }
    return { directory: path.join(PROJECTS_DIRECTORY, validateProjectName(values.projectname)),
      trainDate: validateTrainDate(values['train-date'] ?? getTodayDateStr()), refresh: values.refresh };
  } catch (error) { throw new Error(`${error instanceof Error ? error.message : String(error)}\n${USAGE}`, { cause: error }); }
}

/** 转换成功后才提交 GTFS 缓存和项目时刻表。 */
export async function runDownloadCRGtfs(options: GtfsDownloadOptions): Promise<void> {
  const trainDate = validateTrainDate(options.trainDate);
  const directory = path.resolve(options.directory);
  const gtfs = await prepareCrSource(directory, 'gtfs', options.refresh ?? false, options.transport ?? crSourceTransport);
  try {
    const result = readGtfsArchive(gtfs.file, trainDate);
    const provenance = { source: 'ChinaRailwayGTFS', gtfs: gtfs.metadata,
      convertedAt: new Date().toISOString(), trainScheduleDate: trainDate,
      totalTrainCount: result.totalTrainCount, selectedTrainCount: result.selectedTrainCount,
      totalScheduleEntries: Object.keys(result.schedule).length,
      skippedTrains: result.skippedTrains, correctedArrivals: result.correctedArrivals };
    gtfs.commit();
    writeDownloadJsonAtomic(path.join(directory, 'gtfs', `${trainDate}.json`), { metadata: provenance, trains: result.schedule }, true);
    writeDownloadJsonAtomic(path.join(directory, 'station_info.json'), result.stations, true);
    writeDownloadJsonAtomic(path.join(directory, 'train_schedule_CR.json'), result.schedule, true);
    mergeSchedule(directory, trainDate, gtfs.metadata.lastModified ?? gtfs.metadata.publishedAt);
    console.log(`GTFS：${trainDate} 共 ${provenance.selectedTrainCount} 个车次。`);
    console.log(`GTFS：修正 ${result.correctedArrivals.length} 个跨午夜到达日期，跳过 ${result.skippedTrains.length} 个不足两个停站的车次。`);
    console.log(`来源、跳过车次与修正记录见 gtfs/${trainDate}.json。`);
  } finally { gtfs.cleanup(); }
}

export async function runCrDownloadCli(args = process.argv.slice(2)): Promise<void> {
  const selected = args.length === 0 ? await resolveDownloadOptions('download-CR:gtfs', args, { train: true }) : null;
  const options = args.length > 0 ? parseGtfsDownloadOptions(args) : selected ? {
    directory: path.join(PROJECTS_DIRECTORY, selected.projectname), trainDate: selected.trainDate!, refresh: selected.refresh,
  } : null;
  if (options) await runDownloadCRGtfs(options);
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) await runCrDownloadCli();
