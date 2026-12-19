import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { brotliDecompressSync } from 'node:zlib';
import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from 'node:http';
import puppeteer, {
  type Browser,
  type HTTPRequest,
  type HTTPResponse,
  type Page,
} from 'puppeteer';
import { DATA_MANIFEST_VERSION_STORAGE_KEY } from '../../src/platform/service-worker/updateDetection.ts';
import { pickMetadataDate } from '../../src/data/loadingDates.ts';
import { getLocalTodayIsoDate, resolveDefaultTrainDate } from '../../src/features/layer-controls/dateCalendar.ts';
import { TRAIN_SERVICE_FILTER_OPTIONS } from '../../src/presentation/trainService.ts';
import {
  isTrainActiveOnDate,
  isVersionedDataAssetPath,
  prepareTrainServiceCalendar,
} from '../../core/codecs.ts';

const projectRoot = path.resolve(import.meta.dirname, '../..');
const distDirectory = path.join(projectRoot, 'build/web');
const appBasePath = '/ci-subpath/';
const browserTimeoutMilliseconds = 30_000;

const contentTypes: Readonly<Record<string, string>> = Object.freeze({
  '.br': 'application/octet-stream',
  '.css': 'text/css; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.ico': 'image/x-icon',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.wasm': 'application/wasm',
});

interface StaticServer {
  server: Server;
  origin: string;
  pageUrl: string;
  rejectUpdateAsset: (assetPath: string) => void;
  publishCodeUpdate: () => void;
}

interface TrainQuery {
  id: string;
  name: string;
  origin: string;
  destination: string;
  hasReference?: boolean;
}

/**
 * 功能：选择数据集内有路径的真实车次，用于浏览器业务断言。
 * 输入：已验证的离线数据路径。输出：车次 ID 和起终点名称。
 * 副作用：读取并解压列车文件；没有可查询车次时抛出断言。
 */
function readTrainQuery(dataPaths: string[], preferReference = false, targetDate?: string): TrainQuery {
  const trainPath = dataPaths.find((file) => /^data\/trains\./.test(file));
  assert.ok(trainPath, '缺少列车数据资源');
  const value: unknown = JSON.parse(brotliDecompressSync(
    fs.readFileSync(path.join(distDirectory, trainPath)),
  ).toString());
  assert.ok(isRecord(value));
  const serviceCalendar = prepareTrainServiceCalendar(value);
  const publishDate = pickMetadataDate(value, ['dataFetchDate']) || serviceCalendar?.defaultDate || null;
  const resolvedDefaultDate = serviceCalendar
    ? resolveDefaultTrainDate({
      today: getLocalTodayIsoDate(),
      publishDate,
      availableDates: serviceCalendar.dates,
      fallbackDate: serviceCalendar.defaultDate,
    })
    : null;
  const selectedDate = targetDate ?? resolvedDefaultDate ?? serviceCalendar?.defaultDate;
  const selectedDateIndex = serviceCalendar && selectedDate
    ? serviceCalendar.dateIndexByDate.get(selectedDate) ?? -1
    : -1;
  let fallback: TrainQuery | undefined;
  for (const train of Object.values(value)) {
    if (!isRecord(train) || typeof train.id !== 'string' || typeof train.name !== 'string'
      || !Array.isArray(train.stops) || train.stops.length < 2 || !isRecord(train.route)
      || !Array.isArray(train.route.paths) || train.route.paths.length === 0) continue;
    if (serviceCalendar && selectedDateIndex >= 0 && !isTrainActiveOnDate(train.serviceDays, serviceCalendar, selectedDateIndex)) {
      continue;
    }
    const first = train.stops[0];
    const last = train.stops.at(-1);
    if (isRecord(first) && typeof first.station === 'string'
      && isRecord(last) && typeof last.station === 'string') {
      const reference = train.__temporaryRailgoGeometry;
      const query = { id: train.id, name: train.name, origin: first.station, destination: last.station,
        hasReference: isRecord(reference) && reference.projection === 'EPSG:3857'
          && Array.isArray(reference.coordinates) && reference.coordinates.length >= 2 };
      if (!preferReference || query.hasReference) return query;
      fallback ??= query;
    }
  }
  if (fallback) return fallback;
  throw new Error('离线业务测试需要至少一趟有路径和两个停站的车次');
}

/**
 * 功能：读取多日数据集中用于验证日期切换的目标日期及当日特有车次。
 * 输入：离线数据路径。输出：默认日期、备选日期和备选日新增车次；单日数据集返回 null。
 */
function readAlternateDateFixture(dataPaths: string[]): {
  defaultDate: string;
  alternateDate: string;
  trainOnlyOnAlternateDate: TrainQuery | null;
  trainOnlyOnDefaultDate: TrainQuery | null;
} | null {
  const trainPath = dataPaths.find((file) => /^data\/trains\./.test(file));
  if (!trainPath) return null;
  const value: unknown = JSON.parse(brotliDecompressSync(
    fs.readFileSync(path.join(distDirectory, trainPath)),
  ).toString());
  if (!isRecord(value)) return null;
  const serviceCalendar = prepareTrainServiceCalendar(value);
  if (!serviceCalendar || serviceCalendar.dates.length < 2) return null;
  const publishDate = pickMetadataDate(value, ['dataFetchDate']) || serviceCalendar.defaultDate;
  const defaultDate = resolveDefaultTrainDate({
    today: getLocalTodayIsoDate(),
    publishDate,
    availableDates: serviceCalendar.dates,
    fallbackDate: serviceCalendar.defaultDate,
  }) ?? serviceCalendar.defaultDate;
  const defaultIndex = serviceCalendar.dateIndexByDate.get(defaultDate);
  const alternateDate = serviceCalendar.dates.find((date) => date !== defaultDate);
  if (defaultIndex === undefined || !alternateDate) return null;
  const alternateIndex = serviceCalendar.dateIndexByDate.get(alternateDate)!;

  let trainOnlyOnAlternateDate: TrainQuery | null = null;
  let trainOnlyOnDefaultDate: TrainQuery | null = null;
  for (const train of Object.values(value)) {
    if (!isRecord(train) || typeof train.id !== 'string' || typeof train.name !== 'string'
      || !Array.isArray(train.stops) || train.stops.length < 2 || !isRecord(train.route)
      || !Array.isArray(train.route.paths) || train.route.paths.length === 0) continue;
    const activeOnDefault = isTrainActiveOnDate(train.serviceDays, serviceCalendar, defaultIndex);
    const activeOnAlternate = isTrainActiveOnDate(train.serviceDays, serviceCalendar, alternateIndex);
    const first = train.stops[0];
    const last = train.stops.at(-1);
    if (!isRecord(first) || typeof first.station !== 'string'
      || !isRecord(last) || typeof last.station !== 'string') continue;
    const query: TrainQuery = {
      id: train.id,
      name: train.name,
      origin: first.station,
      destination: last.station,
    };
    if (!activeOnDefault && activeOnAlternate && !trainOnlyOnAlternateDate) {
      trainOnlyOnAlternateDate = query;
    } else if (activeOnDefault && !activeOnAlternate && !trainOnlyOnDefaultDate) {
      trainOnlyOnDefaultDate = query;
    }
    if (trainOnlyOnAlternateDate && trainOnlyOnDefaultDate) break;
  }
  return { defaultDate, alternateDate, trainOnlyOnAlternateDate, trainOnlyOnDefaultDate };
}

interface ServiceWorkerState {
  scope: string;
  activeState: string | null;
}

interface CacheSnapshot {
  cacheNames: string[];
  requestUrls: string[];
}

interface OfflineFetchResult {
  path: string;
  status: number;
}

/**
 * 功能：判断未知值是否为非数组对象。
 * 输入：任意待检查值。
 * 输出：普通对象类型判断结果。
 * 副作用：无。
 */
function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * 功能：读取构建数据清单并返回冷启动必须命中的三个资源路径。
 * 输入：无，固定读取 dist/data/data-manifest.json。
 * 输出：清单路径和两份内容寻址 Brotli 数据路径。
 * 副作用：读取文件系统；产物缺失或清单不合法时抛出断言错误。
 */
function readOfflineDataPaths(): string[] {
  const manifestPath = path.join(distDirectory, 'data', 'data-manifest.json');
  assert.ok(
    fs.existsSync(manifestPath),
    '缺少 dist/data/data-manifest.json，请先构建 Service Worker 产物'
  );
  const manifestValue: unknown = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  assert.ok(isRecord(manifestValue), 'data-manifest.json 必须是对象');
  const assetsValue = manifestValue.assets;
  assert.ok(isRecord(assetsValue), 'data-manifest.json 缺少 assets 对象');

  const expectedLogicalNames = ['OSM.json', 'trains.json'];
  assert.deepEqual(
    Object.keys(assetsValue).sort(),
    [...expectedLogicalNames].sort(),
    'E2E fixture 必须恰好包含 OSM.json 与 trains.json'
  );
  const compressedDataPaths = expectedLogicalNames.map((logicalName) => {
    const entry = assetsValue[logicalName];
    assert.ok(isRecord(entry), `数据清单条目必须是对象: ${logicalName}`);
    const assetPath = entry.path;
    assert.ok(typeof entry.hash === 'string', `数据清单条目缺少 hash: ${logicalName}`);
    assert.ok(
      isVersionedDataAssetPath(logicalName, assetPath, entry.hash),
      `数据路径、逻辑文件名或 hash 不符合发布格式: ${logicalName}`
    );
    return assetPath;
  });

  return ['data/data-manifest.json', ...compressedDataPaths];
}

/**
 * 功能：把 HTTP 状态和纯文本错误返回给浏览器。
 * 输入：响应对象、状态码和响应文本。
 * 输出：无。
 * 副作用：结束 HTTP 响应。
 */
function sendTextResponse(response: ServerResponse, statusCode: number, message: string): void {
  const body = Buffer.from(message);
  response.writeHead(statusCode, {
    'cache-control': 'no-store',
    'content-length': body.length,
    'content-type': 'text/plain; charset=utf-8',
  });
  response.end(body);
}

/**
 * 功能：在指定 Pages 子路径下提供 dist 中的静态文件。
 * 输入：Node HTTP 请求、响应与固定应用基址。
 * 输出：无。
 * 副作用：同步读取构建文件并写入 HTTP 响应；拒绝跨目录访问。
 */
