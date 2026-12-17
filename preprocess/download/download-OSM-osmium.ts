import { PROJECTS_DIRECTORY } from '../../config/paths.mts';
import fs from 'node:fs';
import path from 'node:path';
import axios from 'axios';
import { spawnSync } from 'node:child_process';
import readline from 'node:readline';
import { randomUUID } from 'node:crypto';
import { pipeline } from 'node:stream/promises';
import type { Readable } from 'node:stream';
import { pathToFileURL } from 'node:url';
import { getTodayDateStr } from '../lib/pipeline-options.ts';
import { resolveDownloadOptions } from '../lib/interactive-options.ts';
import { readAreaJsonData } from '../lib/osm-json.ts';
import { removeDownloadFiles, writeDownloadJsonAtomic } from '../lib/download-cache.ts';
import {
  hasExcludedStationTags,
  isIncludedPlatform,
  isIncludedPublicTransportStopArea,
  OSM_PLATFORM_DATA_VERSION,
} from '../lib/osm-station-tags.ts';

const RETRY_DELAY_MS = 10000;

/** PBF 请求只要求可读流和响应头；传输库保持私有。 */
interface PbfRequestOptions {
  timeout: number;
  responseType: 'stream';
  headers: Record<string, string>;
}
type PbfRequest = (url: string, options: PbfRequestOptions) => Promise<{
  data: Readable;
  headers: Record<string, string | number | undefined>;
}>;
const httpClient = axios.create();

/** PBF 传输所需的任务参数；不在模块加载时读取环境变量。 */
export interface OsmiumDownloadOptions {
  osmiumBin: string;
  contactEmail?: string;
  skipDownload?: boolean;
  refresh?: boolean;
  request?: PbfRequest;
  wait?: (ms: number) => Promise<void>;
}
export interface OsmiumTaskOptions extends OsmiumDownloadOptions {
  directory: string;
  dataFetchDate: string;
  pbfDirectory?: string;
  force?: boolean;
}
interface OsmiumTaskContext extends OsmiumTaskOptions {
  pbfDirectory: string;
  filteredDirectory: string;
  oplDirectory: string;
  areaDirectory: string;
  outputFile: string;
}

const osmiumFilterExpressions = [
  'w/railway=rail',
  'w/route=ferry',
  'wr/railway=station,halt',
  'wr/building=train_station',
  'wr/railway=platform',
  'wr/public_transport=platform',
  'r/public_transport=stop_area',
  'n/railway=station,halt,junction',
];

const sources = [
  { name: '中国', slug: 'china', url: 'https://download.geofabrik.de/asia/china-latest.osm.pbf' },
  { name: '台湾', slug: 'taiwan', url: 'https://download.geofabrik.de/asia/taiwan-latest.osm.pbf' },
  { name: '老挝', slug: 'laos', url: 'https://download.geofabrik.de/asia/laos-latest.osm.pbf' },
];

interface OsmiumSource {
  name: string;
  slug: string;
  url: string;
}

interface Coordinate {
  lon: number;
  lat: number;
}

interface OplRelationMember {
  type: string;
  ref: string;
  role: string;
}

interface OplNode {
  type: 'node';
  id: string;
  lon: number;
  lat: number;
  tags: Record<string, string>;
}

interface OplWay {
  type: 'way';
  id: string;
  nodes: string[];
  tags: Record<string, string>;
}

interface OplRelation {
  type: 'relation';
  id: string;
  members: OplRelationMember[];
  tags: Record<string, string>;
}

type OplObject = OplNode | OplWay | OplRelation;

interface OplObjects {
  nodes: Map<string, OplNode>;
  ways: Map<string, OplWay>;
  relations: Map<string, OplRelation>;
}

/**
 * 函数：printUsage
 * 输入：
 * - 无
 * 输出：
 * - 返回值: void
 * 副作用：向 stdout 输出脚本用法。
 */
function printUsage(): void {
  console.log(`
Usage:
  npm run download-OSM:osmium -- --projectname=20260930 [--skip-download] [--force] [--refresh]

Options:
  --skip-download  只使用本地 PBF，不从 Geofabrik 下载。
  --force          重新生成已存在的 PBF 过滤结果、OPL、area JSON 和 data-process-0.json。
  --refresh        删除此项目的 OSM 下载文件，重新下载 PBF 并生成中间结果；外部 PBF 目录不可使用。
  --help           显示帮助。

Environment:
  OSMIUM_BIN       osmium 可执行文件路径，默认 osmium。
  OSM_PBF_DIR      PBF 存放目录，默认 local/projects/<projectname>/osmium/pbf。
  OSM_DOWNLOAD_CONTACT  可选联系邮箱，随下载请求的 User-Agent 发送。
`);
}

