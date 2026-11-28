import { PROJECTS_DIRECTORY, PUBLISHED_DIRECTORY } from '../../config/paths.mts';
import fs from 'node:fs';
import path from 'node:path';
import { createInterface } from 'node:readline/promises';
import {
  DEFAULT_BROTLI_QUALITY,
  getTodayDateStr,
  parseBrotliQuality,
  parsePipelineOptions,
  type PipelineOptions,
  parseDownloadOptions,
  validateProjectName,
  validateTrainDate,
  type DownloadOptions,
} from './pipeline-options.ts';

export interface PromptIO {
  ask(question: string): Promise<string>;
  write(message: string): void;
  colors?: boolean;
}

export interface ProjectInventory {
  projectname: string;
  files: Record<string, { exists: boolean; size: number; modified: string }>;
  publishedFiles: Record<string, { exists: boolean; size: number; modified: string }>;
  trainDate?: string;
  osmiumPbfCount: number;
  hasRailgoCache: boolean;
}

interface ProjectSelection {
  name: string;
  isNew: boolean;
}

type StatusTone = 'existing' | 'missing' | 'date';

/**
 * 功能：仅在支持 ANSI 颜色的交互终端启用状态高亮。
 * 输入：终端是否为 TTY。
 * 输出：是否可输出颜色；尊重 NO_COLOR 和 dumb 终端。
 * 边界与异常：重定向输出时始终返回 false。
 * 副作用：读取环境变量。
 */
export function terminalSupportsColor(isTTY: boolean | undefined): boolean {
  return Boolean(isTTY) && !('NO_COLOR' in process.env) && process.env.TERM !== 'dumb';
}

/**
 * 功能：为文件状态或日期添加可选的终端颜色。
 * 输入：原文本、语义色和颜色开关。
 * 输出：ANSI 高亮文本或原文本。
 * 边界与异常：关闭颜色时不添加控制字符。
 * 副作用：无。
 */
function colorize(value: string, tone: StatusTone, colors = false): string {
  if (!colors) return value;
  const code = tone === 'existing' ? '32' : tone === 'missing' ? '31' : '1;33';
  return `\x1b[${code}m${value}\x1b[0m`;
}

/**
 * 功能：将交互选择后的参数安全地展示为可复制的 shell 命令。
 * 输入：单个命令行参数。
 * 输出：必要时经过单引号转义的参数文本。
 * 边界与异常：包含空格或 shell 特殊字符时使用引号，不改变实际传给子进程的参数。
 * 副作用：无。
 */
function displayArg(value: string): string {
  return /^[\w./:=-]+$/.test(value) ? value : `'${value.replace(/'/g, "'\\''")}'`;
}

/**
 * 功能：列出可复用的项目目录，供交互模式选择。
 * 输入：无。
 * 输出：按名称倒序排列的全部目录名。
 * 边界与异常：local/projects 不存在时返回空数组。
 * 副作用：读取 local/projects 目录。
 */
