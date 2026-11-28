import { PUBLISHED_DIRECTORY } from '../../config/paths.mts';
/** 本地 JSON/Brotli 读取与原子文件替换；返回 unknown 由调用方校验。 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { randomUUID } from 'node:crypto';
import { isVersionedDataAssetPath } from '../../core/codecs.ts';
import { decodePublishedData } from '../../core/codecs.ts';

export const DATA_MANIFEST_FILE_NAME = 'data-manifest.json';
type UnknownRecord = Record<string, unknown>;
type LocalDataManifestEntry = string | { path?: string; hash?: string };
type LocalDataManifestAssets = Record<string, LocalDataManifestEntry>;

function isUnknownRecord(value: unknown): value is UnknownRecord {
    return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function isLocalDataManifestEntry(value: unknown): value is LocalDataManifestEntry {
    if (typeof value === 'string') return true;
    return isUnknownRecord(value)
        && (value.path === undefined || typeof value.path === 'string')
        && (value.hash === undefined || typeof value.hash === 'string');
}

/**
 * 函数：readJSON
 * 输入：
 * - filePath: string
 * 输出：
 * - 返回值: Record<string, unknown> | unknown[]
 */
export function readJSON(filePath: string): unknown {
    process.stdout.write(`Reading ${filePath}`.padEnd(60, ' '));
    const stats = fs.statSync(filePath);
    const mtime = stats.mtime.toLocaleString('sv-SE', {hour12: false});
    console.log(`Last modified: ${mtime}`);
    const rawData = fs.readFileSync(filePath, 'utf-8');
    return JSON.parse(rawData);
}

/**
 * 功能：一次序列化 JSON，再原子替换目标并报告最终文件大小。
 * 输入：文件路径、可序列化数据和是否缩进；父目录由调用方准备。
 * 输出：无。
 * 边界与异常：无法序列化或写入时抛错，替换成功前保留旧文件。
 * 副作用：写入目标文件，并输出真实的文件大小。
 */
export function writeJSON(filePath: string, data: unknown, pretty = true): void {
    process.stdout.write(`Writing ${filePath}`.padEnd(60, ' '));
    const jsonData = JSON.stringify(data, null, pretty ? 2 : undefined);
    if (jsonData === undefined) throw new Error(`Cannot serialize JSON for ${filePath}`);
    writeFileAtomic(filePath, jsonData);
    const stats = fs.statSync(filePath);
    console.log(`File size: ${(stats.size / 1e6).toFixed(2)} MB`);
}

/**
 * 功能：完整写入同目录临时文件后原子替换目标。
 * 输入：文件路径与字符串或二进制内容；父目录由调用方准备。
 * 输出：无。
 * 边界与异常：写入或替换失败时保留旧目标，移除本次临时文件并抛出原错误。
 * 副作用：写入文件；独立临时名避免并行调用互相覆盖。
 */
export function writeFileAtomic(filePath: string, data: string | Uint8Array): void {
    const temporaryPath = `${filePath}.${randomUUID()}.tmp`;
    try {
        fs.writeFileSync(temporaryPath, data);
        fs.renameSync(temporaryPath, filePath);
    } finally {
        fs.rmSync(temporaryPath, { force: true });
    }
}

/**
 * 功能：读取并一次解压本地资源，按后缀解析旧 JSON 或 OSM 混合编码。
 * 输入：已经过清单路径校验的文件路径；输出：未知根对象，由正式 core 校验语义。
 * 副作用：读取磁盘并输出文件时间；文件、压缩或格式损坏直接抛错，不回退另一种格式。
 */
function readBrotli(filePath: string): unknown {
    process.stdout.write(`Reading ${filePath}`.padEnd(60, ' '));
    const stats = fs.statSync(filePath);
    const mtime = stats.mtime.toLocaleString('sv-SE', {hour12: false});
    console.log(`Last modified: ${mtime}`);
    const compressed = fs.readFileSync(filePath);
    const result = zlib.brotliDecompressSync(compressed);
    return decodePublishedData(result, filePath);
}

/**
 * 功能：创建读取本地发布数据的异步适配器，与浏览器共用版本资源路径契约。
 * 输入：发布目录；输出：按逻辑 JSON 文件名读取解压对象的函数。
 * 副作用：读取文件并缓存通过校验的清单。
 * 边界：清单缺失时保留旧文件回退；清单结构、路径或 hash 非法时立即抛错且不缓存。
 */
export function buildLocalBrotliFetch(baseDir = PUBLISHED_DIRECTORY): (url: string) => Promise<unknown> {
    let manifestCache: LocalDataManifestAssets | null = null;

    /**
     * 函数：loadLocalDataManifest
     * 输入：
     * - 无
     * 输出：
     * - 返回值: Record<string, string> | null
     */
    function loadLocalDataManifest(): LocalDataManifestAssets {
        if (manifestCache !== null) return manifestCache;

        const manifestPath = path.join(baseDir, DATA_MANIFEST_FILE_NAME);
        if (!fs.existsSync(manifestPath)) {
            manifestCache = {};
            return manifestCache;
        }

        const manifest = readJSON(manifestPath);
        if (!isUnknownRecord(manifest) || !isUnknownRecord(manifest.assets)) {
            throw new Error(`本地数据清单 ${manifestPath} 缺少合法的 assets 对象`);
        }
        const validatedAssets: LocalDataManifestAssets = {};
        for (const [logicalName, entry] of Object.entries(manifest.assets)) {
            if (!isLocalDataManifestEntry(entry)) {
                throw new Error(`本地数据清单 ${manifestPath} 的资源条目无效: ${logicalName}`);
            }
            const assetPath = typeof entry === 'string' ? entry : entry.path;
            if (assetPath !== undefined && !isVersionedDataAssetPath(
                logicalName, assetPath, typeof entry === 'string' ? undefined : entry.hash,
            )) {
                throw new Error(`本地数据清单 ${manifestPath} 的资源路径不符合发布格式: ${logicalName} -> ${assetPath}`);
            }
            validatedAssets[logicalName] = entry;
        }
        manifestCache = validatedAssets;
        return manifestCache;
    }

    /**
     * 函数：resolveLocalBrotliPath
     * 输入：
     * - url: string
     * 输出：
     * - 返回值: string
     */
    function resolveLocalBrotliPath(url: string): string {
        const manifest = loadLocalDataManifest();
        const entry = manifest?.[url];
        if (typeof entry === 'string' && entry) {
            return path.join(baseDir, entry.slice('data/'.length));
        }
        if (entry && typeof entry === 'object' && typeof entry.path === 'string') {
            return path.join(baseDir, entry.path.slice('data/'.length));
        }
        return path.join(baseDir, `${url}.br`);
    }

    /**
     * 函数：fetchFromLocalBrotli
     * 输入：
     * - url: string
     * 输出：
     * - 返回值: Promise<Record<string, unknown> | unknown[]>
     */
    return async function fetchFromLocalBrotli(url: string): Promise<unknown> {
        try {
            const filePath = resolveLocalBrotliPath(url);
            console.log('fetching', filePath);
            return readBrotli(filePath);
        } catch (err) {
            console.error('Error fetching JSON:', err);
            throw err;
        }
    };
}
