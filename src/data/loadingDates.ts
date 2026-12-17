import type { DataManifest } from './contracts.ts';

const LOADING_DATA_DATE_ROWS = Object.freeze([
  { key: 'osm', label: '线路数据获取日期' },
  { key: 'trains', label: '车次数据获取日期' },
]);

type MetadataRecord = Record<string, unknown>;

const isRecord = (value: unknown): value is Record<string, unknown> => (
  Boolean(value) && typeof value === 'object' && !Array.isArray(value)
);

function readMetadata(value: object | null | undefined): MetadataRecord | null {
  const metadata = isRecord(value) ? value.metadata : null;
  return isRecord(metadata) ? metadata : null;
}

/**
 * 功能：从 metadata 对象中按优先级提取日期字段。
 * 副作用：无。
 */
function pickDateFromMetadata(metadata: MetadataRecord | null, keys: string[]): string {
  if (!metadata) return '';
  for (const key of keys) {
    const value = metadata[key];
    if (typeof value === 'string' && value.trim()) {
      return value.trim();
    }
  }
  return '';
}

/**
 * 功能：从数据对象的 metadata 中按优先级提取日期字段。
 * 副作用：无。
 */
export function pickMetadataDate(data: object | null | undefined, keys: string[]): string {
  return pickDateFromMetadata(readMetadata(data), keys);
}

/**
 * 功能：从 data-manifest 的 asset 条目中提取日期字段。
 * 副作用：无。
 */
export function pickManifestAssetDate(
  manifestAssets: DataManifest | null | undefined,
  assetName: string,
  keys: string[]
): string {
  const entry = manifestAssets?.[assetName];
  if (!entry || typeof entry === 'string') return '';
  return pickDateFromMetadata(readMetadata(entry), keys);
}

function padTwoDigits(value: number): string {
  return String(value).padStart(2, '0');
}

/**
 * 功能：将数据包日期或 Last-Modified 时间戳格式化为前端展示文本。
 * 说明：纯日期（YYYY-MM-DD）原样返回；含时刻的 ISO / HTTP 时间戳按本地时区格式化为 `YYYY-MM-DD HH:mm`。
 * 副作用：无。
 */
export function formatLoadingDataDate(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return trimmed;
  const timestamp = Date.parse(trimmed);
  if (!Number.isFinite(timestamp)) return trimmed;
  const date = new Date(timestamp);
  return `${date.getFullYear()}-${padTwoDigits(date.getMonth() + 1)}-${padTwoDigits(date.getDate())} `
    + `${padTwoDigits(date.getHours())}:${padTwoDigits(date.getMinutes())}`;
}

/**
 * 功能：生成 loading 遮罩展示的数据日期行。
 * 副作用：无。
 */
export function buildLoadingDataDateLines(
  dateByKey: Record<string, string>,
  options: { pendingText?: string } = {}
): string[] {
  const pendingText = options.pendingText || '读取中';
  return LOADING_DATA_DATE_ROWS.map(({ key, label }) => {
    const rawDate = typeof dateByKey?.[key] === 'string' ? dateByKey[key] : '';
    const date = formatLoadingDataDate(rawDate) || pendingText;
    return `${label}：${date}`;
  });
}