/**
 * 函数：sleep
 * 输入：
 * - ms: number
 * 输出：
 * - 返回值: Promise<void>
 */
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * 函数：ensureDir
 * 输入：
 * - dirPath: string
 * 输出：
 * - 返回值: void
 * 副作用：当目录不存在时创建目录。
 */
function ensureDir(dirPath: string): void {
  if (!fs.existsSync(dirPath)) {
    fs.mkdirSync(dirPath, { recursive: true });
  }
}

/**
 * 函数：formatBytes
 * 输入：
 * - value: number
 * 输出：
 * - 返回值: string
 */
function formatBytes(value: number): string {
  if (!Number.isFinite(value)) return 'unknown size';
  if (value >= 1e9) return `${(value / 1e9).toFixed(2)} GB`;
  if (value >= 1e6) return `${(value / 1e6).toFixed(2)} MB`;
  if (value >= 1e3) return `${(value / 1e3).toFixed(2)} KB`;
  return `${value} Bytes`;
}

/**
 * 函数：getPbfFileName
 * 输入：
 * - source: { url: string }
 * 输出：
 * - 返回值: string
 */
function getPbfFileName(source: OsmiumSource): string {
  return path.basename(new URL(source.url).pathname);
}

/**
 * 函数：getAreaJsonFileName
 * 输入：
 * - source: { name: string }
 * 输出：
 * - 返回值: string
 */
function getAreaJsonFileName(source: OsmiumSource, task: OsmiumTaskContext): string {
  return path.join(task.areaDirectory, `${source.name}.json`);
}

/**
 * 功能：读取 Geofabrik PBF 头部记录的数据更新时间。
 * 输入：PBF 文件路径。
 * 输出：OSM replication timestamp；文件未提供时返回 null。
 * 副作用：调用 osmium fileinfo。
 */
function getPbfDataUpdateTime(filePath: string, task: OsmiumDownloadOptions): string | null {
  const result = spawnSync(task.osmiumBin, [
    'fileinfo',
    '-g',
    'header.option.osmosis_replication_timestamp',
    filePath,
  ], {
    encoding: 'utf-8',
  });
  if (result.status !== 0) return null;

  const timestamp = result.stdout.trim();
  return timestamp || null;
}

/**
 * 功能：显示指定区域 PBF 的数据更新时间。
 * 输入：区域名称和 PBF 文件路径。
 * 输出：无。
 * 副作用：调用 osmium fileinfo 并向 stdout 输出。
 */
function printPbfDataUpdateTime(label: string, filePath: string, task: OsmiumDownloadOptions): void {
  const timestamp = getPbfDataUpdateTime(filePath, task);
  console.log(`${label}数据更新时间：${timestamp || '未知'}`);
}

/**
 * 函数：downloadFile
 * 输入：
 * - url: string
 * - filePath: string
 * - label: string；task: osmium 命令、缓存策略与可替换请求/等待。
 * 输出：
 * - 返回值: Promise<void>
 * 副作用：必要时请求 PBF；网络或远端读取失败时重复下载，完整下载后原子替换缓存。
 * 边界与异常：本地写入、关闭或替换失败立即抛错，清理本次临时文件；不重复网络请求。
 */
function normalizeTimestampHeader(value: unknown): string | undefined {
  const raw = Array.isArray(value) ? value[0] : value;
  if (typeof raw !== 'string' || !raw.trim()) return undefined;
  const parsed = Date.parse(raw);
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : undefined;
}

