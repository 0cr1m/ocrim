import { throwIfCancelled } from '../platform/cancellation.ts';
import {
  fetchBrotliJson,
  fetchTrainData as fetchCoreTrainData,
  loadDataManifest as loadCoreDataManifest,
} from './browser/browserAssets.ts';
import type { BrowserAssetsState, BrowserAssetTransportOptions } from './browser/browserAssets.ts';
import type { DataSource, DataSourceOptions, DataManifest } from './contracts.ts';
import { createCoreFromOsmBytes, createCoreFromOsmData } from '../../core/index.ts';
import type { RawTrainScheduleMap } from '../../core/index.ts';
import type { CoreRuntime } from '../../core/index.ts';
import { processTrainDataInWorker } from './browser/trainDataWorker.ts';

type DataLoaderOptions = DataSourceOptions & Omit<BrowserAssetTransportOptions, 'onStatus' | 'decodeData'>;

function isRawTrainScheduleMap(data: unknown): data is RawTrainScheduleMap {
  return data !== null && typeof data === 'object' && !Array.isArray(data);
}

function isObjectRecord(data: unknown): data is Record<string, unknown> {
  return data !== null && typeof data === 'object' && !Array.isArray(data);
}

export class DataLoader implements DataSource {
  private readonly assets: BrowserAssetsState<RawTrainScheduleMap> = {
    trainData: null,
    trainDataPromise: null,
    dataManifestPromise: null,
  };
  private readonly options: DataLoaderOptions;
  /**
   * 功能：创建资源请求与核心数据的加载边界。
   * 输入：可选的请求、解码器工厂与下载/解压进度回调。
   * 输出：未加载数据的实例；线路加载时直接返回 core，由调用方持有。
   * 副作用：无；网络请求仅在调用加载方法时发生。
   */
  constructor(options: DataLoaderOptions = {}) {
    this.options = options;
  }

  /**
   * 功能：读取数据资源清单，获得内容 hash 文件名。
   * 副作用：发起一次网络请求并缓存结果；清单缺失时回退旧路径。
   * @returns {Promise<Record<string, string | { path?: string }> | null>}
   */
  async loadDataManifest(): Promise<DataManifest | null> {
    return loadCoreDataManifest(this.assets, this.options.fetchResource, this.options.signal);
  }

  /**
   * 功能：拉取 `.br` 数据，解压 JSON 或 OSM 混合编码为原始对象。
   * 副作用：发起网络请求、动态加载 `brotli-dec-wasm`，并在可用时上报结构化下载进度。
   * @param {string} url
   * @returns {Promise<unknown>}
   * @throws {import('./browser/browserAssets.ts').DataAssetLoadError} 资源加载失败时保留阶段和原始原因。
   */
  async fetchData(url: string): Promise<unknown> {
    const { onAssetStatus, ...transport } = this.options;
    return fetchBrotliJson(this.assets, url, {
      ...transport,
      ...(url === 'trains.json' && !transport.loadDecoder && !transport.processCompressedData ? {
        processCompressedData: (bytes: Uint8Array, path: string, onParsing: () => Promise<void>) =>
          processTrainDataInWorker(bytes, path, onParsing, this.options.signal),
      } : {}),
      ...(onAssetStatus ? { onStatus: onAssetStatus } : {}),
    });
  }

  /**
   * 功能：加载并缓存列车原始数据，避免切换图层时重复解压同一份文件。
   * 副作用：会写入私有缓存。
   * @returns {Promise<import('../../core/index.ts').RawTrainScheduleMap | null>}
   */
  async fetchTrainData(): Promise<RawTrainScheduleMap | null> {
    return fetchCoreTrainData(this.assets, async (url) => {
      const data = await this.fetchData(url);
      if (!isRawTrainScheduleMap(data)) {
        throw new Error(`列车数据格式无效（${url}）：根节点必须是对象`);
      }
      return data;
    }, this.options.signal);
  }

  /**
   * 功能：在 core 车次索引建立后释放已下载的原始时刻表缓存。
   * 输入：无。输出：无。
   * 副作用：清空原始数据引用，不修改 core；后续显式 fetchTrainData 会重新加载。
   * 边界与异常：进行中的请求仍可能写入缓存，调用方须先等待 fetchTrainData 完成。
   */
  releaseTrainDataCache(): void {
    this.assets.trainData = null;
  }

  /**
   * 功能：加载并标准化 OSM 主数据，返回独立的 rail core。
   * 输入：无；输出：包含线路数据与索引的新 core，由调用方管理生命周期。
   * 副作用：请求并解压资源，不在加载器中保存 core 或重复暴露索引。
   * 边界与异常：根节点无效或请求失败时抛出异常，不影响已返回的 core。
   * @returns {Promise<import('../../core/index.ts').CoreRuntime>}
   */
  async loadOSMData(): Promise<CoreRuntime> {
    const { onAssetStatus, ...transport } = this.options;
    let parsedCore: CoreRuntime | undefined;
    const rawData = await fetchBrotliJson(this.assets, 'OSM.json', {
      ...transport,
      ...(onAssetStatus ? { onStatus: onAssetStatus } : {}),
      decodeData: (bytes, path) => { parsedCore = createCoreFromOsmBytes(bytes, path); return parsedCore; },
    });
    throwIfCancelled(this.options.signal);
    if (parsedCore) return parsedCore;
    if (!isObjectRecord(rawData)) {
      throw new Error('OSM 数据格式无效（OSM.json）：根节点必须是对象');
    }
    return createCoreFromOsmData(rawData);
  }
}
