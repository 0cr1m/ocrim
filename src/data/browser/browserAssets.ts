import { awaitWithSignal, throwIfCancelled } from '../../platform/cancellation.ts';
import type { AssetLoadingStatusEvent, DataLoadFailure, DataLoadRecovery, DataManifest, DataManifestEntry } from '../contracts.ts';
import { isVersionedDataAssetPath } from '../../../core/codecs.ts';
import { decodePublishedData } from '../../../core/codecs.ts';

export type BrotliDecoder = Pick<typeof import('brotli-dec-wasm/web'), 'decompress'>;

const DATA_MANIFEST_URL = 'data/data-manifest.json';

type DataAssetLoadPhase = 'resolving' | 'downloading' | 'decompressing' | 'parsing';

const DATA_ASSET_PHASE_LABELS: Record<DataAssetLoadPhase, string> = {
  resolving: '解析数据地址',
  downloading: '下载数据',
  decompressing: '解压数据',
  parsing: '解析数据',
};

/**
 * 功能：保留数据清单加载失败的地址与原始原因。
 */
export class DataManifestLoadError extends Error {
  readonly url: string;

  constructor(url: string, cause: unknown) {
    const reason = cause instanceof Error ? cause.message : String(cause);
    super(`加载数据清单失败（${url}）：${reason}`, { cause });
    this.name = 'DataManifestLoadError';
    this.url = url;
  }
}

/**
 * 功能：保留数据资源加载失败的逻辑文件名、阶段与原始原因。
 * 说明：上层可直接将 `message` 展示给用户，并使用 `phase/url/cause` 做诊断。
 */
export class DataAssetLoadError extends Error implements DataLoadFailure {
  readonly url: string;
  readonly phase: DataAssetLoadPhase;
  readonly recovery: DataLoadRecovery;

  constructor(url: string, phase: DataAssetLoadPhase, cause: unknown) {
    const reason = cause instanceof Error ? cause.message : String(cause);
    super(`${DATA_ASSET_PHASE_LABELS[phase]}失败（${url}）：${reason}`, { cause });
    this.name = 'DataAssetLoadError';
    this.url = url;
    this.phase = phase;
    this.recovery = cause instanceof BrotliModuleLoadError
      || (typeof cause === 'object' && cause !== null && 'recovery' in cause && cause.recovery === 'reload') ? 'reload' : 'retry';
  }
}

/** 动态模块下载失败会被浏览器模块表缓存；保留原因并明确要求刷新页面后重试。 */
class BrotliModuleLoadError extends Error {
  constructor(cause: unknown) {
    super('解压组件加载失败，请刷新页面后重试', { cause });
    this.name = 'BrotliModuleLoadError';
  }
}

export interface BrowserAssetsState<TTrainData = unknown> {
  dataManifest?: DataManifest | null;
  dataManifestPromise?: Promise<DataManifest | null> | null;
  dataManifestUrl?: string;
  trainData?: TTrainData | null;
  trainDataPromise?: Promise<TTrainData | null> | null;
}

let brotliDecoderPromise: Promise<BrotliDecoder> | null = null;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isDataManifestEntry(value: unknown): value is DataManifestEntry {
  if (typeof value === 'string') return true;
  if (!isRecord(value)) return false;

  const { path, hash, metadata } = value;
  return (path === undefined || typeof path === 'string')
    && (hash === undefined || typeof hash === 'string')
    && (metadata === undefined || isRecord(metadata));
}

function isDataManifest(value: unknown): value is DataManifest {
  return isRecord(value) && Object.entries(value).every(([logicalName, entry]) => {
    if (!isDataManifestEntry(entry)) return false;
    const assetPath = typeof entry === 'string' ? entry : entry.path;
    return assetPath === undefined || isVersionedDataAssetPath(
      logicalName, assetPath, typeof entry === 'string' ? undefined : entry.hash,
    );
  });
}