function serveDistRequest(
  request: IncomingMessage,
  response: ServerResponse,
  basePath: string,
  rejectedUpdateAsset: string | null,
  codeRevision: number,
): void {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    sendTextResponse(response, 405, 'Method Not Allowed');
    return;
  }

  const requestUrl = new URL(request.url || '/', 'http://127.0.0.1');
  if (requestUrl.pathname === basePath.slice(0, -1)) {
    response.writeHead(308, { location: basePath });
    response.end();
    return;
  }
  if (!requestUrl.pathname.startsWith(basePath)) {
    sendTextResponse(response, 404, 'Not Found');
    return;
  }

  let relativePath: string;
  try {
    relativePath = decodeURIComponent(requestUrl.pathname.slice(basePath.length));
  } catch (_error) {
    sendTextResponse(response, 400, 'Bad Request');
    return;
  }
  const filePath = path.resolve(distDirectory, relativePath || 'index.html');
  const distPrefix = `${distDirectory}${path.sep}`;
  if (!filePath.startsWith(distPrefix) || !fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
    sendTextResponse(response, 404, 'Not Found');
    return;
  }

  let body = fs.readFileSync(filePath);
  if (codeRevision > 0 && path.basename(filePath) === 'service-worker.js') {
    body = Buffer.from(`${body.toString()}\n/* test code revision ${codeRevision} */`);
  }
  if (rejectedUpdateAsset && path.basename(filePath) === 'service-worker.js') {
    const original = body.toString();
    const brokenPath = `${basePath}data/missing-update.ffffffffffff.json.br`;
    assert.ok(original.includes(`${basePath}${rejectedUpdateAsset}`));
    body = Buffer.from(original.replace(`${basePath}${rejectedUpdateAsset}`, brokenPath));
  }
  const extension = path.extname(filePath).toLowerCase();
  response.writeHead(200, {
    'cache-control': 'no-store',
    'content-length': body.length,
    'content-type': contentTypes[extension] || 'application/octet-stream',
    ...(path.basename(filePath) === 'service-worker.js'
      ? { 'service-worker-allowed': basePath }
      : {}),
  });
  response.end(request.method === 'HEAD' ? undefined : body);
}

/**
 * 功能：启动仅绑定本机回环地址的进程内 dist 静态服务器。
 * 输入：Service Worker 部署基址。
 * 输出：服务器实例、源地址和应用入口 URL。
 * 副作用：监听一个随机本机 TCP 端口。
 */
async function startStaticServer(basePath: string): Promise<StaticServer> {
  let rejectedUpdateAsset: string | null = null;
  let codeRevision = 0;
  const server = createServer((request, response) => {
    try {
      serveDistRequest(request, response, basePath, rejectedUpdateAsset, codeRevision);
    } catch (_error) {
      if (!response.headersSent) {
        sendTextResponse(response, 500, 'Internal Server Error');
      } else {
        response.destroy();
      }
    }
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject);
      resolve();
    });
  });
  const address = server.address();
  assert.ok(address && typeof address !== 'string', '无法读取静态服务器监听地址');
  const origin = `http://127.0.0.1:${address.port}`;
  return {
    server,
    origin,
    pageUrl: `${origin}${basePath}`,
    rejectUpdateAsset: (assetPath: string) => { rejectedUpdateAsset = assetPath; },
    publishCodeUpdate: () => { codeRevision += 1; },
  };
}

/**
 * 功能：停止进程内静态服务器。
 * 输入：待停止的 Server。
 * 输出：服务器完成关闭时兑现的 Promise。
 * 副作用：关闭 TCP 监听器与空闲连接。
 */
async function closeStaticServer(server: Server): Promise<void> {
  if (!server.listening) return;
  await new Promise<void>((resolve, reject) => {
    server.close((error) => {
      if (error) reject(error);
      else resolve();
    });
  });
}

/**
 * 功能：解析 Puppeteer 可使用的本地 Chrome/Chromium 可执行文件。
 * 输入：PUPPETEER_EXECUTABLE_PATH、Puppeteer 缓存和常见系统安装路径。
 * 输出：首个确实存在的浏览器路径。
 * 副作用：检查文件系统；没有浏览器时抛出带 CI 配置提示的错误。
 */
async function resolveBrowserExecutable(): Promise<string> {
  let bundledExecutable: string | undefined;
  try {
    bundledExecutable = await puppeteer.executablePath();
  } catch (_error) {
    bundledExecutable = undefined;
  }
  const candidates = [
    process.env.PUPPETEER_EXECUTABLE_PATH,
    bundledExecutable,
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  ].filter((candidate): candidate is string => Boolean(candidate));
  const executable = candidates.find((candidate) => fs.existsSync(candidate));
  if (!executable) {
    throw new Error(
      '找不到 Puppeteer 浏览器。CI 使用 PUPPETEER_SKIP_DOWNLOAD=1 时，'
      + '请通过 PUPPETEER_EXECUTABLE_PATH 指向 Runner 的 Chrome。'
    );
  }
  return executable;
}

/** 功能：启动隔离浏览器；输入为本机/CI环境，输出Browser，副作用为启动Chrome进程。 */
async function launchTestBrowser(): Promise<Browser> {
  return puppeteer.launch({
    executablePath: await resolveBrowserExecutable(),
    headless: true,
    args: [
      '--disable-background-networking',
      '--disable-component-update',
      '--disable-default-apps',
      '--no-first-run',
      ...(process.env.CI ? ['--no-sandbox', '--disable-setuid-sandbox'] : []),
    ],
  });
}

/**
 * 功能：阻止测试页面访问静态服务器以外的网络地址。
 * 输入：Puppeteer Page 与允许访问的本地 origin。
 * 输出：被阻止的外部请求 URL 列表，供测试摘要使用。
 * 副作用：启用请求拦截并中止所有非本地 HTTP 请求。
 */
async function blockExternalRequests(page: Page, allowedOrigin: string): Promise<string[]> {
  const blockedRequests: string[] = [];
  await page.setRequestInterception(true);

  /**
   * 功能：放行本地/data/blob 请求，中止其他地址。
   * 副作用：完成 Puppeteer 请求拦截决策并记录外部 URL。
   */
  const handleRequest = (request: HTTPRequest): void => {
    const requestUrl = new URL(request.url());
    const isLocalRequest = requestUrl.origin === allowedOrigin
      || requestUrl.protocol === 'data:'
      || requestUrl.protocol === 'blob:';
    if (isLocalRequest) {
      void request.continue().catch(() => undefined);
      return;
    }
    blockedRequests.push(request.url());
    void request.abort('blockedbyclient').catch(() => undefined);
  };

  page.on('request', handleRequest);
  return blockedRequests;
}

/**
 * 功能：等待首次访问注册的 Service Worker 完成激活。
 * 输入：当前 Service Worker 页面。
 * 输出：激活 worker 的 scope 与状态。
 * 副作用：轮询浏览器 Service Worker 注册表。
 */
async function waitForActiveServiceWorker(page: Page): Promise<ServiceWorkerState> {
  await page.waitForFunction(
    async () => {
      const registrations = await navigator.serviceWorker.getRegistrations();
      return registrations.some((registration) => registration.active?.state === 'activated');
    },
    { timeout: browserTimeoutMilliseconds }
  );
  return page.evaluate(async () => {
    const registration = await navigator.serviceWorker.ready;
    return {
      scope: registration.scope,
      activeState: registration.active?.state || null,
    };
  });
}

/**
 * 功能：伪造上一版数据 manifest，并验证刷新后加载遮罩会保留数据更新提示。
 * 输入：已经在线加载且完成 Service Worker 激活的页面。
 * 输出：验证完成时兑现的 Promise。
 * 副作用：写入测试页面 localStorage、刷新页面并点击“继续使用”。
 */
async function verifyDataUpdateLoadingPrompt(page: Page): Promise<void> {
  await page.evaluate((storageKey) => {
    localStorage.setItem(storageKey, JSON.stringify({
      'OSM.json': 'previous-osm-version',
      'trains.json': 'previous-trains-version',
    }));
  }, DATA_MANIFEST_VERSION_STORAGE_KEY);

  await page.reload({
    waitUntil: 'load',
    timeout: browserTimeoutMilliseconds,
  });
  await page.waitForSelector('.global-loading-card.is-update', {
    visible: true,
    timeout: browserTimeoutMilliseconds,
  });

  const updatePrompt = await page.$eval('.global-loading-card.is-update', (element) => ({
    title: element.querySelector('.global-loading-title')?.textContent || '',
    details: Array.from(element.querySelectorAll('.global-loading-detail'))
      .map((detail) => detail.textContent || ''),
    actionLabel: element.querySelector('.global-loading-action')?.textContent || '',
  }));
  assert.equal(updatePrompt.title.trim(), '发现版本更新');
  assert.ok(
    updatePrompt.details.some((detail) => detail.includes('线路数据、车次数据已更新')),
    '加载遮罩没有提示线路和车次数据更新'
  );
  assert.equal(updatePrompt.actionLabel.trim(), '继续使用');
  assert.equal(await page.$('.global-loading-card.is-update .global-loading-footer'), null,
    '数据更新提示不应重复显示声明或来源与许可入口');

  await page.click('.global-loading-action');
  await page.waitForSelector('.global-loading-overlay', {
    hidden: true,
    timeout: browserTimeoutMilliseconds,
  });
}

/** 完整激活替换 worker 并刷新，确认更新提示和刷新后的启动均不重复显示声明。 */
async function verifyCodeUpdateLoadingPrompt(page: Page, server: StaticServer): Promise<void> {
  await page.evaluate(async () => { await (await navigator.serviceWorker.ready).update(); });
  server.publishCodeUpdate();
  await page.evaluate(async () => { await (await navigator.serviceWorker.ready).update(); });
  await page.waitForSelector('.global-loading-card.is-update', { visible: true });
  assert.equal(await page.$eval('.global-loading-action', element => element.textContent?.trim()), '立即更新');
  const detailLines = await page.$eval('.global-loading-detail', element => (element as HTMLElement).innerText.trim().split('\n'));
  assert.equal(detailLines.length, 2, '更新说明应按句意固定显示为两行');
  assert.match(detailLines[0]!, /更新，$/);
  assert.match(detailLines[1]!, /^刷新/);
  assert.equal(await page.$('.global-loading-footer'), null);
  await page.evaluateOnNewDocument(() => {
    sessionStorage.removeItem('ocrim-test:update-reload-footer');
    new MutationObserver(records => {
      if (records.some(record => [...record.addedNodes].some(node => node instanceof Element
        && (node.matches('.global-loading-footer') || node.querySelector('.global-loading-footer'))))) {
        sessionStorage.setItem('ocrim-test:update-reload-footer', 'visible');
      }
    }).observe(document, { childList: true, subtree: true });
  });
  await Promise.all([
    page.waitForNavigation({ waitUntil: 'load', timeout: browserTimeoutMilliseconds }),
    page.click('.global-loading-action'),
  ]);
  await waitForApplicationReady(page);
  assert.equal(await page.evaluate(() => sessionStorage.getItem('ocrim-test:update-reload-footer')), null,
    '代码更新刷新后的启动再次显示了来源声明');
}

/**
 * 功能：读取当前源下全部 CacheStorage 请求 URL。
 * 输入：当前 Service Worker 页面。
 * 输出：缓存名称与去重排序后的请求 URL。
 * 副作用：读取浏览器 CacheStorage，不修改缓存。
 */
async function readCacheSnapshot(page: Page): Promise<CacheSnapshot> {
  return page.evaluate(async () => {
    const cacheNames = await caches.keys();
    const requestUrls: string[] = [];
    for (const cacheName of cacheNames) {
      const cache = await caches.open(cacheName);
      const requests = await cache.keys();
      requestUrls.push(...requests.map((request) => request.url));
    }
    return {
      cacheNames,
      requestUrls: [...new Set(requestUrls)].sort(),
    };
  });
}

/**
 * 功能：在已离线且受 Service Worker 控制的页面中重新请求完整数据集。
 * 输入：页面与相对于 APP_BASE_PATH 的三个数据路径。
 * 输出：每个 fetch 的最终 URL pathname 和 HTTP 状态。
 * 副作用：在页面内发起 fetch 并完整读取响应体。
 */
