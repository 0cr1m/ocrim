import type { AssetLoadingStatusEvent } from './contracts.ts';

const DATA_LABEL_MAP: Record<string, string> = {
  'OSM.json': '线路数据',
  'trains.json': '车次数据',
};

/**
 * 功能：将字节数格式化为更易读的文本。
 * 副作用：无。
 * @param {number} bytes
 * @returns {string}
 */
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/**
 * 功能：根据数据文件名返回面向用户的中文标签。
 * 副作用：无。
 * @param {string} url
 * @returns {string}
 */
function getDataLabel(url: string): string {
  return DATA_LABEL_MAP[url] || url;
}

/**
 * 功能：将结构化加载进度事件转换为 UI 展示文案。
 * 副作用：无。
 * @param {AssetLoadingStatusEvent} status
 * @returns {string}
 */
export function formatAssetLoadingStatus(status: AssetLoadingStatusEvent): string {
  const dataLabel = getDataLabel(status.url);
  const receivedBytes = status.receivedBytes ?? 0;
  const totalBytes = status.totalBytes ?? 0;

  if (status.phase === 'downloading') {
    if (totalBytes > 0) {
      const percent = Math.min(100, Math.floor(receivedBytes / totalBytes * 100));
      return `正在下载${dataLabel}... ${percent}% (${formatBytes(receivedBytes)} / ${formatBytes(totalBytes)})`;
    }
    return `正在下载${dataLabel}... ${formatBytes(receivedBytes)}`;
  }

  if (status.phase === 'downloaded') {
    if (totalBytes > 0) {
      return `${dataLabel}下载完成，正在整理数据... (${formatBytes(receivedBytes)} / ${formatBytes(totalBytes)})`;
    }
    return `${dataLabel}下载完成，正在整理数据... (${formatBytes(receivedBytes)})`;
  }

  if (status.phase === 'decompressing') {
    return `正在解压${dataLabel}...`;
  }

  if (status.phase === 'parsing') {
    if (status.url === 'trains.json') return '正在解析车次与红色轨迹对比数据...';
    return `正在解析${dataLabel}...`;
  }

  return '';
}

/**
 * 功能：判断当前加载阶段是否值得主动等待一次浏览器绘制。
 * 副作用：无。
 * @param {AssetLoadingStatusEvent} status
 * @returns {boolean}
 */
export function shouldYieldAfterAssetStatus(status: AssetLoadingStatusEvent): boolean {
  return status.phase === 'decompressing'
    || status.phase === 'parsing';
}