function listProjects(): string[] {
  if (!fs.existsSync(PROJECTS_DIRECTORY)) return [];
  return fs.readdirSync(PROJECTS_DIRECTORY, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort((a, b) => b.localeCompare(a));
}

/**
 * 功能：从旧版合并时刻表的文件尾部读取车次日期，避免加载完整大文件。
 * 输入：trains-0.json 路径。
 * 输出：找到的日期或 undefined。
 * 边界与异常：文件不存在或尾部不含日期时返回 undefined。
 * 副作用：只读文件尾部。
 */
function readLegacyTrainDate(filePath: string): string | undefined {
  if (!fs.existsSync(filePath)) return undefined;
  const size = fs.statSync(filePath).size;
  const length = Math.min(size, 4096);
  const buffer = Buffer.alloc(length);
  const descriptor = fs.openSync(filePath, 'r');
  try {
    fs.readSync(descriptor, buffer, 0, length, size - length);
  } finally {
    fs.closeSync(descriptor);
  }
  return /"trainScheduleDate"\s*:\s*"(\d{4}-\d{2}-\d{2})"/.exec(buffer.toString('utf8'))?.[1];
}

/**
 * 功能：读取项目的原始数据、缓存及处理产物状态。
 * 输入：项目名和 local/projects 根目录（测试可注入临时根目录）。
 * 输出：文件存在性、大小、修改时间和可选车次日期。
 * 边界与异常：不存在的项目返回全缺失状态；日期记录损坏时不猜测日期。
 * 副作用：只读文件系统。
 */
export function inspectProject(projectname: string, downloadRoot = PROJECTS_DIRECTORY, publishedRoot = PUBLISHED_DIRECTORY): ProjectInventory {
  validateProjectName(projectname);
  const root = path.join(downloadRoot, projectname);
  const trackedFiles = [
    'data-process-0.json', 'train_schedule_CR.json', 'train_schedule_TR.json',
    'trains-0.json',
  ];
  const files = Object.fromEntries(trackedFiles.map((name) => {
    const filePath = path.join(root, name);
    if (!fs.existsSync(filePath)) return [name, { exists: false, size: 0, modified: '' }];
    const stat = fs.statSync(filePath);
    return [name, {
      exists: stat.isFile(),
      size: stat.size,
      modified: stat.mtime.toLocaleString('sv-SE', { hour12: false }),
    }];
  }));
  const publicData = publishedRoot;
  const publishedFiles = Object.fromEntries(['OSM', 'trains'].map((name) => {
    const matches = fs.existsSync(publicData)
      ? fs.readdirSync(publicData).filter((entry) => new RegExp(`^${name}\\.[0-9a-f]{12}\\.${name === 'OSM' ? '(?:json|bin)' : 'json'}\\.br$`).test(entry))
      : [];
    const newest = matches.map((entry) => {
      const stat = fs.statSync(path.join(publicData, entry));
      return { name: entry, stat };
    }).filter(({ stat }) => stat.isFile()).sort((a, b) => b.stat.mtimeMs - a.stat.mtimeMs)[0];
    return [name, newest ? {
      exists: true,
      size: newest.stat.size,
      modified: newest.stat.mtime.toLocaleString('sv-SE', { hour12: false }),
    } : { exists: false, size: 0, modified: '' }];
  }));
  const countFiles = (directory: string, extension: string): number => {
    const dirPath = path.join(root, directory);
    return fs.existsSync(dirPath)
      ? fs.readdirSync(dirPath).filter((name) => name.endsWith(extension)).length : 0;
  };
  const datePath = path.join(root, 'train-date.json');
  let trainDate: string | undefined;
  if (fs.existsSync(datePath)) {
    try {
      const data: unknown = JSON.parse(fs.readFileSync(datePath, 'utf8'));
      if (data && typeof data === 'object' && 'trainScheduleDate' in data
        && typeof data.trainScheduleDate === 'string') trainDate = data.trainScheduleDate;
    } catch {
      // 概览只读且不阻止打开项目；下载器会对损坏的日期记录报错。
    }
  }
  trainDate ??= readLegacyTrainDate(path.join(root, 'trains-0.json'));
  return {
    projectname,
    files,
    publishedFiles,
    ...(trainDate ? { trainDate } : {}),
    osmiumPbfCount: countFiles(path.join('osmium', 'pbf'), '.pbf'),
    hasRailgoCache: fs.existsSync(path.join(root, 'railgo', 'railgo.sqlite')),
  };
}

/**
 * 功能：按来源、合并数据、预处理输入和发布产物展示依赖关系。
 * 输入：问答接口和项目概览。
 * 输出：无。
 * 边界与异常：没有目标产物时提示暂无；不展示临时缓存或内部状态。
 * 副作用：通过问答接口输出状态。
 */
function showInventory(io: PromptIO, inventory: ProjectInventory): void {
  const status = (file?: { exists: boolean; size: number; modified: string }): string => file?.exists
    ? `${colorize('已有', 'existing', io.colors)}，${(file.size / 1e6).toFixed(1)} MB，更新：${colorize(file.modified, 'date', io.colors)}`
    : colorize('缺失', 'missing', io.colors);
  const fileLabel = (name: string, file?: { exists: boolean }): string =>
    colorize(name, file?.exists ? 'existing' : 'missing', io.colors);
  io.write(`\n项目 ${inventory.projectname} 的数据依赖：`);
  io.write(`  OSM 下载 → ${fileLabel('data-process-0.json', inventory.files['data-process-0.json'])}（${status(inventory.files['data-process-0.json'])}）`);
  io.write(`  CR 下载  → ${fileLabel('train_schedule_CR.json', inventory.files['train_schedule_CR.json'])}（${status(inventory.files['train_schedule_CR.json'])}）`);
  io.write(`  TR 下载  → ${fileLabel('train_schedule_TR.json', inventory.files['train_schedule_TR.json'])}（${status(inventory.files['train_schedule_TR.json'])}）`);
  io.write(`  CR + TR → ${fileLabel('trains-0.json', inventory.files['trains-0.json'])}（${status(inventory.files['trains-0.json'])}）`);
  io.write(`  ${fileLabel('data-process-0.json', inventory.files['data-process-0.json'])} + ${fileLabel('trains-0.json', inventory.files['trains-0.json'])} → 数据预处理 → .br 发布数据`);
  if (inventory.trainDate) io.write(`  最近选用的车次日期：${colorize(inventory.trainDate, 'date', io.colors)}`);
  io.write(`\n${PUBLISHED_DIRECTORY}/（共享发布目录，不一定来自当前项目）：`);
  for (const name of ['OSM', 'trains']) {
    const fileName = name === 'OSM' ? `${name}.*.{json,bin}.br` : `${name}.*.json.br`;
    io.write(`  - ${fileLabel(fileName, inventory.publishedFiles[name])}（${status(inventory.publishedFiles[name])}）`);
  }
}

/**
 * 功能：在现有项目列表和明确的“新建项目”选项间选择。
 * 输入：问答接口、现有项目名及建议的新项目名称。
 * 输出：已校验的项目名及是否新建。
 * 边界与异常：新项目名不得与现有项目重复；错误输入会重新询问。
 * 副作用：通过问答接口输出提示并读取用户输入。
 */
async function askProject(io: PromptIO, projects: string[], defaultName: string, downloadRoot: string): Promise<ProjectSelection> {
  io.write(`\n选择数据项目（${PROJECTS_DIRECTORY}/<projectname>）：`);
  for (const [index, project] of projects.entries()) io.write(`  ${index + 1}. 打开 ${project}`);
  io.write('  0. 新建项目');
  const fallback = projects.length > 0 ? '1' : '0';
  while (true) {
    const choice = (await io.ask(`选择 [${fallback}]：`)).trim() || fallback;
    if (choice !== '0') {
      const existing = /^\d+$/.test(choice) ? projects[Number(choice) - 1] : undefined;
      if (existing) return { name: existing, isNew: false };
      io.write('请输入项目编号或 0 新建。');
      continue;
    }
    while (true) {
      const answer = (await io.ask(`新项目名称 [${defaultName}]：`)).trim() || defaultName;
      try {
        const name = validateProjectName(answer);
        if (projects.includes(name) || fs.existsSync(path.join(downloadRoot, name))) {
          io.write('该项目已存在，请从列表中打开，或输入另一名称。');
          continue;
        }
        io.write(`新项目 ${name} 将在确认执行后创建。`);
        return { name, isNew: true };
      } catch (error) {
        io.write(error instanceof Error ? error.message : String(error));
      }
    }
  }
}

/**
 * 功能：从编号菜单选择一个值。
 * 输入：提示文本、编号和值列表、默认编号。
 * 输出：所选值。
 * 边界与异常：无效编号会重新询问。
 * 副作用：通过问答接口输出提示并读取用户输入。
 */
async function askChoice<T>(io: PromptIO, title: string, choices: Array<[string, string, T]>, fallback: string): Promise<T> {
  io.write(`\n${title}`);
  for (const [key, label] of choices) io.write(`  ${key}. ${label}`);
  while (true) {
    const answer = (await io.ask(`选择 [${fallback}]：`)).trim() || fallback;
    const choice = choices.find(([key]) => key === answer);
    if (choice) return choice[2];
    io.write('请输入菜单中的编号。');
  }
}

/**
 * 功能：询问是或否。
 * 输入：提示文本与默认值。
 * 输出：用户的布尔选择。
 * 边界与异常：仅接受 y/yes/n/no 或回车，非法输入会重问。
 * 副作用：通过问答接口读取用户输入。
 */
async function askYesNo(io: PromptIO, title: string, defaultYes = false): Promise<boolean> {
  while (true) {
    const answer = (await io.ask(`${title} ${defaultYes ? '[Y/n]' : '[y/N]'}：`)).trim().toLowerCase();
    if (!answer) return defaultYes;
    if (answer === 'y' || answer === 'yes') return true;
    if (answer === 'n' || answer === 'no') return false;
    io.write('请输入 y 或 n。');
  }
}

/**
 * 功能：询问车次日期，回车使用本机当天。
 * 输入：问答接口和默认日期。
 * 输出：通过日历校验的日期。
 * 边界与异常：无效日期会提示并重新询问。
 * 副作用：通过问答接口读取用户输入。
 */
async function askTrainDate(io: PromptIO, today: string): Promise<string> {
  while (true) {
    const answer = (await io.ask(`车次日期 YYYY-MM-DD [${colorize(today, 'date', io.colors)}]：`)).trim() || today;
    try {
      return validateTrainDate(answer);
    } catch (error) {
      io.write(error instanceof Error ? error.message : String(error));
    }
  }
}

/**
 * 功能：收集独立下载命令的交互式选项。
 * 输入：问答接口、命令名、支持的选项、现有项目、默认日期和下载根目录。
 * 输出：确认后返回参数；取消时返回 null。
 * 边界与异常：仅车次下载询问日期，只有 osmium 询问专属选项。
 * 副作用：仅通过问答接口交互，不下载数据。
 */
export async function collectDownloadArgs(
  io: PromptIO,
  command: string,
  options: { train?: boolean; osmium?: boolean } = {},
  projects: string[] = listProjects(),
  today: string = getTodayDateStr(),
  downloadRoot = PROJECTS_DIRECTORY,
): Promise<string[] | null> {
  const project = await askProject(io, projects, today, downloadRoot);
  const inventory = inspectProject(project.name, downloadRoot);
  showInventory(io, inventory);
  const outputFile = command.startsWith('download-CR') ? 'train_schedule_CR.json'
    : command === 'download-TR' ? 'train_schedule_TR.json' : 'data-process-0.json';
  const hasOutput = Boolean(inventory.files[outputFile]?.exists);
  const mode = project.isNew ? 'download' : await askChoice(io, '如何处理此项目的数据？', [
    ['0', '不下载，返回', 'cancel'],
    ['1', '下载缺失文件（逐文件续传）', 'download'],
    ...(hasOutput ? [['2', '重新下载（删除已有来源文件）', 'refresh'] as [string, string, string]] : []),
  ], '1');
  if (mode === 'cancel') return null;
  if (project.isNew) io.write('新项目尚无数据，将在确认后下载。');
  if (options.train && inventory.trainDate) io.write(`最近选用的车次日期：${colorize(inventory.trainDate, 'date', io.colors)}。可直接选择新日期。`);
  const trainDate = options.train ? await askTrainDate(io, today) : undefined;
  if (trainDate) io.write(`本次车次日期：${colorize(trainDate, 'date', io.colors)}`);
  const skipDownload = options.osmium && mode !== 'refresh' ? await askYesNo(io, '仅使用本地 PBF？') : false;
  const force = options.osmium && mode !== 'refresh' ? await askYesNo(io, '强制重新生成中间结果？') : false;
  const args = [
    `--projectname=${project.name}`,
    ...(trainDate ? [`--train-date=${trainDate}`] : []),
    ...(mode === 'refresh' ? ['--refresh'] : []),
    ...(skipDownload ? ['--skip-download'] : []),
    ...(force ? ['--force'] : []),
  ];
  io.write(`\n即将执行：npm run ${command} -- ${args.map(displayArg).join(' ')}`);
  return await askYesNo(io, '开始下载？') ? args : null;
}

/**
 * 功能：把 readline 的 Ctrl-C 中止转换为正常取消。
 * 输入：待执行的问答函数和消息输出函数。
 * 输出：问答结果；用户中止时返回 null。
 * 边界与异常：只处理 AbortError/ABORT_ERR，其他异常原样抛出。
 * 副作用：中止时输出取消消息。
 */
export async function runCancelablePrompt<T>(prompt: () => Promise<T>, write: (message: string) => void): Promise<T | null> {
  try {
    return await prompt();
  } catch (error) {
    if (error instanceof Error && error.name === 'AbortError' && 'code' in error && error.code === 'ABORT_ERR') {
      write('\n已取消，未执行任何操作。');
      return null;
    }
    throw error;
  }
}

/**
 * 功能：在终端创建问答接口并确保关闭 readline。
 * 输入：交互收集函数。
 * 输出：收集的参数或 null。
 * 边界与异常：无交互终端或 Ctrl-C 时正常返回 null；其他错误继续抛出。
 * 副作用：读写终端。
 */
async function withTerminal(prompt: (io: PromptIO) => Promise<string[] | null>): Promise<string[] | null> {
  if (!process.stdin.isTTY) {
    console.log('未检测到交互式终端；请在终端运行，或使用带 --projectname 的完整命令。');
    return null;
  }
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return await runCancelablePrompt(
      () => prompt({ ask: (question) => rl.question(question), write: (message) => console.log(message), colors: terminalSupportsColor(process.stdout.isTTY) }),
      (message) => console.log(message),
    );
  } finally {
    rl.close();
  }
}