async function fetchOfflineData(page: Page, dataPaths: string[]): Promise<OfflineFetchResult[]> {
  return page.evaluate(async (pathsToFetch) => Promise.all(pathsToFetch.map(async (dataPath) => {
    const response = await fetch(dataPath, { cache: 'no-store' });
    await response.arrayBuffer();
    return {
      path: new URL(response.url).pathname,
      status: response.status,
    };
  })), dataPaths);
}

/**
 * 功能：等待真实地图初始化，而非仅检查静态 HTML 根节点。
 * 输入：页面。输出：无。
 * 副作用：等待绘制；出现加载错误或没有地图 canvas 时测试失败。
 */
async function waitForApplicationReady(page: Page): Promise<void> {
  await page.waitForFunction(() => (
    document.querySelector('.global-loading-card.is-error') !== null
    || (document.querySelector('.global-loading-overlay') === null
      && document.querySelector('#map canvas') !== null)
  ), { timeout: browserTimeoutMilliseconds });
  const error = await page.$eval('#app', (element) => (
    element.querySelector('.global-loading-card.is-error')?.textContent || null
  ));
  assert.equal(error, null, `应用初始化失败: ${error}`);
  await page.waitForFunction(() => !document.querySelector('.train-loading-notice'), { timeout: browserTimeoutMilliseconds });
}

/** 来源入口、地图署名和法律说明在桌面、移动及离线页面均应可访问。 */
async function verifyDataSourcesPanel(page: Page): Promise<void> {
  const manifest = JSON.parse(fs.readFileSync(path.join(distDirectory, 'data/data-manifest.json'), 'utf8')) as {
    assets: Record<string, { metadata?: { fixture?: boolean } }>;
  };
  const syntheticOsm = manifest.assets['OSM.json']?.metadata?.fixture === true;
  const syntheticTrains = manifest.assets['trains.json']?.metadata?.fixture === true;
  const toggleSelector = '#map-container .ol-attribution button';
  await page.waitForSelector('#map-container .ol-attribution.ol-collapsed button', { visible: true });
  assert.equal(await page.$eval(toggleSelector, element => element.textContent), 'i');
  assert.equal(await page.$eval(toggleSelector, element => element.getAttribute('aria-expanded')), 'false');
  assert.equal(await page.$eval('.data-sources-trigger', element => getComputedStyle(element).display), 'none');
  await page.click(toggleSelector);
  await page.waitForSelector('#map-container .ol-attribution:not(.ol-collapsed)', { visible: true });
  const attribution = await page.$eval('#map-container .ol-attribution', element => ({
    text: element.textContent || '',
    carto: element.querySelector('a[href="https://carto.com/attribution/"]')?.textContent,
    canCollapse: Boolean(element.querySelector('button') && !element.classList.contains('ol-uncollapsible')),
  }));
  assert.match(attribution.text, /OpenStreetMap contributors/);
  assert.equal(attribution.carto, 'CARTO');
  assert.equal(attribution.canCollapse, true);
  assert.equal(await page.$eval(toggleSelector, element => element.getAttribute('aria-expanded')), 'true');
  const creditRow = await page.$eval('.data-sources-trigger', element => {
    const about = element.getBoundingClientRect();
    const attribution = element.closest('.ol-attribution')!;
    const carto = attribution.querySelector('a[href="https://carto.com/attribution/"]')!.getBoundingClientRect();
    return {
      label: element.textContent?.trim() || '',
      hasExternalSourceLink: Boolean(attribution.querySelector('.attribution-github-link')),
      inOrder: about.left >= carto.right,
      sameRow: about.top <= carto.bottom && about.bottom >= carto.top,
    };
  });
  assert.equal(creditRow.label, '关于OCRIM', '右下角入口文案应为关于OCRIM');
  assert.equal(creditRow.hasExternalSourceLink, false, '源码链接应收纳到关于OCRIM弹窗内');
  assert.equal(creditRow.inOrder && creditRow.sameRow, true, 'CARTO 与关于OCRIM应按顺序同行');
  assert.equal(await page.$eval('.data-sources-trigger', element => {
    const bounds = element.getBoundingClientRect();
    return document.elementFromPoint(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2) === element;
  }), true, '来源入口被地图或浮动面板遮住');

  await page.click('.data-sources-trigger');
  await page.waitForSelector('#data-sources-dialog[open]', { visible: true });
  await page.waitForSelector('#map-container .ol-attribution', { hidden: true });
  if (!syntheticTrains) {
    await page.waitForFunction(() => {
      const logo = document.querySelector<HTMLImageElement>('#data-sources-dialog img');
      return Boolean(logo?.complete && logo.naturalWidth > 0);
    });
  }
  const sources = await page.$eval('#data-sources-dialog', element => ({
    text: element.textContent || '',
    hasSourceCodeLink: Boolean(element.querySelector('a[href="https://github.com/0cr1m/ocrim"]')),
    logo: element.querySelector('img')?.getAttribute('src'),
    legalLinks: [...element.querySelectorAll<HTMLAnchorElement>('a')]
      .filter(link => /(?:LICENSE|THIRD_PARTY_NOTICES)\.txt$/.test(link.pathname))
      .map(link => link.pathname),
  }));
  assert.equal(sources.hasSourceCodeLink, true, '关于OCRIM弹窗应包含项目源码链接');
  const trainLabels = ['RailGo', '交通部TDX平臺', 'TRA', 'THSR'];
  for (const label of ['关于OCRIM', '交互式铁路地图', 'MIT', 'CARTO', '定位', '缓存',
    syntheticOsm ? '合成演示数据' : 'ODbL',
    ...(syntheticTrains ? ['合成演示时刻表'] : trainLabels)]) {
    assert.ok(sources.text.includes(label), `关于面板缺少 ${label}`);
  }
  if (syntheticOsm) assert.doesNotMatch(sources.text, /ODbL|Geofabrik/);
  if (syntheticTrains) {
    for (const label of trainLabels) assert.equal(sources.text.includes(label), false, label);
  }
  assert.equal(sources.logo, syntheticTrains ? undefined : `${appBasePath}img/tdxlogo.png`);
  assert.deepEqual(sources.legalLinks.sort(), [`${appBasePath}LICENSE.txt`, `${appBasePath}THIRD_PARTY_NOTICES.txt`]);
  const legalResponses = await page.evaluate(async paths => Promise.all(paths.map(async pathname => {
    const response = await fetch(pathname);
    return { pathname, status: response.status, text: await response.text() };
  })), sources.legalLinks);
  for (const response of legalResponses) {
    assert.equal(response.status, 200, `法律说明在当前网络状态不可访问: ${response.pathname}`);
    assert.ok(response.text.length > 100);
  }
  await page.keyboard.press('Escape');
  assert.equal(await page.$('#data-sources-dialog[open]'), null);
  assert.equal(await page.evaluate(() => document.activeElement?.classList.contains('data-sources-trigger')), true);
  await page.click(toggleSelector);
  await page.waitForSelector('#map-container .ol-attribution.ol-collapsed');
  assert.equal(await page.$eval('.data-sources-trigger', element => getComputedStyle(element).display), 'none');
}