/**
 * 函数：loadBrotliDecoder
 * 输入：
 * - 无
 * 输出：
 * - 返回值: Promise<{ decompress: (buf: Uint8Array) => Uint8Array }>
 * 副作用：动态加载公开 web 模块并初始化 WASM；成功后复用，WASM 失败后允许同页重试。
 * 边界与异常：模块下载失败抛出需要整页刷新的错误，避免重复命中浏览器缓存的 import 拒绝。
 */
function loadBrotliDecoder(): Promise<BrotliDecoder> {
  if (!brotliDecoderPromise) {
    brotliDecoderPromise = import('brotli-dec-wasm/web')
      .catch((error) => { throw new BrotliModuleLoadError(error); })
      .then(async (brotli) => {
        await brotli.default();
        return brotli;
      })
      .catch((error) => {
        brotliDecoderPromise = null;
        throw error;
      });
  }
  return brotliDecoderPromise;
}


/**
 * 功能：在存在回调时上报结构化资源加载状态。
 * 副作用：无。
 * @param {((status: AssetLoadingStatusEvent) => void | Promise<void>) | undefined} onStatus
 * @param {AssetLoadingStatusEvent} status
 * @returns {Promise<void>}
 */
async function notifyStatus(
  onStatus: ((status: AssetLoadingStatusEvent) => void | Promise<void>) | undefined,
  status: AssetLoadingStatusEvent
): Promise<void> {
  if (typeof onStatus === 'function') {
    await onStatus(status);
  }
}

/**
 * 功能：读取数据资源清单，获得内容 hash 文件名。
 * 副作用：发起一次网络请求并缓存结果；清单明确返回 404 时回退旧路径。
 * @param {BrowserAssetsState} assets
 * @returns {Promise<Record<string, string | { path?: string, metadata?: Record<string, unknown> }> | null>}
 * @throws {DataManifestLoadError} 网络、HTTP、JSON 或清单结构异常时抛出并保留原因。
 */
export async function loadDataManifest(
  assets: BrowserAssetsState,
  fetchResource: typeof fetch = fetch,
  signal?: AbortSignal,
): Promise<DataManifest | null> {
  throwIfCancelled(signal);
  if (assets.dataManifest !== undefined) return assets.dataManifest;
  if (assets.dataManifestPromise) return awaitWithSignal(assets.dataManifestPromise, signal);

  const manifestUrl = assets.dataManifestUrl || DATA_MANIFEST_URL;
  const request = async (): Promise<DataManifest | null> => {
    try {
      const response = await awaitWithSignal(fetchResource(manifestUrl, {
        method: 'GET', cache: 'no-cache', ...(signal ? { signal } : {}),
      }), signal);
      throwIfCancelled(signal);
      if (response.status === 404) return null;
      if (!response.ok) {
        const statusText = response.statusText ? ` ${response.statusText}` : '';
        throw new Error(`HTTP ${response.status}${statusText}`);
      }
      const manifest: unknown = await awaitWithSignal(response.json(), signal);
      throwIfCancelled(signal);
      const manifestAssets = isRecord(manifest) ? manifest.assets : null;
      if (!isDataManifest(manifestAssets)) {
        throw new Error('data-manifest.json 缺少合法的 assets 对象');
      }
      return manifestAssets;
    } catch (error) {
      throwIfCancelled(signal);
      if (error instanceof DataManifestLoadError) throw error;
      throw new DataManifestLoadError(manifestUrl, error);
    }
  };
  assets.dataManifestPromise = request().then((manifestAssets) => {
    throwIfCancelled(signal);
    assets.dataManifest = manifestAssets;
    return manifestAssets;
  }).finally(() => { assets.dataManifestPromise = null; });
  return assets.dataManifestPromise;
}

/**
 * 功能：将逻辑数据名解析成实际请求地址和缓存策略。
 * 边界：清单指定的路径必须匹配发布格式；无清单或未指定路径时保留旧文件回退。
 * 副作用：可能触发清单加载。
 * @param {BrowserAssetsState} assets
 * @param {string} url
 * @returns {Promise<{ path: string, cache: RequestCache }>}
 */