export async function downloadFile(url: string, filePath: string, label: string, task: OsmiumDownloadOptions): Promise<string | undefined> {
  if ((task.skipDownload || !task.refresh) && fs.existsSync(filePath)) {
    const info = spawnSync(task.osmiumBin, ['fileinfo', filePath], { stdio: 'ignore' });
    if (info.status === 0) {
      const stats = fs.statSync(filePath);
      console.log(`${filePath} already exists, skipping download. File size: ${formatBytes(stats.size)}`);
      return undefined;
    }
    if (task.skipDownload) throw new Error(`Invalid local PBF with --skip-download: ${filePath}`);
    console.log(`${filePath} 无效，仅重新下载该 PBF。`);
    removeDownloadFiles([filePath]);
  }

  if (task.skipDownload) {
    throw new Error(`PBF file not found with --skip-download: ${filePath}`);
  }

  const contactEmail = task.contactEmail?.trim();
  if (contactEmail && !/^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/.test(contactEmail)) {
    throw new Error('OSM_DOWNLOAD_CONTACT 必须是有效的联系邮箱。');
  }
  const userAgent = contactEmail ? `ocrim/1.0 (${contactEmail})` : 'ocrim/1.0';
  ensureDir(path.dirname(filePath));
  const tempFilePath = `${filePath}.${randomUUID()}.tmp`;
  let lastModified: string | undefined;
  try {
    for (;;) {
      let response;
      try {
        response = await (task.request ?? ((address, config) => httpClient.get<Readable>(address, config)))(url, {
          timeout: 300000,
          responseType: 'stream',
          headers: { 'User-Agent': userAgent },
        });
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        process.stdout.write(`\x1b[2K\rDownload failed for ${label}     Error: ${message}\n`);
        await (task.wait ?? sleep)(RETRY_DELAY_MS);
        continue;
      }

      lastModified = normalizeTimestampHeader(response.headers?.['last-modified']);
      const input = response.data;
      let sourceFailed = input.errored !== null;
      let outputFailed = false;
      input.once('error', () => { sourceFailed = true; });
      input.once('close', () => {
        if (!input.readableEnded) sourceFailed = true;
      });
      try {
        const output = fs.createWriteStream(tempFilePath);
        // pipeline 会将一端的错误传播至另一端，只将最先由本地写流产生的失败视为磁盘错误。
        output.once('error', () => { if (!sourceFailed) outputFailed = true; });
        output.once('close', () => {
          if (!output.writableFinished && !sourceFailed) outputFailed = true;
        });
        const total = Number(response.headers['content-length']);
        let loaded = 0;
        input.on('data', (chunk: Buffer) => {
          loaded += chunk.length;
          if (Number.isFinite(total) && total > 0) {
            const percent = Math.round((loaded * 100) / total);
            process.stdout.write(`\x1b[2K\rDownloading ${label}     ${formatBytes(loaded)} / ${formatBytes(total)}   ${percent}%`);
          } else {
            process.stdout.write(`\x1b[2K\rDownloading ${label}     ${formatBytes(loaded)}`);
          }
        });

        try {
          await pipeline(input, output);
        } catch (err) {
          if (outputFailed) throw err;
          fs.rmSync(tempFilePath, { force: true });
          const message = err instanceof Error ? err.message : String(err);
          process.stdout.write(`\x1b[2K\rDownload failed for ${label}     Error: ${message}\n`);
          await (task.wait ?? sleep)(RETRY_DELAY_MS);
          continue;
        }
      } finally {
        input.destroy();
      }
      break;
    }

    fs.renameSync(tempFilePath, filePath);
    if (lastModified) {
      const mtime = new Date(lastModified);
      fs.utimesSync(filePath, mtime, mtime);
    }
    const stats = fs.statSync(filePath);
    process.stdout.write(`\x1b[2K\rDownload succeeded for ${label}     File size: ${formatBytes(stats.size)}\n`);
    return lastModified;
  } finally {
    fs.rmSync(tempFilePath, { force: true });
  }
}

/**
 * 函数：assertOsmiumAvailable
 * 输入：
 * - 无
 * 输出：
 * - 返回值: void
 * 副作用：执行 osmium --version 检查本机命令。
 */
function assertOsmiumAvailable(task: OsmiumTaskContext): void {
  const result = spawnSync(task.osmiumBin, ['--version'], {
    encoding: 'utf-8',
  });

  if (result.error) {
    throw new Error(`Cannot execute ${task.osmiumBin}. Please install osmium-tool or set OSMIUM_BIN.`);
  }
  if (result.status !== 0) {
    throw new Error(`${task.osmiumBin} --version failed with status ${result.status}`);
  }

  const firstLine = (result.stdout || '').split(/\r?\n/).find(Boolean);
  if (firstLine) {
    console.log(firstLine);
  }
}

/**
 * 函数：runOsmium
 * 输入：
 * - args: string[]
 * - label: string
 * 输出：
 * - 返回值: void
 * 副作用：执行 osmium 命令并继承终端输出。
 */
function runOsmium(args: string[], label: string, task: OsmiumTaskContext): void {
  console.log(label);
  const result = spawnSync(task.osmiumBin, args, {
    stdio: 'inherit',
  });

  if (result.error) {
    throw result.error;
  }
  if (result.status !== 0) {
    throw new Error(`${task.osmiumBin} ${args.join(' ')} failed with status ${result.status}`);
  }
}

/**
 * 函数：getFilteredPbfFileName
 * 输入：
 * - source: { slug: string }
 * 输出：
 * - 返回值: string
 */
function getFilteredPbfFileName(source: OsmiumSource, task: OsmiumTaskContext): string {
  return path.join(task.filteredDirectory, `${source.slug}.rail.osm.pbf`);
}

/**
 * 函数：getOplFileName
 * 输入：
 * - source: { slug: string }
 * 输出：
 * - 返回值: string
 */
function getOplFileName(source: OsmiumSource, task: OsmiumTaskContext): string {
  return path.join(task.oplDirectory, `${source.slug}.rail.opl`);
}

/**
 * 函数：buildFilteredPbf
 * 输入：
 * - source: { name: string, slug: string }
 * - pbfFileName: string
 * 输出：
 * - 返回值: string
 * 副作用：调用 osmium tags-filter 写出过滤后的 PBF。
 */