/** 搜索面板底部的列车统计页签可在窄屏和离线页面访问，并适配单列紧凑布局展示统计结果。 */
async function verifyTrainStatisticsPanel(page: Page): Promise<void> {
  assert.equal(await page.$('.train-statistics-trigger'), null, '右下角来源栏不再放置列车统计入口');
  await page.click('.search-input-trigger');
  await page.waitForSelector('.search-expanded-panel', { visible: true });
  const statsButtonSelector = '.sidebar-btn[title="列车统计"]';
  await page.waitForSelector(`${statsButtonSelector}:not(:disabled)`, { visible: true });
  assert.equal(await page.$eval('.search-sidebar', (sidebar) => {
    const buttons = [...sidebar.querySelectorAll<HTMLButtonElement>('.sidebar-btn')];
    const last = buttons.at(-1);
    const bounds = last?.getBoundingClientRect();
    return Boolean(
      last?.title === '列车统计'
      && bounds
      && bounds.left >= 0 && bounds.right <= innerWidth && bounds.top >= 0 && bounds.bottom <= innerHeight
      && last.contains(document.elementFromPoint(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2))
    );
  }), true, '列车统计入口应位于查询侧边栏最下方且未被裁切或遮挡');

  await page.click(statsButtonSelector);
  await page.waitForSelector('.statistics-tab .statistics-overview', { visible: true });
  const content = await page.$eval('.search-expanded-panel', (panel) => {
    const scrollContainer = panel.querySelector<HTMLElement>('.search-content')!;
    return {
      totals: [...panel.querySelectorAll('.statistics-overview dd')].map(node => Number(node.textContent?.replaceAll(',', ''))),
      metrics: [...panel.querySelectorAll('.statistics-metric summary')].map(node => node.textContent),
      stationRows: panel.querySelectorAll('.statistics-stations .statistics-ranking-list li').length,
      networkRows: panel.querySelectorAll('.statistics-network').length,
      classificationsVisible: [...panel.querySelectorAll('.statistics-network')].every(node => node.getBoundingClientRect().height > 0)
        && panel.querySelector('.statistics-types')?.closest('details') === null,
      classificationCodes: [
        [...panel.querySelectorAll('.statistics-network')].map(node => node.getAttribute('data-network')),
        ...[...panel.querySelectorAll('.statistics-counts')].map(row => [...row.children].map(node => node.getAttribute('data-service-code'))),
      ],
      allCollapsed: [...panel.querySelectorAll('details')].every(node => !node.open),
      panelOverflow: panel.scrollWidth > panel.clientWidth,
      contentOverflow: scrollContainer.scrollWidth > scrollContainer.clientWidth,
    };
  });
  assert.ok(content.totals[0]! > 0 && content.totals[1]! > 0 && content.totals[1]! <= content.totals[0]!);
  assert.ok(content.totals[2]! > 0);
  assert.deepEqual(content.metrics, ['停站数量', '换向次数', '运行时间', '运行里程', '平均速度', '区间速度']);
  assert.equal(content.stationRows, Math.min(10, content.totals[2]!));
  assert.ok(content.networkRows > 0);
  assert.equal(content.classificationsVisible, true, '车次分类应始终展开显示');
  const filterOrder: readonly string[] = TRAIN_SERVICE_FILTER_OPTIONS.map(option => option.key);
  for (const codes of content.classificationCodes) {
    assert.deepEqual(codes.filter(code => code && filterOrder.includes(code)), filterOrder.filter(code => codes.includes(code)), '车次分类应沿用筛选按钮顺序');
  }
  assert.equal(content.allCollapsed, true, '首次打开时各项排行应折叠');
  assert.equal(content.panelOverflow, false, '统计面板不应横向溢出');
  assert.equal(content.contentOverflow, false, '统计内容区不应横向溢出');
  assert.equal(await page.$eval('.statistics-stations summary', element => element.textContent), '车次数量');
  assert.equal(await page.$eval('.statistics-stations .statistics-ranking-card h5', node => node.textContent), '前10名');

  // 点击 CR 前缀芯片（如 G）展开 1–10000 编号点阵，验证点阵尺寸、悬停读数与零横向溢出
  const gChipSelector = '.statistics-network[data-network="CR"] .statistics-chip-btn[data-service-code="G"]';
  await page.click(gChipSelector);
  await page.waitForSelector('.train-number-matrix .matrix-canvas', { visible: true });
  await page.waitForFunction(() => (
    document.querySelector('.search-expanded-panel')?.getAnimations().every(animation => animation.playState === 'finished') === true
  ));
  assert.equal(await page.$eval(gChipSelector, element => element.getAttribute('aria-pressed')), 'true');
  assert.equal(await page.$eval('.search-content', element => element.scrollWidth <= element.clientWidth), true, '展开编号点阵后不应横向溢出');
  const matrixCanvasBox = await page.$eval('.train-number-matrix .matrix-canvas', (canvas) => {
    canvas.scrollIntoView({ block: 'nearest' });
    const rect = canvas.getBoundingClientRect();
    return { x: rect.left, y: rect.top, width: rect.width, height: rect.height };
  });
  assert.ok(matrixCanvasBox.width > 120 && matrixCanvasBox.height > 120);
  // 悬停左上角第 1 号位（G1）应显示 G1 车次与起终点
  await page.mouse.move(matrixCanvasBox.x + 1, matrixCanvasBox.y + 1);
  await page.waitForFunction(() => (
    document.querySelector('.matrix-readout')?.textContent?.includes('G1') === true
  ));
  assert.match(await page.$eval('.matrix-readout', element => element.textContent || ''), /G1/);
  // 移出画布后清空悬停读数，再次点击 G 收起点阵
  await page.mouse.move(0, 0);
  await page.click(gChipSelector);
  assert.equal(await page.$('.train-number-matrix'), null, '再次点击前缀芯片应收起编号点阵');

  for (const summary of await page.$$('.statistics-section summary')) await summary.click();

  for (const rankingId of ['statistics-stopCount', 'statistics-reversalCount']) {
    assert.deepEqual(
      await page.$$eval(`[data-ranking="${rankingId}"] .statistics-side-tab`, tabs => tabs.map(node => node.textContent)),
      ['普速', '高速']
    );
  }
  assert.equal(await page.$$eval('.statistics-side-tabs', groups => groups.every((group) => {
    const [left, right] = [...group.children].map(child => child.getBoundingClientRect());
    return Boolean(left && right && Math.abs(left.top - right.top) < 1 && left.right <= right.left);
  })), true, '窄屏切换标签应保持同行不重叠');

  const stationRanking = '.statistics-stations .statistics-rankings';
  assert.doesNotMatch(await page.$eval(stationRanking, element => element.textContent || ''), /普速|高速|最少/);
  const stationButton = await page.$(`${stationRanking} .statistics-expand`);
  for (const [index, expanded] of (stationButton ? [false, true, false] : [false]).entries()) {
    if (index > 0) await stationButton!.click();
    assert.equal(await page.$$eval(`${stationRanking} li`, entries => entries.length), Math.min(expanded ? 50 : 10, content.totals[2]!));
    assert.equal(await page.$$eval(`${stationRanking} ol`, lists => lists.length), 1, '车站排行应原位展开，不重复前10名');
    assert.equal(await page.$eval(`${stationRanking} ol`, (element) => {
      const entries = [...element.children];
      if (entries.length < 2) return true;
      const first = entries[0]!.getBoundingClientRect(), second = entries[1]!.getBoundingClientRect();
      return second.top > first.top && Math.abs(second.left - first.left) < 1;
    }), true, '窄屏车站排行应采用单列纵向排布');
  }

  for (const rankingId of ['statistics-stopCount', 'statistics-durationMinutes-0']) {
    const ranking = `.statistics-rankings[data-ranking="${rankingId}"]`;
    const tabs = await page.$$(`${ranking} .statistics-side-tab`);
    assert.equal(tabs.length, 2);
    const available = rankingId === 'statistics-durationMinutes-0'
      ? await page.$eval(ranking, element => Number(element.closest('.statistics-group')?.querySelector('h4 span')?.textContent?.replace(/\D/g, ''))) : null;
    for (const tab of tabs) {
      await tab.click();
      assert.equal(await tab.evaluate(element => element.getAttribute('aria-selected')), 'true');
      const initialCount = await page.$$eval(`${ranking} .statistics-ranking-list li`, entries => entries.length);
      assert.ok(initialCount <= 5);
      const expandButton = await page.$(`${ranking} .statistics-expand`);
      if (expandButton) {
        const controls = await expandButton.evaluate(element => element.getAttribute('aria-controls'));
        assert.ok(controls);
        await expandButton.click();
        assert.equal(await expandButton.evaluate(element => element.getAttribute('aria-expanded')), 'true');
        const expandedCount = await page.$$eval(`#${controls} li`, entries => entries.length);
        if (available !== null) assert.equal(expandedCount, Math.min(50, available));
        else assert.ok(expandedCount > 5 && expandedCount <= 50);
        assert.equal(await page.$$eval(`${ranking} ol`, lists => lists.length), 1, '窄屏前50名应原位展开为单一列表');
      }
    }
    const lastExpand = await page.$(`${ranking} .statistics-expand`);
    if (lastExpand && await lastExpand.evaluate(element => element.getAttribute('aria-expanded')) === 'true') {
      await lastExpand.click();
      assert.equal(await lastExpand.evaluate(element => element.getAttribute('aria-expanded')), 'false');
    }
  }

  assert.ok(await page.$$eval('.statistics-ranking-list li', entries => entries.length) > 0);
  const firstRankingEntry = await page.$('.statistics-metric .statistics-entry-button');
  if (firstRankingEntry) {
    await firstRankingEntry.hover();
    await page.mouse.move(0, 0);
  }
  assert.equal(await page.$$eval('.statistics-primary', rows => rows.every((row) => {
    const [name, value] = [...row.children].map(node => node.getBoundingClientRect());
    return Boolean(name && value && Math.abs(name.top - value.top) < 3 && name.right <= value.left);
  })), true, '名称与数量应保持同行');
  assert.doesNotMatch(await page.$eval('.statistics-tab', element => element.textContent || ''), /NaN|Infinity|undefined/);
  assert.equal(await page.$eval('.search-content', element => element.scrollWidth <= element.clientWidth), true, '展开排行后不应横向溢出');

  const stationExpand = await page.$('.statistics-stations .statistics-expand[data-side="all"]');
  if (stationExpand) await stationExpand.click();
  await page.click('button[aria-label="关闭搜索面板"]');
  await page.waitForSelector('.search-expanded-panel', { hidden: true });
  if (stationExpand) {
    await page.click('.search-input-trigger');
    await page.waitForSelector(statsButtonSelector, { visible: true });
    await page.click(statsButtonSelector);
    await page.waitForSelector('.statistics-tab .statistics-overview', { visible: true });
    assert.equal(await page.$$eval('.statistics-section', elements => elements.every(element => !(element as HTMLDetailsElement).open)), true);
    assert.equal(await page.$eval('.statistics-stations .statistics-expand[data-side="all"]', element => element.getAttribute('aria-expanded')), 'false');
    assert.ok(await page.$$eval('.statistics-stations .statistics-ranking-list li', elements => elements.length) <= 10);
    await page.click('button[aria-label="关闭搜索面板"]');
    await page.waitForSelector('.search-expanded-panel', { hidden: true });
  }
}

/** 全天到达图保留中转草稿，支持精确时间查看，曲线只使用下降段和竖直跳变。 */
async function verifyTransferArrivalChart(page: Page, train: TrainQuery, inspectLayouts = false): Promise<void> {
  await page.click('.search-input-trigger');
  await page.click('.sidebar-btn[title="公铁中转"]');
  // 合成离线夹具开行日期为 2026-10-01（< 2026-12-28），应沿用原版二级分类（动车/动集/普速）
  assert.deepEqual(
    await page.$$eval('.transfer-form .filter-group:first-child .subgroup-row:last-child button', elements => elements.map(element => element.textContent)),
    ['动车', '动集', '普速'],
    '12-28 之前日期在中转计算应沿用原版动车/动集/普速二级筛选',
  );
  await page.click('.arrival-time-trigger');
  await page.waitForSelector('.arrival-time-error');
  assert.match(await page.$eval('.arrival-time-error', element => element.textContent || ''), /请输入起点和终点/);
  await page.type('input[aria-label="起点"]', train.origin);
  await page.type('input[aria-label="终点"]', train.destination);
  await page.click('button[aria-label="交换起点和终点"]');
  assert.equal(await page.$eval('input[aria-label="起点"]', element => (element as HTMLInputElement).value), train.destination);
  assert.equal(await page.$eval('input[aria-label="终点"]', element => (element as HTMLInputElement).value), train.origin);
  await page.click('button[aria-label="交换起点和终点"]');
  assert.equal(await page.$eval('.transfer-form', element => {
    const [arrival, time, speed, cross, dedup, departure, count, calculate] = [
      '.arrival-time-trigger', '#transfer-time', '#transfer-cross-station-speed', '.transfer-cross-station-toggle',
      '.transfer-route-id-tabs', '#transfer-start-time', '#transfer-calc-width', '.transfer-calculate-trigger',
    ].map(selector => element.querySelector(selector)!.getBoundingClientRect());
    if (!arrival || !time || !speed || !cross || !dedup || !departure || !count || !calculate) return false;
    return [time, speed, cross].every(bounds => Math.abs(bounds.width - arrival.width) < 1)
      && Math.abs(arrival.top - speed.top) < 1 && Math.abs(arrival.right - cross.right) < 1
      && departure.top > dedup.bottom && count.top > departure.bottom
      && Math.abs(count.top - calculate.top) < 1 && calculate.left > count.right;
  }), true, '全天到达计算应位于参数区右下角，路线去重下依次放出发时间与搜索方案数/中转计算');
  await page.click('.arrival-time-trigger');
  await page.waitForSelector('#transfer-arrival-dialog[open]', { visible: true });
  assert.ok(await page.$('.search-expanded-panel'), '到达图不应关闭中转菜单');
  assert.equal(await page.$('.arrival-time-error'), null);
  const validateShape = async (): Promise<void> => {
    const shape = await page.$eval('.arrival-time-line', element => {
      const commands = element.getAttribute('d') || '';
      return { commands, points: [...commands.matchAll(/[ML]([\d.e+-]+),([\d.e+-]+)/g)].map(match => [Number(match[1]), Number(match[2])]) };
    });
    assert.ok(shape.points.length >= 2);
    assert.doesNotMatch(shape.commands, /[CQSAZ]/i, '到达图不应使用曲线平滑或封闭路径');
    let slope: number | null = null;
    for (let index = 1; index < shape.points.length; index++) {
      const dx = shape.points[index]![0]! - shape.points[index - 1]![0]!;
      const dy = shape.points[index]![1]! - shape.points[index - 1]![1]!;
      if (Math.abs(dx) < 1e-8) assert.ok(dy < 0, '竖直跳变必须向上');
      else {
        assert.ok(dx > 0 && dy > 0, '非竖直段必须随出发时间向右下降');
        if (slope !== null) assert.ok(Math.abs(dy / dx - slope) < 1e-7, '等待线段的斜率必须一致');
        slope = dy / dx;
      }
    }
  };
  await validateShape();
  await page.waitForFunction(() => !document.querySelector('.arrival-journey-sizer'));
  const initialHeight = await page.$eval('#transfer-arrival-dialog', element => element.getBoundingClientRect().height);
  await page.focus('#arrival-departure-minute');
  await page.keyboard.press('End');
  assert.equal(await page.$eval('#arrival-departure-minute', element => (element as HTMLInputElement).value), '1439');
  assert.match(await page.$eval('.arrival-readout', element => element.textContent || ''), /23:59/);
  assert.ok(await page.$$eval('.arrival-journey .timeline-row', elements => elements.length) > 0, '所选出发时间应显示 FVT 中转方案');
  assert.equal(await page.$eval('#transfer-arrival-dialog', element => element.getBoundingClientRect().height), initialHeight, '切换出发时刻不能改变窗口高度');
  assert.equal(await page.$('.arrival-wait'), null);
  assert.equal(await page.$('.arrival-scope'), null);
  assert.equal(await page.$eval('.arrival-chart', element => element.lastElementChild?.className), 'arrival-chart-note');
  if (inspectLayouts) {
    for (const viewport of [{ width: 1280, height: 800 }, { width: 320, height: 812 }]) {
      await page.setViewport(viewport);
      await page.waitForFunction(() => {
        const container = document.querySelector('.arrival-chart')!;
        const svg = container.querySelector('svg')!;
        return Math.abs(svg.viewBox.baseVal.width - container.getBoundingClientRect().width) < 1
          && !container.querySelector('.arrival-journey-sizer');
      });
      assert.equal(await page.$eval('#transfer-arrival-dialog', element => element.scrollWidth <= element.clientWidth), true, '到达图不应横向溢出');
      assert.match(await page.$eval('.arrival-chart', element => element.textContent || ''), /00:00/);
      assert.match(await page.$eval('.arrival-chart', element => element.textContent || ''), /23:59/);
      await validateShape();
      const fixedHeight = await page.$eval('#transfer-arrival-dialog', element => element.getBoundingClientRect().height);
      await page.focus('#arrival-departure-minute');
      await page.keyboard.press('Home');
      assert.equal(await page.$eval('#transfer-arrival-dialog', element => element.getBoundingClientRect().height), fixedHeight);
      assert.equal(await page.$eval('.arrival-heading', element => {
        const title = element.querySelector('h2')!.getBoundingClientRect(), route = element.querySelector('p')!.getBoundingClientRect();
        return route.top < title.bottom && route.left >= title.right;
      }), true, '到达时间标题与起终点应在同一行');
    }
  }
  await page.click('#transfer-arrival-dialog [aria-label="关闭到达时间图表"]');
  await page.waitForSelector('#transfer-arrival-dialog', { hidden: true });
  assert.equal(await page.$eval('input[aria-label="起点"]', element => (element as HTMLInputElement).value), train.origin);
  assert.equal(await page.$eval('.arrival-time-trigger', element => (element as HTMLButtonElement).disabled), false);
  await page.click('button[aria-label="关闭搜索面板"]');
}

