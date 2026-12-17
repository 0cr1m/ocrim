/** CR 下载传输与可校验快照；转换成功后提交，失败不替换旧缓存。 */
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { pipeline } from 'node:stream/promises';
import type { Readable } from 'node:stream';
import axios from 'axios';
import { writeDownloadJsonAtomic } from './download-cache.ts';
import { extractRailgoDatabase } from './railgo-archive.ts';
import { validateTrainDate } from './pipeline-options.ts';

export const GTFS_REPOSITORY = 'https://github.com/wensimehrp/chinese-railway-gtfs';
export const GTFS_RELEASE_API = 'https://api.github.com/repos/wensimehrp/chinese-railway-gtfs/releases/latest';
const VERSION_URL = 'https://gateway.zenglingkun.cn/api/v2/info';
const DOWNLOAD_URL = 'https://gateway.zenglingkun.cn/api/v2/url/db';

export interface CrDownloadResult {
  lastModified?: string;
}

export interface CrSourceTransport {
  getJson(url: string): Promise<unknown>;
  download(url: string, destination: string, onProgress?: (received: number, total?: number) => void): Promise<void | CrDownloadResult>;
}

function parseHttpLastModified(value: unknown): string | undefined {
  const raw = Array.isArray(value) ? value[0] : value;
  if (typeof raw !== 'string' || !raw.trim()) return undefined;
  const timestamp = Date.parse(raw);
  return Number.isFinite(timestamp) ? new Date(timestamp).toISOString() : undefined;
}

/** 连接重置或上游 5xx 最多尝试三次；格式、磁盘、认证和限流错误直接失败。 */
async function retrySourceIo<T>(action: () => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try { return await action(); } catch (error) {
      const code = isRecord(error) && typeof error.code === 'string' ? error.code : '';
      const status = axios.isAxiosError(error) ? error.response?.status : undefined;
      const retryable = ['ECONNRESET', 'ECONNREFUSED', 'ETIMEDOUT', 'ECONNABORTED', 'EAI_AGAIN', 'ERR_STREAM_PREMATURE_CLOSE'].includes(code)
        || (status !== undefined && status >= 500 && status < 600);
      if (attempt === 2 || !retryable) throw error;
      await new Promise((resolve) => setTimeout(resolve, (attempt + 1) * 500));
    }
  }
}

function describeTransportError(error: unknown): string {
  const status = axios.isAxiosError(error) ? error.response?.status : undefined;
  if (typeof status === 'number') return `HTTP ${status}`;
  const code = isRecord(error) && typeof error.code === 'string' && error.code ? error.code : '';
  return code;
}

async function requestJson(url: string): Promise<{ ok: true; data: unknown } | { ok: false; detail: string }> {
  try {
    return {
      ok: true,
      data: await retrySourceIo(async () => (await axios.get<unknown>(url, { timeout: 30000, maxContentLength: 1024 * 1024,
        headers: { 'User-Agent': 'OCRIM-CR-downloader/1.0' } })).data),
    };
  } catch (error) {
    return { ok: false, detail: describeTransportError(error) };
  }
}

async function downloadToFile(
  url: string,
  destination: string,
  onProgress?: (received: number, total?: number) => void,
): Promise<{ ok: true; lastModified?: string } | { ok: false; detail: string }> {
  try {
    let lastModified: string | undefined;
    await retrySourceIo(async () => {
      const response = await axios.get<Readable>(url, { responseType: 'stream', timeout: 60000,
        signal: AbortSignal.timeout(10 * 60 * 1000), headers: { 'User-Agent': 'OCRIM-CR-downloader/1.0' },
        ...(onProgress && { onDownloadProgress: ({ loaded, total }) => onProgress(loaded, total) }),
      });
      lastModified = parseHttpLastModified(response.headers?.['last-modified']);
      const output = fs.createWriteStream(destination, { flags: 'wx' });
      let ownsFile = false;
      output.once('open', () => { ownsFile = true; });
      try { await pipeline(response.data, output); }
      catch (error) { if (ownsFile) fs.rmSync(destination, { force: true }); throw error; }
      if (lastModified) {
        const mtime = new Date(lastModified);
        fs.utimesSync(destination, mtime, mtime);
      }
    });
    return { ok: true, ...(lastModified ? { lastModified } : {}) };
  } catch (error) {
    // 不传播含临时签名 URL 的 Axios 错误，仅保留状态码或网络错误码。
    return { ok: false, detail: describeTransportError(error) || 'unknown' };
  }
}

export const crSourceTransport: CrSourceTransport = {
  async getJson(url) {
    const result = await requestJson(url);
    if (!result.ok) {
      throw new Error(result.detail ? `CR 来源元数据获取失败（${result.detail}），请稍后重试。` : 'CR 来源元数据获取失败，请稍后重试。');
    }
    return result.data;
  },
  async download(url, destination, onProgress) {
    const result = await downloadToFile(url, destination, onProgress);
    if (!result.ok) {
      throw new Error(result.detail === 'unknown' ? 'CR 来源文件下载失败，请重试。' : `CR 来源文件下载失败（${result.detail}），请重试。`);
    }
    return result.lastModified ? { lastModified: result.lastModified } : undefined;
  },
};

export interface SourceMetadata {
  source: 'ChinaRailwayGTFS' | 'RailGo-offline';
  sourceUrl: string;
  sha256: string;
  downloadedAt: string;
  lastModified?: string;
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

function sanitizeDiagnosticText(text: string): string {
  return text.replace(/https?:\/\/\S+/gi, '[url]').replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120);
}