function buildFilteredPbf(source: OsmiumSource, pbfFileName: string, task: OsmiumTaskContext): string {
  const filteredPbfFileName = getFilteredPbfFileName(source, task);
  if (!task.force && fs.existsSync(filteredPbfFileName)) {
    console.log(`${filteredPbfFileName} already exists, skipping osmium tags-filter.`);
    return filteredPbfFileName;
  }

  ensureDir(task.filteredDirectory);
  const tempFileName = `${filteredPbfFileName}.tmp`;
  runOsmium([
    'tags-filter',
    '--remove-tags',
    '--overwrite',
    '-f',
    'pbf',
    '-o',
    tempFileName,
    pbfFileName,
    ...osmiumFilterExpressions,
  ], `Filtering OSM data for ${source.name}`, task);
  fs.renameSync(tempFileName, filteredPbfFileName);

  return filteredPbfFileName;
}

/**
 * 函数：buildOpl
 * 输入：
 * - source: { name: string, slug: string }
 * - filteredPbfFileName: string
 * 输出：
 * - 返回值: string
 * 副作用：调用 osmium cat 将 PBF 转成 OPL。
 */
function buildOpl(source: OsmiumSource, filteredPbfFileName: string, task: OsmiumTaskContext): string {
  const oplFileName = getOplFileName(source, task);
  if (!task.force && fs.existsSync(oplFileName)) {
    console.log(`${oplFileName} already exists, skipping osmium cat.`);
    return oplFileName;
  }

  ensureDir(task.oplDirectory);
  const tempFileName = `${oplFileName}.tmp`;
  runOsmium([
    'cat',
    '--overwrite',
    '-f',
    'opl',
    '-o',
    tempFileName,
    filteredPbfFileName,
  ], `Converting filtered data to OPL for ${source.name}`, task);
  fs.renameSync(tempFileName, oplFileName);

  return oplFileName;
}

/**
 * 函数：decodeOplText
 * 输入：
 * - value: string
 * 输出：
 * - 返回值: string
 */
function decodeOplText(value: string): string {
  return value.replace(/%([0-9A-Fa-f]{1,6})%/g, (match, hex) => {
    const codePoint = Number.parseInt(hex, 16);
    if (!Number.isFinite(codePoint)) return match;
    try {
      return String.fromCodePoint(codePoint);
    } catch {
      return match;
    }
  });
}

/**
 * 函数：parseOplTags
 * 输入：
 * - tagString: string
 * 输出：
 * - 返回值: Record<string, string>
 */
function parseOplTags(tagString: string): Record<string, string> {
  if (!tagString) return {};

  const tags: Record<string, string> = {};
  for (const pair of tagString.split(',')) {
    const equalIndex = pair.indexOf('=');
    if (equalIndex < 0) continue;
    const key = decodeOplText(pair.slice(0, equalIndex));
    const value = decodeOplText(pair.slice(equalIndex + 1));
    tags[key] = value;
  }
  return tags;
}

/**
 * 函数：parseOplWayNodes
 * 输入：
 * - nodeString: string
 * 输出：
 * - 返回值: string[]
 */
function parseOplWayNodes(nodeString: string): string[] {
  if (!nodeString) return [];

  return nodeString
    .split(',')
    .map((item) => {
      const match = item.match(/^n(-?\d+)(?:x[-+]?\d+(?:\.\d+)?(?:e[-+]?\d+)?y[-+]?\d+(?:\.\d+)?(?:e[-+]?\d+)?)?$/i);
      return match?.[1] || null;
    })
    .filter((id): id is string => id !== null);
}

/**
 * 函数：parseOplRelationMembers
 * 输入：
 * - memberString: string
 * 输出：
 * - 返回值: Array<{ type: string, ref: string, role: string }>
 */
function parseOplRelationMembers(memberString: string): OplRelationMember[] {
  if (!memberString) return [];

  return memberString
    .split(',')
    .map((item) => {
      const match = item.match(/^([nwr])(-?\d+)@(.*)$/);
      if (!match) return null;
      const type = match[1];
      const ref = match[2];
      const role = match[3];
      if (!type || !ref || role === undefined) return null;
      return {
        type,
        ref,
        role: decodeOplText(role),
      };
    })
    .filter((member): member is OplRelationMember => member !== null);
}

/**
 * 函数：parseOplLine
 * 输入：
 * - line: string
 * 输出：
 * - 返回值: Record<string, unknown> | null
 */