/**
 * 功能：在离线状态下通过搜索栏、图层面板与底部列车时间条三处入口无阻塞切换日期，确认内存瞬切不弹遮罩、不清空详情卡片。
 * 输入：已就绪的离线页面与离线数据资源路径。输出：无。
 * 副作用：打开共享日期面板、切换日期验证就地刷新与三处入口同步，最终恢复默认日期。
 */
async function verifyOfflineDateSwitch(page: Page, dataPaths: string[]): Promise<void> {
  const plan = readAlternateDateFixture(dataPaths);
  if (!plan) return;

  // 折叠态搜索栏不应显示日期按钮；展开搜索面板后通过标题栏日期胶囊切日（且切日不关闭搜索面板）
  const expandedDateTrigger = '.search-expanded-panel .query-date-trigger[aria-controls="date-picker-panel"]';
  if (!(await page.$(expandedDateTrigger))) {
    assert.equal(await page.$('.search-collapsed-date-btn'), null, '折叠态搜索栏不应显示日期按钮');
    await page.click('.search-input-trigger');
  }
  await page.waitForSelector(expandedDateTrigger, { visible: true });
  assert.equal(
    await page.$eval(expandedDateTrigger, (el) => (el as HTMLButtonElement).dataset.activeDate),
    plan.defaultDate,
    '初始默认日期应优先采用今天，超出建议范围时回落至建议范围最后一天',
  );
  await page.click(expandedDateTrigger);
  await page.waitForSelector('#date-picker-panel', { visible: true });
  assert.equal(await page.$('#layer-picker-panel'), null, '打开日期面板时图层面板应保持关闭');

  // 如目标日期在其他月份，翻页直到该日期出现在当前日历网格中
  const targetCell = `.date-cell-btn[data-date="${plan.alternateDate}"]`;
  const monthDirection = plan.alternateDate > plan.defaultDate ? '下一月' : '上一月';
  for (let steps = 0; steps < 6 && !(await page.$(targetCell)); steps += 1) {
    await page.click(`button[aria-label="${monthDirection}"]`);
  }
  await page.waitForSelector(targetCell, { visible: true });
  assert.equal(await page.$('.date-picker-reload-btn'), null, '点击日期应直接切换，不再显示底部重新加载按钮');
  assert.match(await page.$eval('.date-recommended-note', (el) => el.textContent || ''), /建议选择/);
  await page.click(targetCell);
  await page.waitForSelector('#date-picker-panel', { hidden: true });
  assert.equal(await page.$('.loading-overlay'), null, '内存瞬切日期不应弹出全屏加载遮罩');
  assert.ok(await page.$('.search-expanded-panel'), '在展开搜索面板中切日不应强制关闭搜索面板');

  await page.waitForFunction((expectedDate: string) => {
    const button = document.querySelector<HTMLButtonElement>('.search-expanded-panel .query-date-trigger[aria-controls="date-picker-panel"]');
    return Boolean(button && button.dataset.activeDate === expectedDate);
  }, {}, plan.alternateDate);

  await page.click('button[aria-label="关闭搜索面板"]');
  await page.waitForSelector('.search-input-trigger', { visible: true });
  assert.equal(await page.$('.search-collapsed-date-btn'), null, '收起搜索栏后折叠态不显示日期按钮');

  // 入口 3：列车图层底部时间条日期胶囊同步展示当前日期且可弹出共享日历
  await page.click('button[aria-label="切换火车图层显示"]');
  await page.waitForSelector('.ol-control-time-date-btn', { visible: true });
  assert.equal(
    await page.$eval('.ol-control-time-date-btn', (el) => (el as HTMLButtonElement).dataset.activeDate),
    plan.alternateDate,
    '列车图层时间条应同步显示当前日期',
  );
  await page.click('.ol-control-time-date-btn');
  await page.waitForSelector('#date-picker-panel', { visible: true });
  await page.click('#date-picker-panel .date-picker-close');
  await page.waitForSelector('#date-picker-panel', { hidden: true });
  await page.click('button[aria-label="切换火车图层显示"]');

  // 若存在次日特有车次，先打开该车次详情，随后通过入口 2（图层面板内统计日期）切回默认日并验证详情卡片就地刷新不清空
  if (plan.trainOnlyOnAlternateDate) {
    await verifyTrainQuery(page, plan.trainOnlyOnAlternateDate);
  }

  // 入口 2：图层面板内“统计日期”入口
  await page.click('button[aria-controls="layer-picker-panel"]');
  const layerDateTrigger = '#layer-picker-panel [data-date-picker-trigger="layer"]';
  await page.waitForSelector(layerDateTrigger, { visible: true });
  assert.equal(
    await page.$eval(layerDateTrigger, (el) => (el as HTMLButtonElement).dataset.activeDate),
    plan.alternateDate,
  );
  await page.click(layerDateTrigger);
  await page.waitForSelector('#date-picker-panel', { visible: true });
  assert.equal(await page.$('.date-picker-reset-btn'), null, '日期浮层顶部不应再显示回到默认按钮');
  const defaultCell = `.date-cell-btn[data-date="${plan.defaultDate}"]`;
  const backDirection = plan.defaultDate < plan.alternateDate ? '上一月' : '下一月';
  for (let steps = 0; steps < 6 && !(await page.$(defaultCell)); steps += 1) {
    await page.click(`button[aria-label="${backDirection}"]`);
  }
  await page.waitForSelector(defaultCell, { visible: true });
  await page.click(defaultCell);
  await page.waitForSelector('#date-picker-panel', { hidden: true });
  assert.equal(await page.$('.loading-overlay'), null, '切回默认日期不应弹出全屏加载遮罩');

  if (plan.trainOnlyOnAlternateDate) {
    // 车次详情应就地保留并提示当日不按此时刻表开行，而非清空关闭
    await page.waitForSelector('.train-mini-calendar-inactive', { visible: true });
    await page.click('.info-card-close');
    await page.waitForSelector('.info-cards-container', { hidden: true });
    if (await page.$('.search-expanded-panel')) {
      await page.click('button[aria-label="关闭搜索面板"]');
    }
  } else if (plan.trainOnlyOnDefaultDate) {
    // 在默认日打开仅默认日开行的车次，直接点击开行日历切至备选日验证就地刷新不清空，随后切回默认日
    await verifyTrainQuery(page, plan.trainOnlyOnDefaultDate);
    assert.equal(
      await page.$('.info-cards-container .train-card-header .query-date-trigger'),
      null,
      '车次详情卡右上角不应重复放置日期按钮',
    );
    const clickTrainCalendarDate = async (date: string): Promise<void> => {
      if (!(await page.$('.train-mini-calendar'))) {
        await page.waitForSelector('button[aria-label="显示开行日期"]', { visible: true });
        await page.click('button[aria-label="显示开行日期"]');
        await page.waitForSelector('.train-mini-calendar', { visible: true });
      }
      const cellSelector = `.train-mini-calendar .train-cal-cell[data-date="${date}"]`;
      if (!(await page.$(cellSelector))) {
        await page.waitForSelector('.train-mini-calendar-toggle', { visible: true });
        await page.click('.train-mini-calendar-toggle');
      }
      await page.waitForSelector(cellSelector, { visible: true });
      await page.click(cellSelector);
    };
    await clickTrainCalendarDate(plan.alternateDate);
    await page.waitForSelector('.train-mini-calendar-inactive', { visible: true });
    await clickTrainCalendarDate(plan.defaultDate);
    await page.waitForSelector('.train-mini-calendar-inactive', { hidden: true });
    await page.click('.info-card-close');
    await page.waitForSelector('.info-cards-container', { hidden: true });
    if (await page.$('.search-expanded-panel')) {
      await page.click('button[aria-label="关闭搜索面板"]');
    }
  }

  // 通过图层面板确认已恢复默认日期
  await page.click('button[aria-controls="layer-picker-panel"]');
  await page.waitForSelector(layerDateTrigger, { visible: true });
  assert.equal(
    await page.$eval(layerDateTrigger, (el) => (el as HTMLButtonElement).dataset.activeDate),
    plan.defaultDate,
  );
  await page.keyboard.press('Escape');
  await page.waitForSelector('#layer-picker-panel', { hidden: true });
}

