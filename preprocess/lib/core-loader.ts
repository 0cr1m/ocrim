import { PUBLISHED_DIRECTORY } from '../../config/paths.mts';
import { createCoreFromOsmData } from '../../core/index.ts';
import { replaceTrainsAsync } from '../../core/index.ts';
import { buildLocalBrotliFetch } from './json-io.ts';
import type { CoreRuntime } from '../../core/index.ts';
import type { PublishedOSMData } from '../../core/index.ts';

type PreprocessTrainScheduleInput = NonNullable<Parameters<typeof replaceTrainsAsync>[1]>;
type PlainRecord = Record<string, unknown>;
type PreprocessOsmInput = PublishedOSMData | (PlainRecord & { ways: unknown[] });

interface PreprocessCoreOptions {
  withTrains?: boolean;
}

interface PublishedCoreOptions extends PreprocessCoreOptions {
  baseDir?: string;
}

/**
 * 函数：isRecord
 * 输入：
 * - value: unknown
 * 输出：
 * - 返回值: value is PlainRecord
 */
function isRecord(value: unknown): value is PlainRecord {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * 函数：isPreprocessOsmInput
 * 输入：
 * - value: unknown
 * 输出：
 * - 返回值: value is PreprocessOsmInput
 */
function isPreprocessOsmInput(value: unknown): value is PreprocessOsmInput {
  return isRecord(value) && Array.isArray(value.ways);
}

/**
 * 功能：校验车次根容器，允许新版专用 routeSegments 数组，其他条目仍须为对象或 null。
 * 输入：未知发布对象；输出：类型判定，无副作用。
 * 边界：字典协议和内部路径由正式 replaceTrainsAsync 的共享 reader 验证；不放宽车次形状。
 */
function isPreprocessTrainScheduleInput(value: unknown): value is PreprocessTrainScheduleInput {
  return isRecord(value)
    && Object.entries(value).every(([key, train]) => key === 'routeSegments'
      ? Array.isArray(train) : train === null || isRecord(train));
}

/**
 * 函数：fetchPreprocessOsmInput
 * 输入：
 * - fetchData: (url: string) => Promise<unknown>
 * - url: string
 * 输出：
 * - 返回值: Promise<PreprocessOsmInput>
 */
async function fetchPreprocessOsmInput(
  fetchData: (url: string) => Promise<unknown>,
  url: string
): Promise<PreprocessOsmInput> {
  const data = await fetchData(url);
  if (!isPreprocessOsmInput(data)) {
    throw new Error(`${url} must contain an object with a ways array.`);
  }
  return data;
}

/**
 * 函数：fetchPreprocessTrainScheduleInput
 * 输入：
 * - fetchData: (url: string) => Promise<unknown>
 * - url: string
 * 输出：
 * - 返回值: Promise<PreprocessTrainScheduleInput>
 */
async function fetchPreprocessTrainScheduleInput(
  fetchData: (url: string) => Promise<unknown>,
  url: string
): Promise<PreprocessTrainScheduleInput> {
  const data = await fetchData(url);
  if (!isPreprocessTrainScheduleInput(data)) {
    throw new Error(`${url} must contain a train schedule object.`);
  }
  return data;
}

/**
 * 功能：根据内存中的 OSM 与车次数据创建 preprocess 使用的 core runtime。
 * 副作用：创建独立运行时并按需加载时刻表；路由图由查询自动构建，不修改发布输入。
 * @param {PreprocessOsmInput} osmData
 * @param {PreprocessTrainScheduleInput | null} trainsData
 * @param {{ withTrains?: boolean }} [options]
 * @returns {Promise<CoreRuntime>}
 */
async function createPreprocessCore(
  osmData: PreprocessOsmInput,
  trainsData: PreprocessTrainScheduleInput | null = null,
  options: PreprocessCoreOptions = {}
): Promise<CoreRuntime> {
  const withTrains = options.withTrains !== false && Boolean(trainsData);
  const core = createCoreFromOsmData(osmData);

  if (withTrains && trainsData) {
    await replaceTrainsAsync(core, trainsData);
  }
  return core;
}

/**
 * 功能：从 发布目录 下的 Brotli 产物读取数据并创建 core runtime。
 * 副作用：读取本地 Brotli 文件并标准化数据。
 * @param {{ baseDir?: string, withTrains?: boolean }} [options]
 * @returns {Promise<CoreRuntime>}
 */
export async function loadCoreFromPublished(options: PublishedCoreOptions = {}) {
  const baseDir = options.baseDir || PUBLISHED_DIRECTORY;
  const withTrains = options.withTrains !== false;
  const fetchData = buildLocalBrotliFetch(baseDir);
  const osmData = await fetchPreprocessOsmInput(fetchData, 'OSM.json');
  const trainsData = withTrains ? await fetchPreprocessTrainScheduleInput(fetchData, 'trains.json') : null;
  return await createPreprocessCore(osmData, trainsData, options);
}