function parseOplLine(line: string): OplObject | null {
  if (!line) return null;

  const parts = line.split(' ');
  const head = parts[0];
  if (!head) return null;
  const typeChar = head[0];
  const id = head.slice(1);
  const fields: Record<string, string> = {};

  for (const field of parts.slice(1)) {
    if (!field) continue;
    const key = field[0];
    if (key) fields[key] = field.slice(1);
  }

  if (typeChar === 'n') {
    const lon = Number.parseFloat(fields.x || '');
    const lat = Number.parseFloat(fields.y || '');
    if (!Number.isFinite(lon) || !Number.isFinite(lat)) return null;
    return {
      type: 'node',
      id,
      lon,
      lat,
      tags: parseOplTags(fields.T || ''),
    };
  }

  if (typeChar === 'w') {
    return {
      type: 'way',
      id,
      nodes: parseOplWayNodes(fields.N || ''),
      tags: parseOplTags(fields.T || ''),
    };
  }

  if (typeChar === 'r') {
    return {
      type: 'relation',
      id,
      members: parseOplRelationMembers(fields.M || ''),
      tags: parseOplTags(fields.T || ''),
    };
  }

  return null;
}

/**
 * 函数：readOplObjects
 * 输入：
 * - fileName: string
 * 输出：
 * - 返回值: Promise<{ nodes: Map<string, object>, ways: Map<string, object>, relations: Map<string, object> }>
 * 副作用：读取 OPL 文件。
 */
async function readOplObjects(fileName: string): Promise<OplObjects> {
  console.log(`Reading ${fileName}`);
  const nodes = new Map<string, OplNode>();
  const ways = new Map<string, OplWay>();
  const relations = new Map<string, OplRelation>();
  const lineReader = readline.createInterface({
    input: fs.createReadStream(fileName, { encoding: 'utf-8' }),
    crlfDelay: Infinity,
  });

  for await (const line of lineReader) {
    const object = parseOplLine(line);
    if (!object) continue;

    if (object.type === 'node') {
      nodes.set(object.id, object);
    } else if (object.type === 'way') {
      ways.set(object.id, object);
    } else if (object.type === 'relation') {
      relations.set(object.id, object);
    }
  }

  console.log(`Parsed ${nodes.size} nodes, ${ways.size} ways, ${relations.size} relations.`);
  return { nodes, ways, relations };
}

/**
 * 函数：isStationNodeTags
 * 输入：
 * - tags: Record<string, string>
 * 输出：
 * - 返回值: boolean
 */
function isStationNodeTags(tags: Record<string, string>): boolean {
  return ['station', 'halt', 'junction'].includes(tags.railway || '') &&
    !hasExcludedStationTags(tags);
}

/**
 * 函数：isStationAreaTags
 * 输入：
 * - tags: Record<string, string>
 * 输出：
 * - 返回值: boolean
 */
function isStationAreaTags(tags: Record<string, string>): boolean {
  return ['station', 'halt'].includes(tags.railway || '') &&
    !hasExcludedStationTags(tags);
}

/**
 * 功能：判断标签是否表示火车站站房建筑。
 * 输入：OSM 标签。
 * 输出：`building=train_station` 时返回 true。
 * 副作用：无。
 */
function isTrainStationBuildingTags(tags: Record<string, string>): boolean {
  return tags.building === 'train_station' &&
    !hasExcludedStationTags(tags);
}

/**
 * 功能：判断 way/relation 是否属于需要输出的车站区域几何。
 * 输入：OSM 标签。
 * 输出：站区或火车站站房标签匹配时返回 true。
 * 副作用：无。
 */
function isStationOutlineTags(tags: Record<string, string>): boolean {
  return isStationAreaTags(tags) || isTrainStationBuildingTags(tags);
}

/**
 * 函数：isDownloadedTransportWayTags
 * 输入：
 * - tags: Record<string, string>
 * 输出：
 * - 返回值: boolean
 */
function isDownloadedTransportWayTags(tags: Record<string, string>): boolean {
  return (tags.railway === 'rail' && tags.usage !== 'military') ||
    (tags.route === 'ferry' && tags.usage === 'main');
}

/**
 * 函数：getNodeCoordinate
 * 输入：
 * - node: { lon: number, lat: number } | undefined
 * 输出：
 * - 返回值: { lon: number, lat: number } | null
 */
function getNodeCoordinate(node: OplNode | undefined): Coordinate | null {
  if (!node) return null;
  if (!Number.isFinite(node.lon) || !Number.isFinite(node.lat)) return null;
  return { lon: node.lon, lat: node.lat };
}

/**
 * 函数：averageCoordinates
 * 输入：
 * - coordinates: Array<{ lon: number, lat: number }>
 * 输出：
 * - 返回值: { lon: number, lat: number } | null
 */
function averageCoordinates(coordinates: Coordinate[]): Coordinate | null {
  if (!coordinates.length) return null;

  let lonSum = 0;
  let latSum = 0;
  for (const coordinate of coordinates) {
    lonSum += coordinate.lon;
    latSum += coordinate.lat;
  }
  return {
    lon: lonSum / coordinates.length,
    lat: latSum / coordinates.length,
  };
}

/**
 * 函数：calculateWayCenter
 * 输入：
 * - way: { nodes: string[] }
 * - nodes: Map<string, object>
 * 输出：
 * - 返回值: { lon: number, lat: number } | null
 */