export async function resolveDataAsset(assets: BrowserAssetsState, url: string, fetchResource: typeof fetch = fetch, signal?: AbortSignal): Promise<{ path: string, cache: RequestCache }> {
  const manifest = await loadDataManifest(assets, fetchResource, signal);
  throwIfCancelled(signal);
  const entry = manifest?.[url];
  const assetPath = typeof entry === 'string'
    ? entry
    : entry?.path;

  if (assetPath !== undefined) {
    const hash = typeof entry === 'string' ? undefined : entry?.hash;
    if (!isVersionedDataAssetPath(url, assetPath, hash)) {
      throw new DataManifestLoadError(
        assets.dataManifestUrl || DATA_MANIFEST_URL,
        new Error(`数据资源路径不符合发布格式: ${url} -> ${assetPath}`),
      );
    }
    return {
      path: assetPath,
      cache: 'force-cache',
    };
  }

  return {
    path: url + '.br',
    cache: 'no-cache',
  };
}

/** 浏览器传输适配能力；默认使用 fetch 和共享 WASM 初始化。 */
export interface BrowserAssetTransportOptions {
  signal?: AbortSignal;
  fetchResource?: typeof fetch;
  loadDecoder?: () => Promise<BrotliDecoder>;
  onStatus?: (status: AssetLoadingStatusEvent) => void | Promise<void>;
  processCompressedData?: (bytes: Uint8Array, path: string, onParsing: () => Promise<void>) => Promise<unknown>;
  /** 同步消费解压字节；默认解析为原始发布对象，也可直接建立核心实例。 */
  decodeData?: (bytes: Uint8Array, path: string) => unknown;
}

/**
 * 功能：拉取 `.br` 数据，解压并解析 JSON 或 OSM 混合编码。
 * 副作用：发起网络请求、动态加载 `brotli-dec-wasm`，并在可用时上报结构化下载进度。
 * @param {BrowserAssetsState} assets
 * @param {string} url
 * @param {{ onStatus?: (status: AssetLoadingStatusEvent) => void | Promise<void> }} [options]
 * @returns {Promise<unknown>}
 * @throws {DataAssetLoadError} 资源地址解析、下载、解压或发布格式解析失败时抛出。
 */
