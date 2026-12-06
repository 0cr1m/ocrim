import { parseArgs } from 'node:util';

export interface DownloadOptions {
  projectname: string;
  trainDate?: string;
  refresh: boolean;
  skipDownload: boolean;
  force: boolean;
}

const PROJECT_EXAMPLE = '20260930';

/**
 * 功能：返回本机时区的当天日期，供车次查询默认值及下载元数据使用。
 * 输入：可注入的当前时间；默认系统时间。
 * 输出：YYYY-MM-DD 日期字符串。
 * 边界与异常：使用本机时区，不根据项目目录名推断日期。
 * 副作用：无。
 */
export function getTodayDateStr(now: Date = new Date()): string {
  return now.toLocaleDateString('sv-SE');
}

/**
 * 功能：校验车次查询日期；项目目录名不参与此校验。
 * 输入：YYYY-MM-DD 字符串。
 * 输出：通过校验的原字符串。
 * 边界与异常：格式错误或无效日历日期时抛错。
 * 副作用：无。
 */
export function validateTrainDate(value: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    throw new Error('--train-date must use YYYY-MM-DD.');
  }
  const parsed = new Date(`${value}T00:00:00Z`);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value) {
    throw new Error('--train-date must be a valid calendar date.');
  }
  return value;
}

/**
 * 功能：限制 projectname 为单个安全目录名。
 * 输入：命令行选项值。
 * 输出：可用于 local/projects 子目录的名称。
 * 边界与异常：拒绝空值、路径分隔符、特殊目录名和控制字符。
 * 副作用：无。
 */
export function validateProjectName(value: string | undefined): string {
  if (!value || !value.trim()) throw new Error('--projectname is required.');
  if (value !== value.trim() || value === '.' || value === '..'
    || value.includes('/') || value.includes('\\')
    || Array.from(value).some((character) => {
      const code = character.charCodeAt(0);
      return code <= 31 || code === 127;
    })) {
    throw new Error('--projectname must be a single directory name without slashes or control characters.');
  }
  return value;
}

/**
 * 功能：为解析错误附上可直接复制的完整 npm 命令。
 * 输入：命令名、选项说明、解析回调。
 * 输出：回调的解析结果。
 * 边界与异常：回调报错时抛出带用法的新错误。
 * 副作用：无。
 */
function withUsage<T>(command: string, suffix: string, parse: () => T): T {
  try {
    return parse();
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(`${detail}\nExample: npm run ${command} -- --projectname=${PROJECT_EXAMPLE}\n${commandUsage(command, suffix)}`, { cause: error });
  }
}

function commandUsage(command: string, suffix: string): string {
  return `Usage: npm run ${command} -- --projectname=${PROJECT_EXAMPLE}${suffix}`;
}

/**
 * 功能：解析独立下载命令，共享目录及车次日期的校验规则。
 * 输入：命令名、参数和该下载器支持的选项。
 * 输出：下载项目、可选车次日期和 osmium 标志。
 * 边界与异常：车次日期未指定时取本机当天；非法选项附完整用法。
 * 副作用：无。
 */
export function parseDownloadOptions(
  command: string,
  args: string[] = process.argv.slice(2),
  options: { train?: boolean; osmium?: boolean } = {},
): DownloadOptions {
  const suffix = `${options.train ? ' [--train-date=YYYY-MM-DD]' : ''} [--refresh]${options.osmium ? ' [--skip-download] [--force]' : ''}`;
  return withUsage(command, suffix, () => {
    const { values } = parseArgs({
      args,
      options: {
        projectname: { type: 'string' },
        refresh: { type: 'boolean', default: false },
        ...(options.train ? { 'train-date': { type: 'string' as const } } : {}),
        ...(options.osmium ? { 'skip-download': { type: 'boolean' as const }, force: { type: 'boolean' as const } } : {}),
      },
    });
    if (values.refresh && values['skip-download']) {
      throw new Error('--refresh cannot be combined with --skip-download.');
    }
    return {
      projectname: validateProjectName(values.projectname),
      ...(options.train ? { trainDate: values['train-date'] ? validateTrainDate(String(values['train-date'])) : getTodayDateStr() } : {}),
      refresh: values.refresh,
      skipDownload: Boolean(values['skip-download']),
      force: Boolean(values.force),
    };
  });
}


// 项目参数与日期

export type BrotliQuality = 9 | 11;

/** 发布优先缩小文件；本地快速迭代仍可显式选择 quality 9。 */
export const DEFAULT_BROTLI_QUALITY: BrotliQuality = 11;

const PIPELINE_OPTION_USAGE = ' [--download-osm=osmium] [--download-cr=gtfs|railgo|lltskb] [--download-tr] [--train-date=YYYY-MM-DD] [--refresh] [--download-only] [--brotli-quality=9|11] [--keep-intermediate] [--railgo-comparison] [--osmium-skip-download] [--osmium-force]';
export const PIPELINE_USAGE = commandUsage('preprocess', PIPELINE_OPTION_USAGE);

export type OsmSource = 'osmium';

export type CrSource = 'gtfs' | 'railgo' | 'lltskb';

export interface PipelineOptions {
  projectname: string;
  quality: BrotliQuality;
  keepIntermediate: boolean;
  railgoComparison: boolean;
  downloadOsm?: OsmSource;
  downloadCr?: CrSource;
  downloadTr: boolean;
  trainDate?: string;
  refresh: boolean;
  osmiumSkipDownload: boolean;
  osmiumForce: boolean;
  downloadOnly: boolean;
}

