import { resolveRepositoryPaths } from '../config/paths.mts';
/** 本地真实数据的五轮生产启动对照；外部底图请求不参与测量。 */
import fs from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import puppeteer from 'puppeteer';

declare global {
  interface Window {
    __startup: {
      phases: Array<{ ms: number; text: string }>;
      longTasks: Array<{ start: number; ms: number }>;
      dragFrames: number[];
      mapRevealedMs: number | null;
      mapUsableMs: number | null;
    };
  }
}

type Result = {
  target: string;
  mode: string;
  sample: number;
  mapMs: number;
  mapUsableMs: number;
  readyMs: number;
  maxPostMapTask: number;
  maxStartupTask: number;
  dragLatency: number;
  dragMoves: number;
  dragSamples: number;
  roundtripLatency: number;
  interactive: boolean;
};

const baseline = process.env.STARTUP_BASELINE;
const output = process.env.STARTUP_OUTPUT || path.join(tmpdir(), 'ocrim-startup-benchmark-results.json');
const sampleCount = Number(process.env.STARTUP_SAMPLES || 5);
const selected = process.env.STARTUP_TARGET || 'both';
const measureDrag = process.env.STARTUP_DRAG === '1';
const modes = process.env.STARTUP_MODES?.split(',') || ['normal', 'cpu4', 'offline'];
if (!Number.isInteger(sampleCount) || sampleCount < 1) throw new Error('STARTUP_SAMPLES must be a positive integer');
if (modes.some(mode => !['normal', 'cpu4', 'offline'].includes(mode))) throw new Error('Unknown STARTUP_MODES');
if (!['both', 'current', 'baseline'].includes(selected)) throw new Error('Unknown STARTUP_TARGET');
if (selected === 'baseline' && !baseline) throw new Error('STARTUP_BASELINE is required');

const results: Result[] = [];
const contentTypes: Record<string, string> = {
  '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css',
  '.json': 'application/json', '.wasm': 'application/wasm', '.br': 'application/octet-stream',
  '.svg': 'image/svg+xml',
};
const browser = await puppeteer.launch({
  headless: true,
  executablePath: process.env.PUPPETEER_EXECUTABLE_PATH || await puppeteer.executablePath(),
});

