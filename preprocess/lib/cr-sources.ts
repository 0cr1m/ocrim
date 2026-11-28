/** CR 下载传输与可校验快照；转换成功后提交，失败不替换旧缓存。 */
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { pipeline } from 'node:stream/promises';
import type { Readable } from 'node:stream';
import axios from 'axios';
import { writeDownloadJsonAtomic } from './download-cache.ts';
import { extractRailgoDatabase } from './railgo-archive.ts';
import { parseRailgoTrainNumbers } from './railgo-train-numbers.ts';
import { validateTrainDate } from './pipeline-options.ts';
import type { CrSourceTrain, CrSourceStation } from '../contracts.ts';

export const GTFS_REPOSITORY = 'https://github.com/wensimehrp/chinese-railway-gtfs';
export const GTFS_RELEASE_API = 'https://api.github.com/repos/wensimehrp/chinese-railway-gtfs/releases/latest';
const VERSION_URL = 'https://gateway.zenglingkun.cn/api/v2/info';
const DOWNLOAD_URL = 'https://gateway.zenglingkun.cn/api/v2/url/db';

export interface CrSourceTransport {
  getJson(url: string): Promise<unknown>;
  download(url: string, destination: string): Promise<void>;
}

/** 连接重置或上游 5xx 最多尝试三次；格式、磁盘、认证和限流错误直接失败。 */
async function retrySourceIo<T>(action: () => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try { return await action(); } catch (error) {
      const code = isRecord(error) && typeof error.code === 'string' ? error.code : '';
      const status = axios.isAxiosError(error) ? error.response?.status : undefined;
      const retryable = ['ECONNRESET', 'ETIMEDOUT', 'ECONNABORTED', 'EAI_AGAIN', 'ERR_STREAM_PREMATURE_CLOSE'].includes(code)
        || (status !== undefined && status >= 500 && status < 600);
      if (attempt === 2 || !retryable) throw error;
      await new Promise((resolve) => setTimeout(resolve, (attempt + 1) * 500));
    }
  }
}

export const crSourceTransport: CrSourceTransport = {
  async getJson(url) {
    try {
      return await retrySourceIo(async () => (await axios.get<unknown>(url, { timeout: 30000, maxContentLength: 1024 * 1024,
        headers: { 'User-Agent': 'OCRIM-CR-downloader/1.0' } })).data);
    } catch { throw new Error('CR 来源元数据获取失败，请稍后重试。'); }
  },
  async download(url, destination) {
    try {
      await retrySourceIo(async () => {
        const response = await axios.get<Readable>(url, { responseType: 'stream', timeout: 60000,
          signal: AbortSignal.timeout(10 * 60 * 1000), headers: { 'User-Agent': 'OCRIM-CR-downloader/1.0' } });
        const output = fs.createWriteStream(destination, { flags: 'wx' });
        let ownsFile = false;
        output.once('open', () => { ownsFile = true; });
        try { await pipeline(response.data, output); }
        catch (error) { if (ownsFile) fs.rmSync(destination, { force: true }); throw error; }
      });
    } catch {
      // 不传播含临时签名 URL 的 Axios 错误。
      throw new Error('CR 来源文件下载失败，请重试。');
    }
  },
};

export interface SourceMetadata {
  source: 'ChinaRailwayGTFS' | 'RailGo-offline';
  sourceUrl: string;
  sha256: string;
  downloadedAt: string;
  release?: string;
  publishedAt?: string;
  assetUrl?: string;
  databaseVersion?: number;
  databaseDate?: string;
  versionUrl?: string;
  downloadUrlEndpoint?: string;
}

export interface PreparedCrSource {
  file: string;
  metadata: SourceMetadata;
  commit(): void;
  cleanup(): void;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export async function hashSource(file: string): Promise<string> {
  const hash = createHash('sha256');
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}

function readMetadata(file: string, source: SourceMetadata['source']): SourceMetadata | undefined {
  try {
    const value: unknown = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!isRecord(value) || value.source !== source || typeof value.sourceUrl !== 'string'
      || typeof value.downloadedAt !== 'string' || typeof value.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(value.sha256)) return;
    if (source === 'RailGo-offline') {
      if (!Number.isSafeInteger(value.databaseVersion) || typeof value.databaseDate !== 'string') return;
      validateTrainDate(value.databaseDate);
    } else if (typeof value.release !== 'string' || typeof value.publishedAt !== 'string' || typeof value.assetUrl !== 'string') return;
    return value as unknown as SourceMetadata;
  } catch { return; }
}