/**
 * 功能：有参数时按原规则解析；无参数时启动对应下载器的交互界面。
 * 输入：命令名、命令行参数和下载器支持的选项。
 * 输出：下载选项或取消标记 null。
 * 边界与异常：部分参数仍按严格命令行规则校验。
 * 副作用：仅无参数时读写终端。
 */
export async function resolveDownloadOptions(
  command: string,
  args: string[] = process.argv.slice(2),
  options: { train?: boolean; osmium?: boolean } = {},
): Promise<DownloadOptions | null> {
  if (args.length > 0) return parseDownloadOptions(command, args, options);
  const selected = await withTerminal((io) => collectDownloadArgs(io, command, options));
  return selected ? parseDownloadOptions(command, selected, options) : null;
}


/**
 * 功能：列出完整预处理尚缺少的原始数据及合并时刻表。
 * 输入：项目概览。
 * 输出：缺失文件名列表，空数组表示可开始预处理。
 * 边界与异常：即使 trains-0.json 存在，缺少 CR/TR 来源也视为数据不完整。
 * 副作用：无。
 */
export function getMissingPreprocessInputs(inventory: ProjectInventory): string[] {
  return ['data-process-0.json', 'train_schedule_CR.json', 'train_schedule_TR.json', 'trains-0.json']
    .filter((name) => !inventory.files[name]?.exists);
}