function calculateWayCenter(way: OplWay, nodes: Map<string, OplNode>): Coordinate | null {
  const coordinates = way.nodes
    .map((nodeId) => getNodeCoordinate(nodes.get(nodeId)))
    .filter((coordinate) => coordinate !== null);
  return averageCoordinates(coordinates);
}

/**
 * 函数：calculateRelationCenter
 * 输入：
 * - relation: { members: Array<{ type: string, ref: string }> }
 * - nodes: Map<string, object>
 * - ways: Map<string, object>
 * 输出：
 * - 返回值: { lon: number, lat: number } | null
 */
function calculateRelationCenter(
  relation: OplRelation,
  nodes: Map<string, OplNode>,
  ways: Map<string, OplWay>
): Coordinate | null {
  const coordinates: Coordinate[] = [];
  for (const member of relation.members) {
    if (member.type === 'n') {
      const coordinate = getNodeCoordinate(nodes.get(member.ref));
      if (coordinate) coordinates.push(coordinate);
    } else if (member.type === 'w') {
      const way = ways.get(member.ref);
      if (!way) continue;
      for (const nodeId of way.nodes) {
        const coordinate = getNodeCoordinate(nodes.get(nodeId));
        if (coordinate) coordinates.push(coordinate);
      }
    }
  }
  return averageCoordinates(coordinates);
}

/**
 * 函数：toCenter
 * 输入：
 * - coordinate: { lon: number, lat: number }
 * 输出：
 * - 返回值: { lon: number, lat: number }
 */
function toCenter(coordinate: Coordinate): Coordinate {
  return {
    lon: coordinate.lon,
    lat: coordinate.lat,
  };
}

/**
 * 函数：buildOsmAreaData
 * 输入：
 * - objects: { nodes: Map<string, object>, ways: Map<string, object>, relations: Map<string, object> }
 * 输出：
 * - 返回值: { elements: object[] }
 */
export function buildOsmAreaData(objects: OplObjects): { elements: Record<string, unknown>[] } {
  const elements: Record<string, unknown>[] = [];
  const referencedNodeIds = new Set<string>();
  const emittedWayIds = new Set<string>();
  const emittedRelationIds = new Set<string>();
  const transportWays = Array.from(objects.ways.values())
    .filter((way) => isDownloadedTransportWayTags(way.tags));
  const outlineWays = Array.from(objects.ways.values())
    .filter((way) => isStationOutlineTags(way.tags) || isIncludedPlatform(way.tags));
  const stationRelations = Array.from(objects.relations.values())
    .filter((relation) => isStationOutlineTags(relation.tags));
  const stopAreaRelations = Array.from(objects.relations.values())
    .filter((relation) => isIncludedPublicTransportStopArea(relation.tags));
  const platformRelations = Array.from(objects.relations.values())
    .filter((relation) => isIncludedPlatform(relation.tags));
  const stopAreaPlatformWays = stopAreaRelations
    .flatMap((relation) => relation.members)
    .filter((member) => member.type === 'w' && member.role === 'platform')
    .map((member) => objects.ways.get(member.ref))
    .filter((way): way is OplWay => way !== undefined && !hasExcludedStationTags(way.tags));
  const stopAreaPlatformRelations = stopAreaRelations
    .flatMap((relation) => relation.members)
    .filter((member) => member.type === 'r' && member.role === 'platform')
    .map((member) => objects.relations.get(member.ref))
    .filter((relation): relation is OplRelation => (
      relation !== undefined && !hasExcludedStationTags(relation.tags)
    ));
  const relationMemberWays = [
    ...stationRelations.filter((relation) => relation.tags.type === 'multipolygon'),
    ...stopAreaPlatformRelations,
    ...platformRelations,
  ]
    .flatMap((relation) => relation.members)
    .filter((member) => member.type === 'w')
    .map((member) => objects.ways.get(member.ref))
    .filter((way): way is OplWay => way !== undefined && !hasExcludedStationTags(way.tags));

  for (const way of transportWays) {
    for (const nodeId of way.nodes) {
      referencedNodeIds.add(nodeId);
    }
    elements.push({
      type: 'way',
      id: way.id,
      nodes: way.nodes,
      tags: way.tags,
    });
    emittedWayIds.add(way.id);
  }

  // 直接 way 和 multipolygon member way 都必须连同引用节点坐标输出。
  for (const way of [...outlineWays, ...stopAreaPlatformWays, ...relationMemberWays]) {
    for (const nodeId of way.nodes) {
      referencedNodeIds.add(nodeId);
    }
    if (emittedWayIds.has(way.id)) continue;
    const center = isStationOutlineTags(way.tags)
      ? calculateWayCenter(way, objects.nodes)
      : null;
    elements.push({
      type: 'way',
      id: way.id,
      nodes: way.nodes,
      tags: way.tags,
      ...(center ? { center: toCenter(center) } : {}),
    });
    emittedWayIds.add(way.id);
  }

  for (const nodeId of referencedNodeIds) {
    const node = objects.nodes.get(nodeId);
    if (!node) continue;
    elements.push({
      type: 'node',
      id: node.id,
      lon: node.lon,
      lat: node.lat,
    });
  }

  for (const relation of [
    ...stationRelations,
    ...stopAreaRelations,
    ...stopAreaPlatformRelations,
    ...platformRelations,
  ]) {
    if (emittedRelationIds.has(relation.id)) continue;
    const center = calculateRelationCenter(relation, objects.nodes, objects.ways);
    elements.push({
      type: 'relation',
      id: relation.id,
      tags: relation.tags,
      ...(center ? { center: toCenter(center) } : {}),
      members: relation.members.map((member) => ({
        type: member.type === 'w' ? 'way' : member.type === 'n' ? 'node' : 'relation',
        ref: member.ref,
        role: member.role,
      })),
    });
    emittedRelationIds.add(relation.id);
  }

  for (const node of objects.nodes.values()) {
    if (!isStationNodeTags(node.tags)) continue;
    elements.push({
      type: 'node',
      id: node.id,
      lon: node.lon,
      lat: node.lat,
      tags: node.tags,
    });
  }

  return { elements };
}