/**
 * 功能：从离线界面搜索车次并验证时间轴的起终点。
 * 输入：页面和数据集内的车次。输出：无。
 * 副作用：打开搜索表单、提交查询并打开详情卡片。
 */
async function verifyTrainQuery(page: Page, train: TrainQuery): Promise<void> {
  await page.click('.search-input-trigger');
  const input = await page.waitForSelector('.search-expanded-panel input[type="search"]');
  assert.ok(input);
  await input.type(train.id);
  await input.press('Enter');
  await page.waitForSelector('.train-card-header', { visible: true });
  await page.waitForSelector('#map-container .ol-attribution', { hidden: true });
  const displayed = await page.$eval('.info-card', (card) => ({
    name: card.querySelector('.train-code')?.textContent?.replace(/\s+/g, '') || '',
    origin: card.querySelector('.train-origin')?.textContent?.trim() || '',
    destination: card.querySelector('.train-destination')?.textContent?.trim() || '',
    timelineRows: card.querySelectorAll('.timeline-row').length,
  }));
  assert.equal(displayed.name, train.name.replace(/\s+/g, ''));
  assert.equal(displayed.origin, train.origin);
  assert.equal(displayed.destination, train.destination);
  assert.ok(displayed.timelineRows >= 2, '离线车次详情没有渲染停站时间轴');
}

/**
 * 功能：验证新版预缓存缺少资源时旧 worker 仍保持激活。
 * 输入：在线页面。输出：无。
 * 副作用：触发一次 worker 更新并等待新版安装失败；不删除旧缓存。
 */
async function verifyRejectedServiceWorkerUpdate(page: Page): Promise<void> {
  const state = await page.evaluate(async (timeout) => {
    const registration = await navigator.serviceWorker.ready;
    const previous = registration.active;
    // 对象方法保留原生函数名，避免 tsx 的 __name helper 越过 Puppeteer 序列化边界。
    const waiting = { stop(): void { /* 监听尚未创建。 */ } };
    const rejected = new Promise<void>((resolve, reject) => {
      const timer = window.setTimeout(() => reject(new Error('新版 worker 未报告安装失败')), timeout);
      let worker: ServiceWorker | null = null;
      const listeners = {
        stateChange(): void {
          if (worker?.state === 'redundant') resolve();
          else if (worker?.state === 'activated') {
            reject(new Error('缺少预缓存资源的新版 worker 不应激活'));
          }
        },
        updateFound(): void {
          worker = registration.installing;
          worker?.addEventListener('statechange', listeners.stateChange);
          listeners.stateChange();
        },
      };
      registration.addEventListener('updatefound', listeners.updateFound, { once: true });
      waiting.stop = () => {
        window.clearTimeout(timer);
        registration.removeEventListener('updatefound', listeners.updateFound);
        worker?.removeEventListener('statechange', listeners.stateChange);
      };
    });
    try {
      await Promise.all([registration.update(), rejected]);
    } finally {
      waiting.stop();
    }
    return {
      keptPreviousWorker: registration.active === previous,
      activeState: registration.active?.state,
      waitingState: registration.waiting?.state || null,
    };
  }, browserTimeoutMilliseconds);
  assert.equal(state.keptPreviousWorker, true);
  assert.equal(state.activeState, 'activated');
  assert.equal(state.waitingState, null);
}

/**
 * 功能：验证 Pages 子路径可注册 Service Worker、预缓存数据集并完成离线冷启动。
 * 输入：无，使用已经按 /ci-subpath/ 构建的 dist。
 * 输出：测试完成时兑现的 Promise。
 * 副作用：启动本地服务器和无头浏览器，创建 Service Worker/CacheStorage 后清理进程资源。
 */
async function verifyOfflineColdStart(): Promise<void> {
  assert.ok(
    fs.existsSync(path.join(distDirectory, 'index.html')),
    'dist 不存在，请先构建 Service Worker 产物'
  );
  const indexHtml = fs.readFileSync(path.join(distDirectory, 'index.html'), 'utf8');
  const entryScripts = [...indexHtml.matchAll(/<script\b[^>]*\bsrc="([^"]+)"/g)]
    .map((match) => match[1]);
  assert.ok(
    entryScripts.length > 0 && entryScripts.every((url) => url?.startsWith(appBasePath)),
    `dist 不是按 APP_BASE_PATH=${appBasePath} 构建`
  );
  assert.ok(!indexHtml.includes('rel="manifest"'), '构建产物不应包含 PWA 安装入口');
  const offlineDataPaths = readOfflineDataPaths();
  const trainQuery = readTrainQuery(offlineDataPaths);
  const expectedPathnames = offlineDataPaths.map((dataPath) => `${appBasePath}${dataPath}`);
  const staticServer = await startStaticServer(appBasePath);
  let browser: Browser | undefined;

  try {
    browser = await launchTestBrowser();
    const context = await browser.createBrowserContext();
    const page = await context.newPage();
    const pageErrors: string[] = [];
    page.on('pageerror', (error) => { pageErrors.push(String(error)); });
    page.setDefaultTimeout(browserTimeoutMilliseconds);
    const blockedRequests = await blockExternalRequests(page, staticServer.origin);

    const onlineResponse = await page.goto(staticServer.pageUrl, {
      waitUntil: 'load',
      timeout: browserTimeoutMilliseconds,
    });
    assert.ok(onlineResponse, '在线访问没有返回主文档响应');
    assert.equal(onlineResponse.status(), 200, '在线主文档响应不是 200');
    await waitForApplicationReady(page);

    await verifyDataSourcesPanel(page);
    await verifyTrainStatisticsPanel(page);

    const serviceWorkerState = await waitForActiveServiceWorker(page);
    assert.equal(serviceWorkerState.activeState, 'activated');
    assert.equal(serviceWorkerState.scope, staticServer.pageUrl);

    await verifyDataUpdateLoadingPrompt(page);
    await waitForApplicationReady(page);

    const cacheSnapshot = await readCacheSnapshot(page);
    assert.ok(cacheSnapshot.cacheNames.length > 0, 'Service Worker 没有创建 CacheStorage');
    const cachedPathnames = new Set(
      cacheSnapshot.requestUrls.map((requestUrl) => new URL(requestUrl).pathname)
    );
    expectedPathnames.forEach((expectedPathname) => {
      assert.ok(cachedPathnames.has(expectedPathname), `预缓存缺少 ${expectedPathname}`);
    });
    const cachedCompressedData = [...cachedPathnames]
      .filter((pathname) => pathname.startsWith(`${appBasePath}data/`))
      .filter((pathname) => /\.(?:json|bin)\.br$/.test(pathname))
      .sort();
    assert.deepEqual(
      cachedCompressedData,
      expectedPathnames.filter((pathname) => /\.(?:json|bin)\.br$/.test(pathname)).sort(),
      'CacheStorage 中的内容寻址 Brotli 数据集不完整'
    );

    await verifyCodeUpdateLoadingPrompt(page, staticServer);

    // 先等待页面启动时触发的正常 update job，避免本轮检查被合并到旧请求。
    await page.evaluate(async () => { await (await navigator.serviceWorker.ready).update(); });
    staticServer.rejectUpdateAsset(offlineDataPaths.find((file) => /\.(?:json|bin)\.br$/.test(file))!);
    await verifyRejectedServiceWorkerUpdate(page);

    await page.setOfflineMode(true);
    page.removeAllListeners('request');
    await page.setRequestInterception(false);
    const offlineNavigation = await page.reload({
      waitUntil: 'domcontentloaded',
      timeout: browserTimeoutMilliseconds,
    });
    if (offlineNavigation) {
      assert.equal(offlineNavigation.status(), 200, '离线主文档响应不是 200');
      assert.equal(
        offlineNavigation.fromServiceWorker(),
        true,
        '离线主文档不是由 Service Worker 返回'
      );
    }
    await page.waitForFunction(
      () => navigator.serviceWorker.controller !== null,
      { timeout: browserTimeoutMilliseconds }
    );
    assert.equal(page.url(), staticServer.pageUrl, '离线刷新后页面 URL 发生变化');
    await waitForApplicationReady(page);
    await verifyDataSourcesPanel(page);
    await verifyTrainStatisticsPanel(page);
    await verifyTransferArrivalChart(page, trainQuery);
    await verifyTrainQuery(page, trainQuery);
    assert.deepEqual(pageErrors, [], '页面存在未处理的 JavaScript 错误');
    assert.equal(
      await page.evaluate(() => navigator.serviceWorker.controller !== null),
      true,
      '离线页面未受 Service Worker 控制'
    );

    const serviceWorkerResponses = new Map<string, HTTPResponse>();
    /**
     * 功能：记录本轮显式离线 fetch 对应的浏览器响应。
     * 副作用：把三个目标 pathname 的 HTTPResponse 写入 Map。
     */
    const recordDataResponse = (response: HTTPResponse): void => {
      const responsePathname = new URL(response.url()).pathname;
      if (expectedPathnames.includes(responsePathname)) {
        serviceWorkerResponses.set(responsePathname, response);
      }
    };
    page.on('response', recordDataResponse);
    const fetchResults = await fetchOfflineData(page, offlineDataPaths);
    assert.deepEqual(
      fetchResults.map((result) => result.path).sort(),
      [...expectedPathnames].sort(),
      '离线数据请求路径与清单不一致'
    );
    fetchResults.forEach((result) => {
      assert.equal(result.status, 200, `离线 fetch 失败: ${result.path}`);
    });
    expectedPathnames.forEach((expectedPathname) => {
      const response = serviceWorkerResponses.get(expectedPathname);
      assert.ok(response, `Puppeteer 没有观察到离线数据响应: ${expectedPathname}`);
      assert.equal(response.status(), 200, `Service Worker 数据响应失败: ${response.url()}`);
      assert.equal(
        response.fromServiceWorker(),
        true,
        `离线数据响应不是由 Service Worker 返回: ${response.url()}`
      );
    });

    await page.click('.info-card-close');
    await page.waitForSelector('.info-cards-container', { hidden: true });
    await page.waitForSelector('#map-container .ol-attribution.ol-collapsed button', { visible: true });

    await verifyOfflineDateSwitch(page, offlineDataPaths);

    console.log(
      `Offline Service Worker cold start verified at ${appBasePath}: `
      + `${offlineDataPaths.length} data responses, ${blockedRequests.length} external requests blocked.`
    );
  } finally {
    try {
      await browser?.close();
    } finally {
      await closeStaticServer(staticServer.server);
    }
  }
}

test('Service Worker supports an offline cold start with a version-consistent dataset', {
  timeout: 90_000,
}, verifyOfflineColdStart);