/**
 * 功能：将缺失输入排成便于终端阅读的逐项列表。
 * 输入：缺失文件名数组。
 * 输出：带换行和分点的提示文本。
 * 边界与异常：仅在数组非空时调用；无副作用。
 */
export function formatMissingPreprocessInputs(missing: string[], colors = false): string {
  return `尚不能预处理，还需要：\n${missing.map((name) => `  - ${colorize(name, 'missing', colors)}`).join('\n')}`;
}

/**
 * 功能：选择单独下载或重新下载某一来源，或在输入齐全时执行数据预处理。
 * 输入：问答接口、现有项目目录、默认日期、预选压缩级别、下载根目录和可复用的项目名。
 * 输出：确认后返回参数；取消时返回 null。
 * 边界与异常：缺少输入时隐藏预处理选项；选择车次下载时才询问日期。
 * 副作用：仅通过问答接口交互，不下载或处理数据。
 */
export async function collectPipelineArgs(
  io: PromptIO,
  projects: string[] = listProjects(),
  today: string = getTodayDateStr(),
  defaultQuality: '9' | '11' = `${DEFAULT_BROTLI_QUALITY}`,
  downloadRoot = PROJECTS_DIRECTORY,
  previousProject?: string,
): Promise<string[] | null> {
  const project = previousProject
    ? { name: validateProjectName(previousProject), isNew: false }
    : await askProject(io, projects, today, downloadRoot);
  const inventory = inspectProject(project.name, downloadRoot);
  showInventory(io, inventory);
  const missing = getMissingPreprocessInputs(inventory);
  if (missing.length > 0) io.write(`\n${formatMissingPreprocessInputs(missing, io.colors)}`);
  const action = await askChoice(io, '选择操作：', [
    ['0', `${inventory.files['train_schedule_CR.json']?.exists ? '重新下载' : '下载'} CR 数据`, 'cr'],
    ['1', `${inventory.files['train_schedule_TR.json']?.exists ? '重新下载' : '下载'} TR 数据`, 'tr'],
    ['2', `${inventory.files['data-process-0.json']?.exists ? '重新下载' : '下载'} OSM 数据`, 'osm'],
    ...(missing.length === 0 ? [['3', '进行数据预处理', 'process'] as [string, string, string]] : []),
    ['4', '退出', 'exit'],
  ], missing.length === 0 ? '3' : '0');
  if (action === 'exit') return null;

  const args = [`--projectname=${project.name}`];
  if (action === 'process') {
    const quality = await askChoice(io, 'Brotli 压缩级别：', [
      ['9', `较快${defaultQuality === '9' ? '（默认）' : ''}`, '9'],
      ['11', `更小文件${defaultQuality === '11' ? '（默认）' : ''}`, '11'],
    ], defaultQuality);
    args.push(`--brotli-quality=${quality}`);
  } else {
    if (action === 'cr') {
      io.write('CR 数据来源：China Railway GTFS 时刻表 + RailGo 官方离线数据库补充车型');
      args.push('--download-cr=gtfs');
    } else if (action === 'tr') {
      io.write('TR 数据来源：台铁 + 台湾高铁');
      args.push('--download-tr');
    } else {
      io.write('OSM 数据来源：Geofabrik + osmium');
      args.push('--download-osm=osmium');
    }
    if (action === 'cr' || action === 'tr') {
      if (inventory.trainDate) io.write(`最近选用的车次日期：${colorize(inventory.trainDate, 'date', io.colors)}。可直接选择新日期。`);
      const trainDate = await askTrainDate(io, today);
      io.write(`本次车次日期：${colorize(trainDate, 'date', io.colors)}`);
      args.push(`--train-date=${trainDate}`);
    }
    const outputFile = action === 'cr' ? 'train_schedule_CR.json'
      : action === 'tr' ? 'train_schedule_TR.json' : 'data-process-0.json';
    if (inventory.files[outputFile]?.exists) args.push('--refresh');
    args.push('--download-only');
  }
  io.write(`\n即将执行：npm run preprocess -- ${args.map(displayArg).join(' ')}`);
  return await askYesNo(io, '开始执行？') ? args : null;
}

/**
 * 功能：有参数时按原规则解析；无参数时启动流水线交互界面。
 * 输入：命令行参数。
 * 输出：流水线选项或取消标记 null。
 * 边界与异常：部分参数仍按严格命令行规则校验。
 * 副作用：仅无参数时读写终端。
 */
export async function resolvePipelineOptions(args: string[] = process.argv.slice(2), previousProject?: string): Promise<PipelineOptions | null> {
  const qualityOnly = args.length === 1 && (args[0] === '--brotli-quality=9' || args[0] === '--brotli-quality=11');
  if (args.length > 0 && !qualityOnly) return parsePipelineOptions(args);
  const defaultQuality = parseBrotliQuality(qualityOnly ? args : []) === 9 ? '9' : '11';
  const selected = await withTerminal((io) => collectPipelineArgs(io, listProjects(), getTodayDateStr(), defaultQuality, PROJECTS_DIRECTORY, previousProject));
  return selected ? parsePipelineOptions(selected) : null;
}
