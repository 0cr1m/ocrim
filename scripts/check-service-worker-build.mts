import { resolveRepositoryPaths } from '../config/paths.mts';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import ts from 'typescript';
import { MAXIMUM_OFFLINE_FILE_BYTES, MAXIMUM_OFFLINE_TOTAL_BYTES, readPublishedDataManifest, resolveAppBasePath } from './build-contract.mts';

const projectRoot = path.resolve(import.meta.dirname, '..');
const distDirectory = resolveRepositoryPaths(projectRoot).web;
const maximumOfflineDataFileBytes = MAXIMUM_OFFLINE_FILE_BYTES;
const maximumOfflineDataTotalBytes = MAXIMUM_OFFLINE_TOTAL_BYTES;
const shellExtensions = new Set([
  '.css',
  '.html',
  '.ico',
  '.js',
  '.png',
  '.svg',
  '.wasm',
  '.txt',
  '.md',
]);

/**
 * 功能：在条件不成立时终止 Service Worker 产物验证。
 * 输入：待验证条件与错误文案。
 * 输出：无；条件成立后为 TypeScript 收窄类型。
 * 副作用：失败时抛出 Error。
 */
function assertCondition(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

/**
 * 功能：递归收集指定目录内的全部文件。
 * 输入：当前目录与相对路径前缀。
 * 输出：相对于 dist 的 POSIX 风格路径列表。
 * 副作用：读取文件系统；目录不存在时抛出异常。
 */
function collectFiles(directory: string, prefix = ''): string[] {
  return fs.readdirSync(directory, { withFileTypes: true })
    .flatMap((entry) => {
      const relativePath = prefix ? `${prefix}/${entry.name}` : entry.name;
      const absolutePath = path.join(directory, entry.name);
      if (entry.isDirectory()) return collectFiles(absolutePath, relativePath);
      if (entry.isFile()) return [relativePath];
      assertCondition(relativePath !== 'data' && !relativePath.startsWith('data/'),
        `发布数据必须是常规文件或目录: ${relativePath}`);
      return [];
    });
}

interface OfflineDataSummary {
  files: string[];
  bytes: number;
}

/**
 * 功能：验证数据清单、内容寻址文件、大小和 SHA-256 完全一致。
 * 输入：数据目录、产物文件列表，以及是否强制要求离线数据。
 * 输出：需要由 Service Worker 一并预缓存的数据文件和总字节数。
 * 副作用：读取并散列数据文件；缺失、越界或不一致时抛出异常。
 */
function verifyOfflineData(
  dataDirectory: string,
  distFiles: string[],
  requireOfflineData: boolean
): OfflineDataSummary {
  const candidates = distFiles.filter((file) => file === 'data' || file.startsWith('data/') || /\.(?:json|bin)\.br$/.test(file));
  const manifest = readPublishedDataManifest(dataDirectory);
  if (!manifest) {
    assertCondition(!requireOfflineData, '缺少正式发布所需的 data-manifest.json');
    assertCondition(candidates.length === 0, '存在发布数据文件但缺少 data-manifest.json');
    return { files: [], bytes: 0 };
  }

  const files = ['data/data-manifest.json', ...manifest.assets.map((asset) => asset.path)];
  candidates.forEach((file) => {
    assertCondition(files.includes(file), `构建产物中存在清单未引用的数据文件: ${file}`);
  });

  let compressedBytes = 0;
  manifest.assets.forEach((asset) => {
    const assetPath = path.join(distDirectory, asset.path);
    assertCondition(fs.lstatSync(assetPath, { throwIfNoEntry: false })?.isFile(),
      `数据清单引用的资源必须是常规文件: ${asset.path}`);
    const fileBuffer = fs.readFileSync(assetPath);
    assertCondition(fileBuffer.length === asset.size, `数据文件大小不一致: ${asset.path}`);
    assertCondition(fileBuffer.length <= maximumOfflineDataFileBytes, `单个离线数据文件超过 20 MiB 预算: ${asset.path}`);
    const digest = crypto.createHash('sha256').update(fileBuffer).digest('hex');
    assertCondition(digest.startsWith(asset.hash), `数据文件 SHA-256 不一致: ${asset.path}`);
    compressedBytes += fileBuffer.length;
  });

  assertCondition(
    compressedBytes <= maximumOfflineDataTotalBytes,
    '离线压缩数据总量超过 24 MiB 预算'
  );

  return {
    files,
    bytes: compressedBytes + manifest.manifestBytes.length,
  };
}

/**
 * 功能：从生成的 SW 源码读取 Workbox 预缓存条目的完整 URL。
 * 输入：Service Worker 源码；输出：同时具有 url 与 revision 字段的静态条目 URL 集合。
 * 副作用：无，不执行 SW；解析字符串转义，避免根路径与子路径的后缀混淆。
 */
function collectPrecacheUrls(serviceWorker: string): Set<string> {
  const sourceFile = ts.createSourceFile('service-worker.js', serviceWorker, ts.ScriptTarget.ESNext, true, ts.ScriptKind.JS);
  const urls = new Set<string>();
  /** 遍历静态对象条目；只接受 Workbox 生成器保留的 url/revision 属性契约。 */
  const visit = (node: ts.Node): void => {
    if (ts.isObjectLiteralExpression(node)) {
      const properties = node.properties.filter(ts.isPropertyAssignment);
      const url = properties.find((property) => property.name.getText(sourceFile) === 'url');
      const revision = properties.find((property) => property.name.getText(sourceFile) === 'revision');
      if (url && revision && ts.isStringLiteral(url.initializer)) urls.add(url.initializer.text);
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return urls;
}

/**
 * 功能：验证 Service Worker 预缓存了应用壳和完整的版本化数据集。
 * 输入：Service Worker 文件路径、dist 文件列表与已校验的离线数据摘要。
 * 输出：应用壳总字节数。
 * 副作用：读取构建文件；缓存边界不符合要求时抛出异常。
 */
function verifyServiceWorker(
  serviceWorkerPath: string,
  distFiles: string[],
  offlineData: OfflineDataSummary,
  appBasePath: string
): { shellBytes: number } {
  const serviceWorker = fs.readFileSync(serviceWorkerPath, 'utf8');
  const precacheUrls = collectPrecacheUrls(serviceWorker);
  offlineData.files.forEach((file) => {
    assertCondition(
      precacheUrls.has(`${appBasePath}${file}`),
      `Service Worker 缺少离线数据资源: ${file}`
    );
  });

  const shellFiles = distFiles.filter((file) => (
    file !== 'service-worker.js'
    && !file.endsWith('.map')
    && shellExtensions.has(path.extname(file))
  ));
  shellFiles.forEach((file) => {
    assertCondition(
      precacheUrls.has(`${appBasePath}${file}`),
      `Service Worker 缺少应用壳资源: ${file}`
    );
  });

  const shellBytes = shellFiles.reduce((total, file) => (
    total + fs.statSync(path.join(distDirectory, file)).size
  ), 0);
  return { shellBytes };
}

/**
 * 功能：执行完整 Service Worker 构建产物验证。
 * 输入：无，读取 build/web 与 APP_BASE_PATH。
 * 输出：无。
 * 副作用：读取构建产物并输出验证摘要；失败时抛出异常。
 */
function main(): void {
  assertCondition(fs.existsSync(distDirectory), 'build/web 不存在，请先执行生产构建');
  const indexPath = path.join(distDirectory, 'index.html');
  const manifestPath = path.join(distDirectory, 'manifest.webmanifest');
  const dataDirectory = path.join(distDirectory, 'data');
  const serviceWorkerPath = path.join(distDirectory, 'service-worker.js');
  [indexPath, serviceWorkerPath].forEach((filePath) => {
    assertCondition(fs.existsSync(filePath), `缺少 Service Worker 构建产物: ${filePath}`);
  });
  assertCondition(!fs.existsSync(manifestPath), '构建产物不应包含 Web App Manifest');

  const indexHtml = fs.readFileSync(indexPath, 'utf8');
  const appBasePath = resolveAppBasePath();
  assertCondition(!indexHtml.includes('rel="manifest"'), 'index.html 不应引用 Web App Manifest');
  assertCondition(!indexHtml.includes('mobile-web-app-capable'), 'index.html 不应声明可安装 Web App');
  assertCondition(!indexHtml.includes('apple-touch-icon'), 'index.html 不应声明主屏幕安装图标');
  assertCondition(indexHtml.includes('name="theme-color"'), 'index.html 缺少 theme-color');

  const distFiles = collectFiles(distDirectory);
  const offlineData = verifyOfflineData(
    dataDirectory,
    distFiles,
    process.env.SW_REQUIRE_OFFLINE_DATA === '1'
  );
  const { shellBytes } = verifyServiceWorker(
    serviceWorkerPath,
    distFiles,
    offlineData,
    appBasePath
  );
  console.log(
    `Service Worker build verified: ${distFiles.length} files, `
    + `${(shellBytes / 1024).toFixed(1)} KiB app shell, `
    + `${offlineData.files.length} offline data files (${(offlineData.bytes / 1024 / 1024).toFixed(1)} MiB).`
  );
}

main();