/**
 * 函数：writeCompactJSON
 * 输入：
 * - fileName: string
 * - data: Record<string, unknown>
 * 输出：
 * - 返回值: void
 * 副作用：写出紧凑 JSON。
 */
function writeCompactJSON(fileName: string, data: Record<string, unknown>): void {
  process.stdout.write(`Writing ${fileName}`.padEnd(60, ' '));
  writeDownloadJsonAtomic(fileName, data);
  const stats = fs.statSync(fileName);
  console.log(`File size: ${formatBytes(stats.size)}`);
}

/**
 * 函数：buildAreaJSON
 * 输入：
 * - source: { name: string, slug: string, url: string }
 * 输出：
 * - 返回值: Promise<void>
 * 副作用：下载、过滤并写出指定区域的 OSM 区域 JSON。
 */
async function buildAreaJSON(source: OsmiumSource, task: OsmiumTaskContext): Promise<string | undefined> {
  const areaJsonFileName = getAreaJsonFileName(source, task);
  if (!task.force && fs.existsSync(areaJsonFileName)) {
    try {
      const cached = readAreaJsonData(areaJsonFileName);
      if (cached.elements.length > 0 && cached.platformDataVersion === OSM_PLATFORM_DATA_VERSION) {
        console.log(`${areaJsonFileName} already exists, skipping area build.`);
        return undefined;
      }
    } catch {
      // 旧版本中断时可能留下不完整文件；只重建这一份。
    }
  }
  // 区域 JSON 缺失时也不能复用未记录版本的过滤 PBF/OPL。
  if (!task.force) {
    console.log(`${areaJsonFileName} 无效或缺少数据，从本地 PBF 重建该区域。`);
    removeDownloadFiles([areaJsonFileName, getFilteredPbfFileName(source, task), getOplFileName(source, task)]);
  }

  const pbfFileName = path.join(task.pbfDirectory, getPbfFileName(source));
  const lastModified = await downloadFile(source.url, pbfFileName, source.name, task);
  printPbfDataUpdateTime(source.name, pbfFileName, task);
  const filteredPbfFileName = buildFilteredPbf(source, pbfFileName, task);
  const oplFileName = buildOpl(source, filteredPbfFileName, task);
  const objects = await readOplObjects(oplFileName);
  const data = buildOsmAreaData(objects);

  if (data.elements.length === 0) {
    throw new Error(`Empty data received for ${source.name}`);
  }

  ensureDir(task.areaDirectory);
  writeCompactJSON(areaJsonFileName, { ...data, platformDataVersion: OSM_PLATFORM_DATA_VERSION });
  return lastModified;
}

function resolveOsmDataLastModified(
  task: OsmiumTaskContext,
  downloadedLastModifiedByArea: ReadonlyMap<string, string>,
): string | undefined {
  let latestTimestamp = -Infinity;
  let latestIso: string | undefined;
  for (const source of sources) {
    const fromHeader = downloadedLastModifiedByArea.get(source.name);
    const pbfFile = path.join(task.pbfDirectory, getPbfFileName(source));
    const candidate = fromHeader
      ?? (fs.existsSync(pbfFile) ? normalizeTimestampHeader(getPbfDataUpdateTime(pbfFile, task)) : undefined);
    if (!candidate) continue;
    const ms = Date.parse(candidate);
    if (Number.isFinite(ms) && ms > latestTimestamp) {
      latestTimestamp = ms;
      latestIso = candidate;
    }
  }
  return latestIso;
}

/**
 * 函数：mergeAreaFiles
 * 输入：
 * - 无
 * 输出：
 * - 返回值: void
 * 副作用：读取 osmium 区域 JSON 并写出 data-process-0.json。
 */
