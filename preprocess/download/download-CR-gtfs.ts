/** GTFS 提供 CR 时刻表，RailGo 官方离线库按车次 ID 补充车型和站点资料。 */
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { PROJECTS_DIRECTORY } from '../../config/paths.mts';
import { getTodayDateStr, validateProjectName, validateTrainDate } from '../lib/pipeline-options.ts';
import { resolveDownloadOptions } from '../lib/interactive-options.ts';
import { writeDownloadJsonAtomic } from '../lib/download-cache.ts';
import { mergeSchedule } from '../lib/schedule.ts';
import { readGtfsArchive } from '../lib/gtfs.ts';
import { crSourceTransport, prepareCrSource, supplementRailgo, type CrSourceTransport, type PreparedCrSource } from '../lib/cr-sources.ts';

const USAGE = `Usage: npm run download-CR:gtfs -- --projectname=<项目> [--train-date=YYYY-MM-DD] [--refresh]
GTFS 提供时刻表，RailGo 补充车型；默认复用校验后的两份缓存，--refresh 获取最新版本。`;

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

/** 下载和转换全部成功后才提交缓存，某一来源失败时保留原时刻表。 */
export async function runDownloadCRGtfs(options: GtfsDownloadOptions): Promise<void> {
  validateTrainDate(options.trainDate);
  const directory = path.resolve(options.directory), transport = options.transport ?? crSourceTransport;
  const prepared: PreparedCrSource[] = [];
  try {
    const gtfs = await prepareCrSource(directory, 'gtfs', options.refresh ?? false, transport); prepared.push(gtfs);
    const result = readGtfsArchive(gtfs.file, options.trainDate);
    const railgo = await prepareCrSource(directory, 'railgo', options.refresh ?? false, transport); prepared.push(railgo);
    const supplement = supplementRailgo(railgo.file, result.schedule, result.stations);
    const provenance = { source: 'ChinaRailwayGTFS+RailGo', gtfs: gtfs.metadata, railgo: railgo.metadata,
      convertedAt: new Date().toISOString(), trainScheduleDate: options.trainDate,
      totalTrainCount: result.totalTrainCount, selectedTrainCount: Object.keys(result.schedule).length,
      skippedTrains: result.skippedTrains, correctedArrivals: result.correctedArrivals, ...supplement };
    for (const source of prepared) source.commit();
    writeDownloadJsonAtomic(path.join(directory, 'gtfs', `${options.trainDate}.json`), { metadata: provenance, trains: result.schedule }, true);
    writeDownloadJsonAtomic(path.join(directory, 'station_info.json'), result.stations, true);
    writeDownloadJsonAtomic(path.join(directory, 'train_schedule_CR.json'), result.schedule, true);
    mergeSchedule(directory, options.trainDate);
    console.log(`GTFS：${options.trainDate} 共 ${provenance.selectedTrainCount} 个车次；RailGo 匹配 ${supplement.matchedTrains} 个，补充车型 ${supplement.trainsWithCar} 个。`);
    console.log(`GTFS：修正 ${result.correctedArrivals.length} 个跨午夜到达日期，跳过 ${result.skippedTrains.length} 个不足两个停站的车次。`);
    console.log(`完整来源、未匹配车次与修正记录见 gtfs/${options.trainDate}.json。`);
  } finally { for (const source of prepared) source.cleanup(); }
}

export async function runCrDownloadCli(args = process.argv.slice(2)): Promise<void> {
  const selected = args.length === 0 ? await resolveDownloadOptions('download-CR:gtfs', args, { train: true }) : null;
  const options = args.length > 0 ? parseGtfsDownloadOptions(args) : selected ? {
    directory: path.join(PROJECTS_DIRECTORY, selected.projectname), trainDate: selected.trainDate!, refresh: selected.refresh,
  } : null;
  if (options) await runDownloadCRGtfs(options);
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) await runCrDownloadCli();