test('train highlights show reference metrics and rebuild them after detail changes and history navigation', { timeout: 90_000 }, async () => {
  const staticServer = await startStaticServer(appBasePath);
  const browser = await launchTestBrowser();
  try {
    const page = await browser.newPage();
    page.setDefaultTimeout(browserTimeoutMilliseconds);
    await page.setViewport({ width: 375, height: 812, isMobile: true, hasTouch: true });
    const errors: string[] = [];
    page.on('pageerror', error => { errors.push(String(error)); });
    await blockExternalRequests(page, staticServer.origin);
    await page.goto(staticServer.pageUrl, { waitUntil: 'load' });
    await waitForApplicationReady(page);
    const train = readTrainQuery(readOfflineDataPaths(), true);
    await verifyTrainQuery(page, train);
    const metrics = async () => train.hasReference
      ? page.$eval('.temporary-railgo-comparison', element => element.textContent)
      : page.$('.temporary-railgo-comparison');
    const before = await metrics();
    if (train.hasReference) assert.match(String(before), /平均偏差.*P95.*最大偏差/s);
    else assert.equal(before, null);
    assert.equal(await page.$('.train-mini-calendar'), null, '默认应折叠开行日期区块');
    assert.equal(await page.$('.train-other-timetables'), null, '默认应一并折叠其他开行日期时刻表');
    await page.click('button[aria-label="显示开行日期"]');
    assert.ok(await page.$('.train-mini-calendar'), '点击显示后应展开开行日期区块');
    await page.click('button[aria-label="隐藏开行日期"]');
    assert.equal(await page.$('.train-mini-calendar'), null, '点击隐藏后应整体隐藏开行日期区块');
    assert.equal(await page.$('.train-other-timetables'), null, '点击隐藏后应一并隐藏其他开行日期时刻表');
    await page.click('.three-toggle button:first-child');
    assert.equal(await metrics(), before);
    await page.click('.train-heading-top .train-highlight-trigger');
    assert.equal(await metrics(), before);
    await page.click('.timeline-station a');
    await page.waitForSelector('.station-query-heading', { visible: true });
    assert.equal(await page.$('.temporary-railgo-comparison'), null);
    await page.click('.info-nav-btn[title="后退"]');
    await page.waitForSelector('.train-card-header', { visible: true });
    assert.equal(await metrics(), before);
    assert.equal(await page.$eval('.info-card', element => element.scrollWidth <= element.clientWidth), true);
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
    await closeStaticServer(staticServer.server);
  }
});

test('transfer arrival-time chart computes the whole day and stays usable at desktop and 320px widths', { timeout: 90_000 }, async () => {
  const staticServer = await startStaticServer(appBasePath);
  const browser = await launchTestBrowser();
  try {
    const page = await browser.newPage();
    page.setDefaultTimeout(browserTimeoutMilliseconds);
    const errors: string[] = [];
    page.on('pageerror', error => { errors.push(String(error)); });
    await blockExternalRequests(page, staticServer.origin);
    await page.goto(staticServer.pageUrl, { waitUntil: 'load' });
    await waitForApplicationReady(page);
    await verifyTransferArrivalChart(page, readTrainQuery(readOfflineDataPaths()), true);
    await verifyTrainStatisticsPanel(page);
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
    await closeStaticServer(staticServer.server);
  }
});

test('mobile map overlays use a circular source toggle and release the hidden footer space', { timeout: 90_000 }, async () => {
  const staticServer = await startStaticServer(appBasePath);
  const browser = await launchTestBrowser();
  try {
    const page = await browser.newPage();
    page.setDefaultTimeout(browserTimeoutMilliseconds);
    await page.setViewport({ width: 375, height: 812, isMobile: true, hasTouch: true });
    await blockExternalRequests(page, staticServer.origin);
    await page.goto(staticServer.pageUrl, { waitUntil: 'load' });
    await waitForApplicationReady(page);

    const shape = await page.$eval('#map-container .ol-attribution', element => {
      const bounds = element.getBoundingClientRect();
      const radius = getComputedStyle(element).borderTopLeftRadius;
      return { width: bounds.width, height: bounds.height, radius: parseFloat(radius) * (radius.endsWith('%') ? bounds.width / 100 : 1) };
    });
    assert.equal(shape.width, shape.height, 'source toggle should have equal width and height');
    assert.ok(shape.radius >= shape.width / 2, 'source toggle should have a circular outline');

    await page.click('button[aria-label="切换火车图层显示"]');
    await page.waitForSelector('.ol-control-time-subcontainer', { visible: true });
    const playbackBelowSource = await page.$eval('.ol-control-time-subcontainer', element => {
      const playback = element.getBoundingClientRect();
      const source = document.querySelector('.ol-attribution')!.getBoundingClientRect();
      return playback.top >= source.bottom;
    });
    assert.equal(playbackBelowSource, true, 'speed controls should sit below the source toggle');
    await page.click('button[aria-label="切换火车图层显示"]');
    await page.setViewport({ width: 320, height: 812, isMobile: true, hasTouch: true });
    await verifyDataSourcesPanel(page);
    await verifyTrainStatisticsPanel(page);
    await page.setViewport({ width: 375, height: 812, isMobile: true, hasTouch: true });
    await verifyTrainQuery(page, readTrainQuery(readOfflineDataPaths()));
    await page.waitForFunction(() => document.querySelector('.info-cards-container')?.getAnimations().every(animation => animation.playState === 'finished'));
    const footerGap = await page.$eval('.info-cards-container', element => innerHeight - element.getBoundingClientRect().bottom);
    assert.ok(footerGap >= 0 && footerGap <= 20, `hidden source toggle leaves ${footerGap}px below the info card`);
    assert.equal(await page.$$eval('.layer-toggle-btn', elements => elements.filter(element => element.getBoundingClientRect().width > 0).length), 3);
  } finally {
    await browser.close();
    await closeStaticServer(staticServer.server);
  }
});

/**
 * 功能：检查真实搜索输入的候选确认、退出重开和输入法边界。
 * 输入：已完成初始化的页面及该数据集的起点站名。
 * 输出：无；行为不符合断言时抛错。
 * 副作用：打开搜索、输入和移除标签，最终关闭空白草稿。
 */
async function verifySearchKeyboardInteractions(page: Page, station: string): Promise<void> {
  await page.click('.search-input-trigger');
  const selector = '.search-expanded-panel input[type="search"]';
  const input = await page.waitForSelector(selector);
  assert.ok(input);
  await input.type(station);
  await page.waitForSelector('#unified-search-suggestions .single-search-suggestion:not(.type-train)');
  const composition = await page.$eval(selector, (element) => {
    const modernEvent = new KeyboardEvent('keydown', {
      key: 'Enter', bubbles: true, cancelable: true, isComposing: true,
    });
    element.dispatchEvent(modernEvent);
    const legacyEvent = new KeyboardEvent('keydown', {
      key: 'Enter', keyCode: 229, bubbles: true, cancelable: true,
    });
    element.dispatchEvent(legacyEvent);
    return { modern: modernEvent.defaultPrevented, legacy: legacyEvent.defaultPrevented };
  });
  assert.deepEqual(composition, { modern: false, legacy: false });
  assert.equal((await page.$$('.multi-station-chip')).length, 0, '输入法确认不应消费候选');

  await input.press('Escape');
  await page.waitForSelector('#unified-search-suggestions', { hidden: true });
  await input.press('Tab');
  assert.equal((await page.$$('.multi-station-chip')).length, 0, 'Tab不应消费已隐藏的候选');
  await input.focus();
  await input.press('Escape');
  await page.waitForSelector('.search-input-trigger');
  await page.click('.search-input-trigger');
  await page.waitForSelector('#unified-search-suggestions .single-search-suggestion:not(.type-train)');
  await page.focus(selector);
  await page.keyboard.press('Tab');
  await page.waitForSelector('.multi-station-chip');
  assert.equal((await page.$$('.multi-station-chip')).length, 1, 'Tab应确认首个非车次候选');
  await page.keyboard.press('Backspace');
  await page.waitForSelector('.multi-station-chip', { hidden: true });
  await page.type(selector, station);
  await page.waitForSelector('#unified-search-suggestions .single-search-suggestion:not(.type-train)');
  await page.keyboard.press(',');
  await page.waitForSelector('.multi-station-chip');
  assert.equal((await page.$$('.multi-station-chip')).length, 1, '逗号应确认首个非车次候选');
  await page.click('.multi-station-chip button');
  await page.click('.search-expanded-panel .close-modal-btn');
}

/**
 * 功能：确认恢复旧搜索草稿时清除其他查询留下的错误。
 * 输入：已显示车次详情的页面和之前提交的车次 ID；输出：无。
 * 副作用：制造一次不存在车站的查询错误，再用详情后退恢复搜索。
 */
async function verifySearchHistoryRecovery(page: Page, trainId: string): Promise<void> {
  await page.click('.search-input-trigger');
  const input = await page.waitForSelector('.search-expanded-panel input[type="search"]');
  assert.ok(input);
  await input.click();
  const selectModifier = process.platform === 'darwin' ? 'Meta' : 'Control';
  await page.keyboard.down(selectModifier);
  try {
    await input.press('a');
  } finally {
    await page.keyboard.up(selectModifier);
  }
  await input.press('Backspace');
  await input.type('不存在的甲乙丙丁车站');
  await input.press('Enter');
  await page.waitForSelector('#unified-search-error');
  await page.click('.search-expanded-panel .close-modal-btn');
  await page.click('.info-nav-btn[title="后退"]');
  const restored = await page.waitForSelector('.search-expanded-panel input[type="search"]');
  assert.ok(restored);
  assert.equal(await restored.evaluate((element) => (
    element instanceof HTMLInputElement ? element.value : null
  )), trainId);
  assert.equal(await page.$('#unified-search-error'), null, '旧草稿恢复后仍显示其他查询的错误');
}

/**
 * 功能：确认路径表单区分输入法确认与普通Enter提交。
 * 输入：已初始化页面和可查询车次的起终点；输出：无。
 * 副作用：输入路径草稿、模拟组合输入，再提交路径并关闭面板。
 */
async function verifyRouteComposition(page: Page, train: TrainQuery): Promise<void> {
  await page.click('.search-input-trigger');
  await page.click('.sidebar-btn[title="路径计算"]');
  const input = await page.waitForSelector('.search-expanded-panel input[aria-label^="路径车站"]');
  assert.ok(input);
  await input.type(`${train.origin} ${train.destination}`);
  await input.evaluate((element) => {
    element.dispatchEvent(new KeyboardEvent('keydown', {
      key: 'Enter', isComposing: true, bubbles: true, cancelable: true,
    }));
    element.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }));
    element.dispatchEvent(new KeyboardEvent('keyup', {
      key: 'Enter', isComposing: false, bubbles: true, cancelable: true,
    }));
  });
  assert.ok(await page.$('.search-expanded-panel'), '路径页把输入法确认误当作了提交');
  await input.press('Enter');
  await page.waitForSelector('.search-input-trigger');
}

/**
 * 功能：验证 WASM 下载失败后的错误提示、同页重试和地图实例释放。
 * 输入：已构建数据集；输出：无。
 * 副作用：启动浏览器与回环服务器，拦截首次页面 WASM 请求，最后释放资源。
 */