function mergeAreaFiles(
  task: OsmiumTaskContext,
  downloadedLastModifiedByArea: ReadonlyMap<string, string>,
): void {
  const areas = sources.map((source) => {
    const data = readAreaJsonData(getAreaJsonFileName(source, task));
    return {
      name: source.name,
      elements: data.elements,
    };
  });
  const dataLastModified = resolveOsmDataLastModified(task, downloadedLastModifiedByArea);

  writeCompactJSON(task.outputFile, {
    metadata: {
      dataFetchDate: task.dataFetchDate,
      ...(dataLastModified ? { dataLastModified } : {}),
    },
    areas,
  });
}

/**
 * 函数：main
 * 输入：
 * - 无
 * 输出：
 * - 返回值: Promise<void>
 * 副作用：执行 osmium 下载、过滤、转换，并合并写出 data-process-0.json。
 */
async function main(task: OsmiumTaskContext): Promise<void> {
  assertOsmiumAvailable(task);

  if (task.refresh) {
    const projectRoot = fs.existsSync(task.directory) ? fs.realpathSync(task.directory) : path.resolve(task.directory);
    const pbfRoot = fs.existsSync(task.pbfDirectory) ? fs.realpathSync(task.pbfDirectory) : path.resolve(task.pbfDirectory);
    const relativePbfRoot = path.relative(projectRoot, pbfRoot);
    if (relativePbfRoot === '..' || relativePbfRoot.startsWith(`..${path.sep}`) || path.isAbsolute(relativePbfRoot)) {
      throw new Error(`--refresh cannot delete PBF files outside this project: ${task.pbfDirectory}`);
    }
    removeDownloadFiles([
      task.outputFile,
      `${task.outputFile}.tmp`,
      ...sources.flatMap((source) => {
        const pbfFile = path.join(task.pbfDirectory, getPbfFileName(source));
        return [
          pbfFile,
          `${pbfFile}.tmp`,
          getFilteredPbfFileName(source, task),
          `${getFilteredPbfFileName(source, task)}.tmp`,
          getOplFileName(source, task),
          `${getOplFileName(source, task)}.tmp`,
          getAreaJsonFileName(source, task),
          `${getAreaJsonFileName(source, task)}.tmp`,
        ];
      }),
    ]);
  }
  ensureDir(task.pbfDirectory);
  ensureDir(task.filteredDirectory);
  ensureDir(task.oplDirectory);
  ensureDir(task.areaDirectory);

  const downloadedLastModifiedByArea = new Map<string, string>();
  for (const source of sources) {
    const lastModified = await buildAreaJSON(source, task);
    if (lastModified) downloadedLastModifiedByArea.set(source.name, lastModified);
  }

  mergeAreaFiles(task, downloadedLastModifiedByArea);
}

/**
 * 函数：runDownloadOSMOsmium
 * 功能：
 * - 使用 Geofabrik PBF 与 osmium CLI 构建 OSM 原始数据。
 * 副作用：
 * - 按需下载 PBF。
 * - 调用外部 `osmium` 命令。
 * - 写出 osmium 中间产物与 `data-process-0.json`。
 * 输入：
 * - options: 明确的项目目录、数据日期、osmium 命令和缓存策略。
 * 输出：
 * - 返回值: Promise<void>
 */
export async function runDownloadOSMOsmium(options: OsmiumTaskOptions): Promise<void> {
  const osmiumRoot = path.join(options.directory, 'osmium');
  const task: OsmiumTaskContext = {
    ...options,
    force: Boolean(options.force || options.refresh),
    pbfDirectory: options.pbfDirectory ?? path.join(osmiumRoot, 'pbf'),
    filteredDirectory: path.join(osmiumRoot, 'filtered'),
    oplDirectory: path.join(osmiumRoot, 'opl'),
    areaDirectory: path.join(osmiumRoot, 'areas'),
    outputFile: path.join(options.directory, 'data-process-0.json'),
  };
  await main(task);
}

function isMainModule(): boolean {
  return process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;
}

if (isMainModule()) {
  if (process.argv.includes('--help')) printUsage();
  else {
    const options = await resolveDownloadOptions('download-OSM:osmium', process.argv.slice(2), { osmium: true });
    if (options) await runDownloadOSMOsmium({
      ...options,
      directory: path.join(PROJECTS_DIRECTORY, options.projectname),
      dataFetchDate: getTodayDateStr(),
      osmiumBin: process.env.OSMIUM_BIN || 'osmium',
      ...(process.env.OSM_DOWNLOAD_CONTACT ? { contactEmail: process.env.OSM_DOWNLOAD_CONTACT } : {}),
      ...(process.env.OSM_PBF_DIR ? { pbfDirectory: process.env.OSM_PBF_DIR } : {}),
    });
  }
}
