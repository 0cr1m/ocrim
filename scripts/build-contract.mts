/** 构建基址与离线缓存预算；Vite、SW 生成和产物检查共用同一契约。 */
import fs from 'node:fs';
import path from 'node:path';
import type { GenerateSWOptions } from 'workbox-build';
import { isVersionedDataAssetPath } from '../core/codecs.ts';

export const MAXIMUM_OFFLINE_FILE_BYTES = 20 * 1024 * 1024;
export const MAXIMUM_OFFLINE_TOTAL_BYTES = 24 * 1024 * 1024;

const offlineAssetNames = ['OSM.json', 'trains.json'] as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** 读取构建允许发布的文件清单。无清单时可构建应用壳；已有清单必须完整。 */
export function readPublishedDataManifest(directory: string) {
  const directoryStat = fs.lstatSync(directory, { throwIfNoEntry: false });
  if (!directoryStat) return;
  if (!directoryStat.isDirectory()) throw new Error('发布数据目录必须是实际目录');

  const manifestPath = path.join(directory, 'data-manifest.json');
  const manifestStat = fs.lstatSync(manifestPath, { throwIfNoEntry: false });
  if (!manifestStat) return;
  if (!manifestStat.isFile()) throw new Error('data-manifest.json 必须是常规文件');
  const manifestBytes = fs.readFileSync(manifestPath);
  const manifest: unknown = JSON.parse(manifestBytes.toString('utf8'));
  const entries = isRecord(manifest) ? manifest.assets : undefined;
  if (!isRecord(entries) || Object.keys(entries).length !== offlineAssetNames.length
    || !offlineAssetNames.every((name) => Object.hasOwn(entries, name))) {
    throw new Error('离线数据清单必须且只能包含 OSM.json 与 trains.json');
  }

  const assets = offlineAssetNames.map((name) => {
    const entry = entries[name];
    if (!isRecord(entry) || typeof entry.hash !== 'string' || !isVersionedDataAssetPath(name, entry.path, entry.hash)) {
      throw new Error(`离线资源路径必须符合版本化 .json.br / OSM .bin.br 发布格式: ${name}`);
    }
    if (typeof entry.size !== 'number' || !Number.isSafeInteger(entry.size) || entry.size < 0) {
      throw new Error(`数据清单条目缺少有效的 size: ${name}`);
    }
    return { path: entry.path, hash: entry.hash, size: entry.size };
  });
  return { manifestBytes, assets };
}

/** 功能：识别会改变 URL 或文件路径解释的 ASCII 控制字符；输入字符串，输出布尔值，无副作用。 */
function hasAsciiControlCharacters(value: string): boolean {
  return [...value].some((character) => character.charCodeAt(0) <= 31 || character.charCodeAt(0) === 127);
}

/**
 * 功能：校验站点绝对路径基址，缺省时返回根路径。
 * 输入：APP_BASE_PATH；输出：原路径。无副作用。
 * 边界：拒绝外部 URL、查询、片段、反斜杠、目录穿越和 ASCII 控制字符；非法百分号编码会抛错。
 */
export function resolveAppBasePath(value: string | undefined = process.env.APP_BASE_PATH): string {
  const base = value || '/';
  if (hasAsciiControlCharacters(base)) {
    throw new Error('APP_BASE_PATH must not contain ASCII control characters');
  }
  if (!base.startsWith('/') || !base.endsWith('/') || /[\\?#]/.test(base) || base.includes('//')) {
    throw new Error('APP_BASE_PATH must be an absolute path starting and ending with "/", for example "/ocrim/"');
  }
  for (const segment of base.split('/')) {
    const decoded = decodeURIComponent(segment);
    if (hasAsciiControlCharacters(decoded)) {
      throw new Error('APP_BASE_PATH must not contain encoded ASCII control characters');
    }
    if (decoded === '.' || decoded === '..' || /[\\/]/.test(decoded)) {
      throw new Error('APP_BASE_PATH must not contain traversal or encoded path separators');
    }
  }
  return base;
}

/**
 * 功能：创建单文件 Workbox SW 配置，资源 URL 统一使用部署基址。
 * 输入：构建目录、基址和 sourcemap 开关；输出：generateSW 的配置。无副作用。
 * 边界：新版本等待应用确认，不自动接管页面；map 文件不会进入预缓存。
 */
export function createServiceWorkerOptions(
  directory: string,
  base: string,
  sourcemap = false,
): GenerateSWOptions {
  const appBasePath = resolveAppBasePath(base);
  return {
    globDirectory: directory,
    globPatterns: ['**/*.{html,js,css,ico,png,svg,wasm,json,br,txt,md}'],
    globIgnores: ['**/*.map', 'service-worker.js', 'workbox-*.js'],
    swDest: `${directory}/service-worker.js`,
    modifyURLPrefix: { '': appBasePath },
    navigateFallback: `${appBasePath}index.html`,
    dontCacheBustURLsMatching: /\.[0-9a-f]{12}\.(?:json|bin)\.br$/,
    maximumFileSizeToCacheInBytes: MAXIMUM_OFFLINE_FILE_BYTES,
    inlineWorkboxRuntime: true,
    skipWaiting: false,
    clientsClaim: false,
    cleanupOutdatedCaches: true,
    sourcemap,
  };
}