/**
 * 功能：解析独立压缩参数，保留供发布阶段和测试使用。
 * 输入：命令行参数。
 * 输出：Brotli quality 9 或 11。
 * 边界与异常：拒绝未知选项和其他级别。
 * 副作用：无。
 */
export function parseBrotliQuality(args: string[] = process.argv.slice(2)): BrotliQuality {
  const { values } = parseArgs({ args, options: { 'brotli-quality': { type: 'string', default: String(DEFAULT_BROTLI_QUALITY) } } });
  const quality = values['brotli-quality'];
  if (quality !== '9' && quality !== '11') throw new Error('--brotli-quality must be 9 or 11.');
  return quality === '9' ? 9 : 11;
}

/**
 * 功能：解析流水线参数；未指定下载选项时只处理已有数据。
 * 输入：命令行参数。
 * 输出：项目名、可选下载来源、车次日期、压缩级别及中间文件保留选项。
 * 边界与异常：拒绝无效组合、非法日期及不安全的项目名，并附完整用法。
 * 副作用：无。
 */
export function parsePipelineOptions(args: string[] = process.argv.slice(2)): PipelineOptions {
  return withUsage('preprocess', PIPELINE_OPTION_USAGE, () => {
    const { values } = parseArgs({
      args,
      options: {
        projectname: { type: 'string' },
        'brotli-quality': { type: 'string', default: String(DEFAULT_BROTLI_QUALITY) },
        'keep-intermediate': { type: 'boolean', default: false },
        'railgo-comparison': { type: 'boolean', default: false },
        'download-osm': { type: 'string' },
        'download-cr': { type: 'string' },
        'download-tr': { type: 'boolean', default: false },
        'train-date': { type: 'string' },
        refresh: { type: 'boolean', default: false },
        'download-only': { type: 'boolean', default: false },
        'osmium-skip-download': { type: 'boolean', default: false },
        'osmium-force': { type: 'boolean', default: false },
      },
    });
    const quality = values['brotli-quality'];
    if (quality !== '9' && quality !== '11') throw new Error('--brotli-quality must be 9 or 11.');
    const osm = values['download-osm'];
    if (osm !== undefined && osm !== 'osmium') {
      throw new Error('--download-osm must be osmium.');
    }
    const cr = values['download-cr'];
    if (cr !== undefined && cr !== 'gtfs' && cr !== 'railgo' && cr !== 'lltskb') {
      throw new Error('--download-cr must be gtfs, railgo, or lltskb.');
    }
    if (values['train-date'] && !cr && !values['download-tr']) {
      throw new Error('--train-date requires --download-cr or --download-tr.');
    }
    if ((values['osmium-skip-download'] || values['osmium-force']) && osm !== 'osmium') {
      throw new Error('--osmium-skip-download and --osmium-force require --download-osm=osmium.');
    }
    if (values.refresh && !osm && !cr && !values['download-tr']) {
      throw new Error('--refresh requires at least one download source.');
    }
    if (values['download-only'] && !osm && !cr && !values['download-tr']) {
      throw new Error('--download-only requires at least one download source.');
    }
    if (values.refresh && values['osmium-skip-download']) {
      throw new Error('--refresh cannot be combined with --osmium-skip-download.');
    }
    return {
      projectname: validateProjectName(values.projectname),
      quality: quality === '9' ? 9 : 11,
      keepIntermediate: values['keep-intermediate'],
      railgoComparison: values['railgo-comparison'],
      ...(osm && { downloadOsm: osm }),
      ...(cr && { downloadCr: cr }),
      downloadTr: values['download-tr'],
      ...(cr || values['download-tr'] ? { trainDate: values['train-date'] ? validateTrainDate(values['train-date']) : getTodayDateStr() } : {}),
      refresh: values.refresh,
      osmiumSkipDownload: values['osmium-skip-download'],
      osmiumForce: values['osmium-force'],
      downloadOnly: values['download-only'],
    };
  });
}

/** 独立阶段只解析项目目录，不接受下载或发布选项。 */
export function parseProjectName(args: string[] = process.argv.slice(2), command = 'preprocess'): string {
  return withUsage(command, '', () => {
    const { values } = parseArgs({ args, options: { projectname: { type: 'string' } } });
    return validateProjectName(values.projectname);
  });
}

export interface PublishOptions { projectname: string; quality: BrotliQuality; railgoComparison: boolean }

/** 发布阶段接收项目目录、压缩级别和可选的 RailGo 参考轨迹开关。 */
export function parsePublishOptions(args: string[] = process.argv.slice(2)): PublishOptions {
  return withUsage('preprocess', ' [--brotli-quality=9|11] [--railgo-comparison]', () => {
    const { values } = parseArgs({ args, options: {
      projectname: { type: 'string' },
      'brotli-quality': { type: 'string', default: String(DEFAULT_BROTLI_QUALITY) },
      'railgo-comparison': { type: 'boolean', default: false },
    } });
    return {
      projectname: validateProjectName(values.projectname),
      quality: parseBrotliQuality(['--brotli-quality=' + values['brotli-quality']]),
      railgoComparison: values['railgo-comparison'],
    };
  });
}