/** 现有 RailGo source.json 可直接复用；两份来源分别保留 SHA-256。 */
export async function prepareCrSource(directory: string, source: 'gtfs' | 'railgo', refresh: boolean, transport: CrSourceTransport): Promise<PreparedCrSource> {
  const root = path.join(directory, source), filename = source === 'gtfs' ? 'feed.zip' : 'railgo.sqlite';
  const target = path.join(root, filename), metadataPath = path.join(root, 'source.json');
  const cached = readMetadata(metadataPath, source === 'gtfs' ? 'ChinaRailwayGTFS' : 'RailGo-offline');
  if (!refresh && cached && fs.existsSync(target)) {
    if (await hashSource(target) !== cached.sha256) throw new Error(`${source} 缓存校验失败，请加 --refresh 重新下载。`);
    return { file: target, metadata: cached, commit() {}, cleanup() {} };
  }
  fs.mkdirSync(root, { recursive: true });
  const staging = fs.mkdtempSync(path.join(root, '.download-'));
  try {
    let metadata: SourceMetadata;
    const file = path.join(staging, filename);
    if (source === 'gtfs') {
      const release = await transport.getJson(GTFS_RELEASE_API);
      if (!isRecord(release) || typeof release.tag_name !== 'string' || !release.tag_name
        || typeof release.published_at !== 'string' || !Number.isFinite(Date.parse(release.published_at))
        || !Array.isArray(release.assets)) throw new Error('GTFS 发布信息无效。');
      const assets = release.assets.filter((a) => isRecord(a) && a.name === 'output_gtfs.zip');
      if (assets.length !== 1 || !isRecord(assets[0])) throw new Error('GTFS 发布缺少唯一的 output_gtfs.zip。');
      const asset = assets[0];
      const expectedUrl = `${GTFS_REPOSITORY}/releases/download/${encodeURIComponent(release.tag_name)}/output_gtfs.zip`;
      if (asset.browser_download_url !== expectedUrl) throw new Error('GTFS 下载地址与官方仓库发布不一致。');
      if (asset.digest !== undefined && asset.digest !== null && (typeof asset.digest !== 'string' || !/^sha256:[a-f0-9]{64}$/.test(asset.digest))) throw new Error('GTFS 发布校验值无效。');
      await transport.download(expectedUrl, file);
      const sha256 = await hashSource(file);
      if (asset.digest && asset.digest !== `sha256:${sha256}`) throw new Error('GTFS 发布 SHA-256 校验失败。');
      metadata = { source: 'ChinaRailwayGTFS', sourceUrl: GTFS_REPOSITORY, release: release.tag_name,
        publishedAt: release.published_at, assetUrl: expectedUrl, downloadedAt: new Date().toISOString(), sha256 };
    } else {
      const version = await transport.getJson(VERSION_URL);
      if (!isRecord(version) || !Number.isSafeInteger(version.latest_db) || Number(version.latest_db) < 0
        || typeof version.db !== 'string' || !/^\d{8}$/.test(version.db)) throw new Error('RailGo 官方版本响应无效。');
      const databaseDate = validateTrainDate(`${version.db.slice(0, 4)}-${version.db.slice(4, 6)}-${version.db.slice(6)}`);
      const response = await transport.getJson(DOWNLOAD_URL);
      if (!isRecord(response) || response.code !== 200 || typeof response.url !== 'string') throw new Error('RailGo 官方下载地址响应无效。');
      const url = new URL(response.url);
      if (url.protocol !== 'https:' || url.username || url.password) throw new Error('RailGo 官方下载地址必须为 HTTPS。');
      const archiveDate = /\/(\d{8})\.zip$/.exec(url.pathname)?.[1];
      if (archiveDate && archiveDate !== version.db) throw new Error('RailGo 官方版本与下载包日期不一致。');
      const zip = path.join(staging, 'database.zip');
      await transport.download(url.href, zip);
      await extractRailgoDatabase(zip, file);
      metadata = { source: 'RailGo-offline', sourceUrl: 'https://github.com/RailGoApps/RailGo/blob/main/pages/oobe/download.vue',
        versionUrl: VERSION_URL, downloadUrlEndpoint: DOWNLOAD_URL, databaseVersion: Number(version.latest_db), databaseDate,
        downloadedAt: new Date().toISOString(), sha256: await hashSource(file) };
    }
    return { file, metadata,
      commit() { fs.renameSync(file, target); writeDownloadJsonAtomic(metadataPath, metadata, true); },
      cleanup() { fs.rmSync(staging, { recursive: true, force: true }); },
    };
  } catch (error) { fs.rmSync(staging, { recursive: true, force: true }); throw error; }
}

/** 按稳定 trip_id/code 精确关联，不使用 RailGo 的开行日或停站过滤 GTFS。 */
export function supplementRailgo(file: string, schedule: Record<string, CrSourceTrain>, stations: Record<string, CrSourceStation>): {
  matchedTrains: number; trainsWithCar: number; missingTrainCodes: string[]; missingStationInfo: string[];
} {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    if (db.prepare('PRAGMA quick_check').get()?.quick_check !== 'ok') throw new Error('RailGo SQLite 完整性检查失败。');
    const query = db.prepare('SELECT numberFull, car, carOwner, runner, bureauName, type FROM trains WHERE code = ?');
    const result = { matchedTrains: 0, trainsWithCar: 0, missingTrainCodes: [] as string[], missingStationInfo: [] as string[] };
    for (const [primary, train] of Object.entries(schedule)) {
      const row = query.get(train.railgoCode);
      if (!row) { result.missingTrainCodes.push(train.railgoCode); continue; }
      result.matchedTrains++;
      const numberFull = parseRailgoTrainNumbers(row.numberFull, primary);
      if (numberFull) train.numberFull = numberFull;
      for (const [from, to] of [['car', 'car'], ['carOwner', 'carOwner'], ['runner', 'runner'], ['bureauName', 'bureauName'], ['type', 'serviceType']] as const) {
        const value = row[from];
        if (typeof value === 'string' && value.trim()) train[to] = value.trim();
      }
      if (train.car) { train.type = train.car; result.trainsWithCar++; }
    }
    const stationQuery = db.prepare('SELECT pinyin, pinyinTriple, city FROM stations WHERE telecode = ?');
    for (const [name, station] of Object.entries(stations)) {
      const row = stationQuery.get(station.telecode);
      if (!row) { result.missingStationInfo.push(name); continue; }
      for (const [from, to] of [['pinyin', 'pinyin'], ['pinyinTriple', 'pinyin_short'], ['city', 'cityName']] as const) {
        const value = row[from];
        if (!station[to] && typeof value === 'string' && value.trim()) station[to] = value.trim();
      }
    }
    return result;
  } finally { db.close(); }
}