async function verifyRuntimeRecovery(): Promise<void> {
  const train = readTrainQuery(readOfflineDataPaths());
  const staticServer = await startStaticServer(appBasePath);
  let browser: Browser | undefined;
  try {
    browser = await launchTestBrowser();
    const context = await browser.createBrowserContext();
    const page = await context.newPage();
    page.setDefaultTimeout(browserTimeoutMilliseconds);
    const pageErrors: string[] = [];
    page.on('pageerror', (error) => { pageErrors.push(String(error)); });
    let failedWasm = false;
    let wasmRequests = 0;
    await page.setRequestInterception(true);
    page.on('request', (request) => {
      const url = new URL(request.url());
      if (url.origin !== staticServer.origin && !['data:', 'blob:'].includes(url.protocol)) {
        void request.abort('blockedbyclient').catch(() => undefined);
      } else if (url.pathname.endsWith('.wasm')) {
        wasmRequests += 1;
        if (!failedWasm) {
          failedWasm = true;
          void request.abort('failed').catch(() => undefined);
        } else {
          void request.continue().catch(() => undefined);
        }
      } else {
        void request.continue().catch(() => undefined);
      }
    });
    await page.goto(staticServer.pageUrl, { waitUntil: 'load' });
    await page.waitForSelector('.global-loading-card.is-error');
    const errorText = await page.$eval('.global-loading-card.is-error', (element) => element.textContent);
    assert.match(errorText || '', /解压数据失败/);
    assert.deepEqual(pageErrors, [], '解码器失败不应产生未处理的Promise拒绝');
    await page.click('.global-loading-retry');
    await waitForApplicationReady(page);
    assert.ok(wasmRequests >= 2, '同页重试没有重新初始化解码器');
    assert.equal((await page.$$('#map .ol-viewport')).length, 1, '重试后保留了重复地图实例');
    await verifySearchKeyboardInteractions(page, train.origin);
    await verifyRouteComposition(page, train);
    await verifyTrainQuery(page, train);
    await verifySearchHistoryRecovery(page, train.id);
    assert.deepEqual(pageErrors, []);
  } finally {
    try {
      await browser?.close();
    } finally {
      await closeStaticServer(staticServer.server);
    }
  }
}

test('application retries a failed decoder and keeps search keyboard interactions usable', {
  timeout: 90_000,
}, verifyRuntimeRecovery);

/**
 * 功能：验证浏览器缓存动态模块下载失败时，错误动作通过整页刷新恢复。
 * 输入：已构建的数据集与 Brotli JS chunk；输出：无。
 * 边界：绕过页面 SW 以固定网络失败路径，WASM 同页恢复由另一测试单独覆盖。
 * 副作用：启动隔离 Chrome 与回环服务器，中止首次模块下载后关闭全部资源。
 */
async function verifyDecoderModuleRecovery(): Promise<void> {
  const train = readTrainQuery(readOfflineDataPaths());
  const decoderChunk = fs.readdirSync(path.join(distDirectory, 'assets'))
    .find((name) => /^brotli_dec_wasm-.+\.js$/.test(name));
  assert.ok(decoderChunk, '未找到解码器动态模块');
  const staticServer = await startStaticServer(appBasePath);
  let browser: Browser | undefined;
  try {
    browser = await launchTestBrowser();
    const context = await browser.createBrowserContext();
    const page = await context.newPage();
    page.setDefaultTimeout(browserTimeoutMilliseconds);
    await page.setBypassServiceWorker(true);
    const pageErrors: string[] = [];
    page.on('pageerror', (error) => { pageErrors.push(String(error)); });
    let moduleRequests = 0;
    let documentRequests = 0;
    await page.setRequestInterception(true);
    page.on('request', (request) => {
      const url = new URL(request.url());
      if (url.origin !== staticServer.origin && !['data:', 'blob:'].includes(url.protocol)) {
        void request.abort('blockedbyclient').catch(() => undefined);
        return;
      }
      if (request.isNavigationRequest() && request.frame() === page.mainFrame()) documentRequests += 1;
      if (url.pathname.endsWith(`/${decoderChunk}`)) {
        moduleRequests += 1;
        if (moduleRequests === 1) {
          return;
        }
      }
      void request.continue().catch(() => undefined);
    });
    const [blockedModuleRequest] = await Promise.all([
      page.waitForRequest(request => new URL(request.url()).pathname.endsWith(`/${decoderChunk}`)),
      page.goto(staticServer.pageUrl, { waitUntil: 'load' }),
    ]);
    await page.waitForSelector('.global-loading-footer .loading-sources-button', { visible: true });
    const initialFooter = await page.$eval('.global-loading-footer', element => element.textContent || '');
    assert.match(initialFooter, /OpenStreetMap/);
    assert.match(initialFooter, /仅供参考/);
    await page.click('.loading-sources-button');
    await page.waitForSelector('#data-sources-dialog[open]', { visible: true });
    await page.keyboard.press('Escape');
    await page.waitForSelector('#data-sources-dialog[open]', { hidden: true });
    await blockedModuleRequest.abort('failed');
    await page.waitForSelector('.global-loading-card.is-error');
    const message = await page.$eval('.global-loading-card.is-error', (element) => element.textContent);
    assert.match(message || '', /刷新页面后重试/);
    assert.deepEqual(pageErrors, [], '动态模块失败不应产生未处理的Promise拒绝');
    assert.equal(await page.$('.global-loading-card.is-error .global-loading-footer'), null);
    await page.keyboard.press('Tab');
    assert.equal(await page.evaluate(() => document.activeElement?.classList.contains('global-loading-retry')), true);
    await Promise.all([
      page.waitForNavigation({ waitUntil: 'load' }),
      page.click('.global-loading-retry'),
    ]);
    await waitForApplicationReady(page);
    assert.equal(documentRequests, 2, '模块加载失败必须刷新页面，避免重复使用失败的模块缓存');
    assert.ok(moduleRequests >= 2, '刷新后没有重新请求解码器模块');
    assert.equal((await page.$$('#map .ol-viewport')).length, 1);
    await verifyTrainQuery(page, train);
    assert.deepEqual(pageErrors, []);
  } finally {
    try {
      await browser?.close();
    } finally {
      await closeStaticServer(staticServer.server);
    }
  }
}

test('application reloads after a failed decoder module download', {
  timeout: 90_000,
}, verifyDecoderModuleRecovery);


test('progressive startup preserves map and form drafts through a background train failure and isolated retry', { timeout: 90_000 }, async () => {
  const staticServer = await startStaticServer(appBasePath);
  const browser = await launchTestBrowser();
  try {
    const page = await browser.newPage();
    page.setDefaultTimeout(browserTimeoutMilliseconds);
    await page.setViewport({ width: 375, height: 812, isMobile: true, hasTouch: true });
    await page.setBypassServiceWorker(true);
    const errors: string[] = [];
    page.on('pageerror', error => { errors.push(String(error)); });
    let pendingRequest: HTTPRequest | null = null;
    let trainRequests = 0;
    const trainPath = readOfflineDataPaths().find(asset => asset.startsWith('data/trains.'))!;
    const train = readTrainQuery(readOfflineDataPaths());
    await page.setRequestInterception(true);
    page.on('request', request => {
      const url = new URL(request.url());
      if (url.origin !== staticServer.origin && !['data:', 'blob:'].includes(url.protocol)) {
        void request.abort('blockedbyclient').catch(() => undefined); return;
      }
      if (url.pathname.endsWith(trainPath)) {
        trainRequests += 1;
        if (trainRequests === 1) { pendingRequest = request; return; }
      }
      void request.continue().catch(() => undefined);
    });
    await page.goto(staticServer.pageUrl, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => Boolean(performance.getEntriesByName('ocrim-map-ready').length));
    assert.equal(await page.$('.global-loading-overlay'), null);
    assert.ok(pendingRequest);
    await verifyDataSourcesPanel(page);
    assert.equal(await page.$('.train-statistics-trigger'), null);
    assert.equal(await page.$eval('button[aria-label="切换火车图层显示"]', element => (element as HTMLButtonElement).disabled), true);
    assert.equal(await page.$eval('button[aria-label="随机车次"]', element => (element as HTMLButtonElement).disabled), true);
    await page.click('button[aria-label="打开图层面板"]');
    assert.deepEqual(await page.$$eval('[aria-label="车次密度线路范围"] button', elements => elements.map(element => (element as HTMLButtonElement).disabled)), [true, true, true]);
    assert.deepEqual(await page.$$eval('[aria-label="最高速度线路范围"] button', elements => elements.map(element => (element as HTMLButtonElement).disabled)), [false, false, false]);
    await page.click('button[aria-label="关闭图层面板"]');
    await page.click('.search-input-trigger');
    assert.equal(await page.$eval('.sidebar-btn[title="列车统计"]', element => (element as HTMLButtonElement).disabled), true);
    const searchInput = 'input[aria-label="输入车次号或车站名，可添加多个车站"]';
    await page.type(searchInput, train.origin);
    await page.waitForSelector('#unified-search-suggestions .type-station');
    assert.equal(await page.$eval('button[aria-label="搜索"]', element => (element as HTMLButtonElement).disabled), true);
    await page.keyboard.press('Escape');
    await page.keyboard.press('Enter');
    assert.equal(await page.$eval(searchInput, element => (element as HTMLInputElement).value), train.origin);
    assert.ok(await page.$('.search-expanded-panel'));
    await page.click('.sidebar-btn[title="公铁中转"]');
    assert.equal(await page.$eval('.arrival-time-trigger', element => (element as HTMLButtonElement).disabled), true);
    await page.type('input[aria-label="起点"]', train.origin);
    await page.type('input[aria-label="终点"]', train.destination);
    assert.equal(await page.$eval('.modal-primary-btn', element => (element as HTMLButtonElement).disabled), true);
    await page.click('.sidebar-btn[title="路径计算"]');
    assert.equal(await page.$eval('.modal-primary-btn', element => (element as HTMLButtonElement).disabled), false);
    await (pendingRequest as HTTPRequest).respond({ status: 503, body: 'temporary train failure' });
    await page.waitForSelector('.train-loading-notice.is-error');
    assert.equal(await page.$eval('.sidebar-btn[title="列车统计"]', element => (element as HTMLButtonElement).disabled), true);
    assert.equal(await page.$('.global-loading-overlay'), null);
    assert.equal(await page.$$eval('#map .ol-viewport', elements => elements.length), 1);
    const mapReadyCount = await page.evaluate(() => performance.getEntriesByName('ocrim-map-ready').length);
    await page.click('.train-loading-notice button');
    await page.waitForFunction(() => Boolean(performance.getEntriesByName('ocrim-trains-ready').length));
    assert.equal(await page.$eval('.sidebar-btn[title="列车统计"]', element => (element as HTMLButtonElement).disabled), false);
    assert.equal(await page.$('.train-loading-notice'), null);
    assert.equal(await page.evaluate(() => performance.getEntriesByName('ocrim-map-ready').length), mapReadyCount);
    await page.click('.sidebar-btn[title="搜索"]');
    assert.equal(await page.$eval(searchInput, element => (element as HTMLInputElement).value), train.origin);
    assert.equal(await page.$eval('button[aria-label="搜索"]', element => (element as HTMLButtonElement).disabled), false);
    await page.click('.sidebar-btn[title="公铁中转"]');
    assert.equal(await page.$eval('.arrival-time-trigger', element => (element as HTMLButtonElement).disabled), false);
    assert.equal(await page.$eval('input[aria-label="起点"]', element => (element as HTMLInputElement).value), train.origin);
    assert.equal(await page.$eval('input[aria-label="终点"]', element => (element as HTMLInputElement).value), train.destination);
    assert.equal(await page.$eval('.modal-primary-btn', element => (element as HTMLButtonElement).disabled), false);
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
    await closeStaticServer(staticServer.server);
  }
});