/** 每个样本使用独立页面和缓存；测量完成后立即释放上下文。 */
async function measureStartup(origin: string, target: string, mode: string, sample: number): Promise<void> {
  const context = await browser.createBrowserContext();
  try {
    const page = await context.newPage();
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error instanceof Error ? error.message : String(error)));
    await page.setViewport({ width: 375, height: 812, isMobile: true, hasTouch: true });
    await page.setRequestInterception(true);
    page.on('request', request => {
      const allowed = request.url().startsWith(origin) || request.url().startsWith('data:') || request.url().startsWith('blob:');
      void (allowed ? request.continue() : request.abort()).catch(() => undefined);
    });
    await page.evaluateOnNewDocument(() => {
      window.__startup = { phases: [], longTasks: [], dragFrames: [], mapRevealedMs: null, mapUsableMs: null };
      let last = '';
      let sawOverlay = false;
      new MutationObserver(() => {
        const text = document.querySelector('#global-loading-status')?.textContent || '';
        if (text !== last) {
          last = text;
          window.__startup.phases.push({ ms: performance.now(), text });
        }
        const overlay = document.querySelector('.global-loading-overlay');
        if (overlay) sawOverlay = true;
        if (sawOverlay && !overlay && document.querySelector('.search-input-trigger')
          && window.__startup.mapRevealedMs === null) {
          window.__startup.mapRevealedMs = performance.now();
          requestAnimationFrame(() => { window.__startup.mapUsableMs = performance.now(); });
        }
      }).observe(document, { subtree: true, childList: true, characterData: true });
      new PerformanceObserver(list => {
        window.__startup.longTasks.push(...list.getEntries().map(entry => ({ start: entry.startTime, ms: entry.duration })));
      }).observe({ type: 'longtask', buffered: true });
    });
    const cdp = await page.createCDPSession();
    if (mode === 'offline') {
      await page.goto(origin, { waitUntil: 'domcontentloaded' });
      await page.waitForFunction(() => document.querySelector('.search-input-trigger')
        && !document.querySelector('.global-loading-overlay') && !document.querySelector('.train-loading-notice'), { timeout: 90_000 });
      await page.evaluate(async () => { await navigator.serviceWorker.ready; });
      // 首次页面不必被接管；已激活的 SW 会控制下一次离线导航。
      await page.setOfflineMode(true);
      page.removeAllListeners('request');
      await page.setRequestInterception(false);
    }
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: mode === 'normal' ? 1 : 4 });
    const navigation = await page.goto(origin, { waitUntil: 'domcontentloaded' });
    if (mode === 'offline' && !navigation?.fromServiceWorker()) throw new Error('Offline navigation did not use the Service Worker');
    await page.waitForFunction(() => document.querySelector('.search-input-trigger')
      && !document.querySelector('.global-loading-overlay'), { timeout: 90_000 });
    const drag: number[] = [];
    // 基线也可能支持地图先开放；两版均等待后台车次完成，旧版没有通知条时直接通过。
    {
      // 持续拖拽至后台任务结束，分别记录浏览器下一帧响应和 CDP 往返。
      if (measureDrag) {
        await page.mouse.move(220, 450);
        await page.mouse.down();
        await page.evaluate(() => {
          // pointerdown 已安装 OL 的 document 拖拽监听；在其后注册，帧回调排在地图绘制之后。
          document.addEventListener('pointermove', event => {
            if (!(event.buttons & 1) || !(event.target instanceof Node) || !document.getElementById('map')!.contains(event.target)) return;
            const start = event.timeStamp;
            requestAnimationFrame(() => {
              window.__startup.dragFrames.push(performance.now() - start);
            });
          });
        });
        const dragDeadline = performance.now() + 90_000;
        let pending = true;
        for (let index = 0; index < 12 || pending; index++) {
          const start = performance.now();
          await page.mouse.move(220 + (index % 2 ? 10 : -10), 450 + index % 100);
          pending = await page.evaluate(() => new Promise<boolean>(resolve => requestAnimationFrame(() => resolve(
            Boolean(document.querySelector('.train-loading-notice') && !document.querySelector('.train-loading-notice.is-error'))
          ))));
          drag.push(performance.now() - start);
          if (performance.now() > dragDeadline) throw new Error('Background trains did not finish within 90 seconds');
        }
        await page.mouse.up();
        await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => setTimeout(resolve, 0))));
      }
      await page.waitForFunction(() => !document.querySelector('.train-loading-notice')
        || document.querySelector('.train-loading-notice.is-error'), { timeout: 90_000 });
      const error = await page.$eval('body', element => element.querySelector('.train-loading-notice.is-error')?.textContent || '');
      if (error) throw new Error(error);
    }
    await page.waitForFunction(() => window.__startup.mapUsableMs !== null, { timeout: 90_000 });
    const metrics = await page.evaluate(() => {
      const map = performance.getEntriesByName('ocrim-map-ready')[0]?.startTime
        || window.__startup.phases.find(phase => phase.text === '正在加载列车数据...')?.ms;
      const ready = performance.getEntriesByName('ocrim-trains-ready')[0]?.startTime
        || window.__startup.phases.find(phase => phase.text === '所有数据加载完成')?.ms || window.__startup.mapRevealedMs;
      if (map === undefined) throw new Error('Map readiness metric missing');
      if (ready === null || window.__startup.mapUsableMs === null) throw new Error('Visible readiness metric missing');
      return {
        mapMs: Math.round(map), mapUsableMs: Math.round(window.__startup.mapUsableMs), readyMs: Math.round(ready),
        maxPostMapTask: Math.round(Math.max(0, ...window.__startup.longTasks
          .filter(task => task.start >= map && task.start < ready).map(task => task.ms))),
        maxStartupTask: Math.round(Math.max(0, ...window.__startup.longTasks
          .filter(task => task.start < ready).map(task => task.ms))),
        dragLatency: Math.round(Math.max(0, ...window.__startup.dragFrames)),
        dragSamples: window.__startup.dragFrames.length,
      };
    });
    if (errors.length) throw new Error(errors.join('\n'));
    if (measureDrag && metrics.dragSamples === 0) throw new Error('No browser drag events were observed');
    const result = { target, mode, sample, interactive: measureDrag, ...metrics, dragMoves: drag.length, roundtripLatency: Math.round(Math.max(0, ...drag)) };
    results.push(result);
    console.log(JSON.stringify(result));
    fs.writeFileSync(output, JSON.stringify(results, null, 2));
  } finally {
    await context.close();
  }
}

const servers: Array<{ target: string; origin: string; server: http.Server }> = [];
try {
  const builds: Array<[string, string]> = [];
  if (baseline) builds.push(['baseline', path.resolve(baseline)]);
  builds.push(['current', path.resolve(process.env.STARTUP_CURRENT || resolveRepositoryPaths().web)]);
  for (const [target, root] of builds) {
    if (selected !== 'both' && selected !== target) continue;
    const server = http.createServer((request, response) => {
      let pathname: string;
      try {
        pathname = decodeURIComponent(new URL(request.url || '/', 'http://localhost').pathname);
      } catch {
        response.writeHead(400); response.end(); return;
      }
      const file = path.join(root, pathname === '/' ? 'index.html' : pathname);
      const relativeFile = path.relative(root, file);
      if (!relativeFile || relativeFile === '..' || relativeFile.startsWith(`..${path.sep}`)
        || path.isAbsolute(relativeFile) || !fs.existsSync(file)) {
        response.writeHead(404); response.end(); return;
      }
      const stat = fs.statSync(file, { throwIfNoEntry: false });
      if (!stat?.isFile()) {
        response.writeHead(404); response.end(); return;
      }
      response.writeHead(200, {
        'Content-Type': contentTypes[path.extname(file)] || 'application/octet-stream',
        'Content-Length': stat.size,
      });
      const stream = fs.createReadStream(file);
      stream.on('error', () => response.destroy());
      stream.pipe(response);
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Local benchmark listener is unavailable');
    servers.push({ target, origin: `http://127.0.0.1:${address.port}`, server });
  }
  // 相邻样本交替先后顺序，减小机器温度和负载漂移造成的偏差。
  for (const mode of modes) {
    for (let sample = 0; sample < sampleCount; sample++) {
      const order = sample % 2 ? [...servers].reverse() : servers;
      for (const { origin, target } of order) await measureStartup(origin, target, mode, sample);
    }
  }
} finally {
  await Promise.all(servers.map(({ server }) => new Promise<void>(resolve => server.close(() => resolve()))));
  await browser.close();
}
