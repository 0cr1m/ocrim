/** 数据加载公开契约：只描述数据和所需操作，不包含传输、缓存或地图实现。 */
import type { CoreRuntime } from '../../core/index.ts';
import type { RawTrainScheduleMap } from '../../core/index.ts';

export interface AssetLoadingStatusEvent {
  phase: 'downloading' | 'downloaded' | 'decompressing' | 'parsing';
  url: string;
  receivedBytes?: number;
  totalBytes?: number;
}

type MetadataRecord = Record<string, unknown>;

export type DataManifestEntry = string | { path?: string; hash?: string; metadata?: MetadataRecord };
export type DataManifest = Record<string, DataManifestEntry>;

/** 应用启动和配色准备需要的数据能力；失败可通过 DataLoadFailure 声明恢复动作。 */
export interface DataSource {
  loadDataManifest: () => Promise<DataManifest | null>;
  loadOSMData: () => Promise<CoreRuntime>;
  fetchTrainData: () => Promise<RawTrainScheduleMap | null>;
  releaseTrainDataCache: () => void;
}

export interface DataSourceOptions {
  signal?: AbortSignal;
  onAssetStatus?: (status: AssetLoadingStatusEvent) => void | Promise<void>;
}

export type DataSourceFactory = (options: DataSourceOptions) => DataSource;

export interface TrainLoadingState {
  status: 'idle' | 'loading' | 'ready' | 'error';
  message: string;
  recovery?: DataLoadRecovery;
}

export interface TrainScheduleCalendarInfo {
  activeDate: string | null;
  defaultDate: string | null;
  dataFetchDate?: string | null;
  availableDates: readonly string[];
}

/** 数据源通过普通元数据说明失败后的恢复动作；未知错误默认允许原地重试。 */
export type DataLoadRecovery = 'retry' | 'reload';
export interface DataLoadFailure extends Error {
  readonly recovery: DataLoadRecovery;
}

/** 消费公开恢复协议，不依赖异常类、传输库或错误文案。 */
export function getDataLoadRecovery(error: unknown): DataLoadRecovery {
  return typeof error === 'object' && error !== null && 'recovery' in error && error.recovery === 'reload'
    ? 'reload' : 'retry';
}
