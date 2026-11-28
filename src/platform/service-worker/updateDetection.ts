import type { DataManifest, DataManifestEntry } from '../../data/contracts.ts';

export const DATA_MANIFEST_VERSION_STORAGE_KEY = 'ocrim:data-manifest-version:v1';
const APPLICATION_UPDATE_RELOAD_STORAGE_KEY = 'ocrim:application-update-reload:v1:';

interface StorageLike {
  getItem: (key: string) => string | null;
  setItem: (key: string, value: string) => void;
}

interface ReloadStorage extends StorageLike {
  removeItem: (key: string) => void;
}

/** 仅记录用户确认代码更新所触发的下一次刷新，按部署基址隔离。 */
export function markApplicationUpdateReload(storage: ReloadStorage | null | undefined, basePath: string): void {
  try { storage?.setItem(`${APPLICATION_UPDATE_RELOAD_STORAGE_KEY}${basePath}`, '1'); }
  catch { /* 存储不可用时仍允许更新。 */ }
}

/** 新页面读取后立即删除标记，后续普通访问仍显示首次加载声明。 */
export function consumeApplicationUpdateReload(storage: ReloadStorage | null | undefined, basePath: string): boolean {
  if (!storage) return false;
  try {
    const key = `${APPLICATION_UPDATE_RELOAD_STORAGE_KEY}${basePath}`;
    const isUpdateReload = storage.getItem(key) === '1';
    storage.removeItem(key);
    return isUpdateReload;
  } catch { return false; }
}

interface DataManifestUpdateResult {
  changedAssets: string[];
  isUpdate: boolean;
}

type StoredAssetVersions = Record<string, string>;

/**
 * 功能：稳定序列化 manifest 条目，使对象字段顺序变化不会被误判为数据更新。
 * 副作用：无。
 */
function stableSerialize(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map(stableSerialize).join(',')}]`;
  }
  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, entryValue]) => `${JSON.stringify(key)}:${stableSerialize(entryValue)}`);
    return `{${entries.join(',')}}`;
  }
  return JSON.stringify(value) ?? 'undefined';
}

/**
 * 功能：把数据 manifest 转为按逻辑资源名索引的稳定版本记录。
 * 副作用：无。
 */
export function buildDataManifestAssetVersions(
  manifest: DataManifest | null | undefined
): StoredAssetVersions {
  if (!manifest) return {};
  return Object.fromEntries(
    Object.entries(manifest)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([assetName, entry]: [string, DataManifestEntry]) => [
        assetName,
        stableSerialize(entry),
      ])
  );
}

/**
 * 功能：比较本次与上次加载的数据 manifest，并记住当前版本供下次启动比较。
 * 副作用：读写传入的持久化存储；存储不可用或内容损坏时安全降级为首次加载。
 */
export function detectAndRememberDataManifestUpdate(
  manifest: DataManifest | null | undefined,
  storage: StorageLike | null | undefined
): DataManifestUpdateResult {
  const currentVersions = buildDataManifestAssetVersions(manifest);
  if (!storage || Object.keys(currentVersions).length === 0) {
    return { changedAssets: [], isUpdate: false };
  }

  let previousVersions: StoredAssetVersions | null = null;
  try {
    const storedValue = storage.getItem(DATA_MANIFEST_VERSION_STORAGE_KEY);
    if (storedValue) {
      const parsed: unknown = JSON.parse(storedValue);
      if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) {
        previousVersions = parsed as StoredAssetVersions;
      }
    }
    storage.setItem(
      DATA_MANIFEST_VERSION_STORAGE_KEY,
      JSON.stringify(currentVersions)
    );
  } catch {
    return { changedAssets: [], isUpdate: false };
  }

  if (!previousVersions) {
    return { changedAssets: [], isUpdate: false };
  }

  const assetNames = Array.from(new Set([
    ...Object.keys(previousVersions),
    ...Object.keys(currentVersions),
  ])).sort();
  const changedAssets = assetNames.filter(
    (assetName) => previousVersions?.[assetName] !== currentVersions[assetName]
  );

  return {
    changedAssets,
    isUpdate: changedAssets.length > 0,
  };
}