export async function fetchBrotliJson(
  assets: BrowserAssetsState,
  url: string,
  options: BrowserAssetTransportOptions = {}
): Promise<unknown> {
  const signal = options.signal;
  let phase: DataAssetLoadPhase = 'resolving';
  // 状态回调也可能等待绘制；取消后既不等待旧回调，也不发送后续状态。
  const report = async (status: AssetLoadingStatusEvent): Promise<void> => {
    throwIfCancelled(signal);
    await awaitWithSignal(notifyStatus(options.onStatus, status), signal);
    throwIfCancelled(signal);
  };
  try {
    throwIfCancelled(signal);
    const fetchResource = options.fetchResource ?? fetch;
    const dataAsset = await resolveDataAsset(assets, url, fetchResource, signal);
    throwIfCancelled(signal);
    const decoderPromise = options.processCompressedData ? null : (options.loadDecoder ?? loadBrotliDecoder)();
    // 路径校验后立即预热解码器，与响应头和数据体下载并发；提前拒绝仍在解压阶段报告。
    void decoderPromise?.catch(() => undefined);
    phase = 'downloading';
    const response = await awaitWithSignal(fetchResource(dataAsset.path, {
      method: 'GET',
      cache: dataAsset.cache,
      ...(signal ? { signal } : {}),
    }), signal);
    throwIfCancelled(signal);
    if (!response.ok) {
      const statusText = response.statusText ? ` ${response.statusText}` : '';
      throw new Error(`HTTP ${response.status}${statusText}`);
    }

    let compressedData: Uint8Array | null = null;
    const totalBytes = Number(response.headers.get('content-length')) || 0;
    const reader = response.body?.getReader?.();

    if (!reader) {
      await report({
        phase: 'downloading',
        url,
        receivedBytes: 0,
        totalBytes,
      });
      const compressedArrayBuffer = await awaitWithSignal(response.arrayBuffer(), signal);
      compressedData = new Uint8Array(compressedArrayBuffer);
      await report({
        phase: 'downloaded',
        url,
        receivedBytes: compressedData.length,
        totalBytes: totalBytes || compressedData.length,
      });
    } else {
      const cancelReader = (): void => { void reader.cancel(signal?.reason).catch(() => undefined); };
      signal?.addEventListener('abort', cancelReader, { once: true });
      try {
        let chunks: Uint8Array[] = [];
        let receivedBytes = 0;
        let lastReportedPercent = -1;
        let lastReportedBytes = 0;

        let finished = false;
        while (!finished) {
          const { done, value } = await awaitWithSignal(reader.read(), signal);
          finished = done;
          if (finished) break;
          if (!value) continue;

          chunks.push(value);
          receivedBytes += value.length;

          if (totalBytes > 0) {
            const percent = Math.min(100, Math.floor(receivedBytes / totalBytes * 100));
            if (percent !== lastReportedPercent) {
              await report({
                phase: 'downloading',
                url,
                receivedBytes,
                totalBytes,
              });
              lastReportedPercent = percent;
            }
          } else if (receivedBytes - lastReportedBytes >= 512 * 1024) {
            await report({
              phase: 'downloading',
              url,
              receivedBytes,
              totalBytes,
            });
            lastReportedBytes = receivedBytes;
          }
        }

        await report({
          phase: 'downloaded',
          url,
          receivedBytes,
          totalBytes,
        });

        compressedData = new Uint8Array(receivedBytes);
        const targetCompressedData = compressedData;
        let offset = 0;
        chunks.forEach((chunk) => {
          targetCompressedData.set(chunk, offset);
          offset += chunk.length;
        });
        chunks = [];
      } finally {
        signal?.removeEventListener('abort', cancelReader);
        reader.releaseLock();
      }
    }

    phase = 'decompressing';
    await report({
      phase: 'decompressing',
      url,
    });
    throwIfCancelled(signal);
    if (!compressedData) {
      throw new Error(`下载数据为空: ${url}`);
    }

    if (options.processCompressedData) {
      const processed = await awaitWithSignal(options.processCompressedData(compressedData, dataAsset.path, async () => {
        phase = 'parsing';
        await report({ phase: 'parsing', url });
      }), signal);
      throwIfCancelled(signal);
      if (processed !== undefined) return processed;
    }
    const brotli = await awaitWithSignal(decoderPromise ?? (options.loadDecoder ?? loadBrotliDecoder)(), signal);

    let decompressedData: Uint8Array | null = brotli.decompress(compressedData);
    compressedData = null;
    phase = 'parsing';
    await report({
      phase: 'parsing',
      url,
    });
    const data = (options.decodeData ?? decodePublishedData)(decompressedData, dataAsset.path);
    decompressedData = null;

    return data;
  } catch (error) {
    throwIfCancelled(signal);
    if (error instanceof DataAssetLoadError) throw error;
    throw new DataAssetLoadError(url, phase, error);
  }
}

/**
 * 功能：加载并缓存列车原始数据，避免切换图层时重复解压同一份文件。
 * 副作用：会写入 `assets.trainData/trainDataPromise`。
 * @param {BrowserAssetsState<TTrainData>} assets
 * @param {(url: string) => Promise<TTrainData | null>} fetchData
 * @returns {Promise<TTrainData | null>}
 */
export async function fetchTrainData<TTrainData>(
  assets: BrowserAssetsState<TTrainData>,
  fetchData: (url: string) => Promise<TTrainData | null>,
  signal?: AbortSignal,
): Promise<TTrainData | null> {
  throwIfCancelled(signal);
  if (assets.trainData !== undefined && assets.trainData !== null) {
    return Promise.resolve(assets.trainData);
  }
  if (assets.trainDataPromise) {
    return awaitWithSignal(assets.trainDataPromise, signal);
  }

  assets.trainDataPromise = awaitWithSignal(fetchData('trains.json'), signal)
    .then((data) => {
      throwIfCancelled(signal);
      assets.trainData = data;
      return data;
    })
    .finally(() => {
      assets.trainDataPromise = null;
    });

  return assets.trainDataPromise;
}