function describeRailgoDownloadResponse(value: unknown): string {
  if (isRecord(value)) {
    const parts: string[] = [];
    if ('code' in value) {
      const code = typeof value.code === 'number' || typeof value.code === 'string' ? String(value.code) : typeof value.code;
      parts.push(`code=${code}`);
    }
    parts.push(`urlType=${typeof value.url}`);
    const keys = Object.keys(value).slice(0, 8);
    if (keys.length) parts.push(`keys=${keys.join(',')}`);
    const message = ['message', 'msg', 'error']
      .map((key) => value[key])
      .find((item): item is string => typeof item === 'string' && item.trim().length > 0);
    if (message) parts.push(`message="${sanitizeDiagnosticText(message)}"`);
    return parts.join(', ');
  }
  if (typeof value === 'string') {
    const snippet = sanitizeDiagnosticText(value);
    return snippet ? `type=string, length=${value.length}, body="${snippet}"` : `type=string, length=${value.length}`;
  }
  return `type=${value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value}`;
}

function isValidRailgoDownloadResponse(value: unknown): value is { code: 200; url: string } {
  return isRecord(value) && value.code === 200 && typeof value.url === 'string';
}

function isRetryableRailgoDownloadResponse(value: unknown): boolean {
  if (typeof value === 'string') return true;
  if (!isRecord(value)) return false;
  if (value.code === undefined) return true;
  const code = typeof value.code === 'number' ? value.code
    : typeof value.code === 'string' && /^\d+$/.test(value.code) ? Number(value.code) : undefined;
  if (code !== undefined && (code === 101 || code >= 500 || code === 429 || code === 408)) return true;
  return ['message', 'msg', 'error'].some((key) => typeof value[key] === 'string' && /timed?\s*out|接口访问错误/i.test(value[key]));
}

const RAILGO_DOWNLOAD_URL_MAX_ATTEMPTS = 5;

async function fetchRailgoDownloadResponse(transport: CrSourceTransport, retryDelayMs: number): Promise<{ code: 200; url: string }> {
  let response: unknown;
  for (let attempt = 0; attempt < RAILGO_DOWNLOAD_URL_MAX_ATTEMPTS; attempt++) {
    response = await transport.getJson(DOWNLOAD_URL);
    if (isValidRailgoDownloadResponse(response)) return response;
    if (attempt === RAILGO_DOWNLOAD_URL_MAX_ATTEMPTS - 1 || !isRetryableRailgoDownloadResponse(response)) break;
    console.warn(`RailGo 官方下载地址响应异常（${describeRailgoDownloadResponse(response)}），第 ${attempt + 1}/${RAILGO_DOWNLOAD_URL_MAX_ATTEMPTS - 1} 次重试。`);
    if (retryDelayMs > 0) await new Promise((resolve) => setTimeout(resolve, (attempt + 1) * retryDelayMs));
  }
  throw new Error(`RailGo 官方下载地址响应无效（${describeRailgoDownloadResponse(response)}）。`);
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
export async function prepareCrSource(directory: string, source: 'gtfs' | 'railgo', refresh: boolean, transport: CrSourceTransport, retryDelayMs = 2000): Promise<PreparedCrSource> {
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
      const downloadResult = await transport.download(expectedUrl, file);
      const sha256 = await hashSource(file);
      if (asset.digest && asset.digest !== `sha256:${sha256}`) throw new Error('GTFS 发布 SHA-256 校验失败。');
      const lastModified = downloadResult?.lastModified ?? release.published_at;
      metadata = { source: 'ChinaRailwayGTFS', sourceUrl: GTFS_REPOSITORY, release: release.tag_name,
        publishedAt: release.published_at, assetUrl: expectedUrl, downloadedAt: new Date().toISOString(),
        ...(lastModified ? { lastModified } : {}), sha256 };
    } else {
      const version = await transport.getJson(VERSION_URL);
      if (!isRecord(version) || !Number.isSafeInteger(version.latest_db) || Number(version.latest_db) < 0
        || typeof version.db !== 'string' || !/^\d{8}$/.test(version.db)) throw new Error('RailGo 官方版本响应无效。');
      const databaseDate = validateTrainDate(`${version.db.slice(0, 4)}-${version.db.slice(4, 6)}-${version.db.slice(6)}`);
      const response = await fetchRailgoDownloadResponse(transport, retryDelayMs);
      const url = URL.parse(response.url);
      if (url?.protocol !== 'https:' || url.username || url.password) throw new Error('RailGo 官方下载地址必须为 HTTPS。');
      const archiveDate = /\/(\d{8})\.zip$/.exec(url.pathname)?.[1];
      if (archiveDate && archiveDate !== version.db) throw new Error('RailGo 官方版本与下载包日期不一致。');
      const zip = path.join(staging, 'database.zip');
      const downloadResult = await transport.download(url.href, zip);
      await extractRailgoDatabase(zip, file);
      metadata = { source: 'RailGo-offline', sourceUrl: 'https://github.com/RailGoApps/RailGo/blob/main/pages/oobe/download.vue',
        versionUrl: VERSION_URL, downloadUrlEndpoint: DOWNLOAD_URL, databaseVersion: Number(version.latest_db), databaseDate,
        downloadedAt: new Date().toISOString(),
        ...(downloadResult?.lastModified ? { lastModified: downloadResult.lastModified } : {}),
        sha256: await hashSource(file) };
    }
    return { file, metadata,
      commit() { fs.renameSync(file, target); writeDownloadJsonAtomic(metadataPath, metadata, true); },
      cleanup() { fs.rmSync(staging, { recursive: true, force: true }); },
    };
  } catch (error) { fs.rmSync(staging, { recursive: true, force: true }); throw error; }
}
