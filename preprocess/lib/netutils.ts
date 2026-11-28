import axios from 'axios';

interface FetchUrlOptions {
  maxAttempts?: number;
  requestDelayMs?: number;
  initialRetryDelayMs?: number;
  maxRetryDelayMs?: number;
  timeoutMs?: number;
}

/**
 * 函数：sleep
 * 输入：
 * - ms: number
 * 输出：
 * - 返回值: Promise<void>
 */
async function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

const headers = {
  "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/58.0.3029.110 Safari/537.3"
};

const httpClient = axios.create();

/** HTTP 只需要状态和响应数据，不向调用方暴露可变 Axios 客户端。 */
export interface HttpResponse { status: number; data: unknown }
export interface FetchUrlDependencies {
  request?: (url: string, options: { headers: Record<string, string>; timeout: number }) => Promise<HttpResponse>;
  wait?: (ms: number) => Promise<void>;
  log?: (message: string) => void;
}

/**
 * 函数：fetchUrl
 * 输入：
 * - url: string
 * - options: 重试次数、请求间隔、退避上限与单次请求超时
 * 输出：
 * - 返回值: Promise<HttpResponse>；失败重试耗尽时抛错。
 * 副作用：执行请求、等待和日志，均可按本次调用注入；不修改共享客户端。
 */
export async function fetchUrl(url: string, options: FetchUrlOptions = {}, dependencies: FetchUrlDependencies = {}): Promise<HttpResponse> {
  const request = dependencies.request ?? ((address, config) => httpClient.get(address, config));
  const wait = dependencies.wait ?? sleep;
  const log = dependencies.log ?? console.log;
  log(`Fetching ${url}`);
  const maxAttempts = Math.max(1, Math.floor(options.maxAttempts ?? 8));
  const requestDelayMs = Math.max(0, options.requestDelayMs ?? 300);
  const maxRetryDelayMs = Math.max(0, options.maxRetryDelayMs ?? 60000);
  const timeoutMs = Math.max(1, options.timeoutMs ?? 60000);
  let delay = Math.max(0, options.initialRetryDelayMs ?? 10000);
  let lastError = '未知网络错误';

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      await wait(requestDelayMs);
      const res = await request(url, { headers, timeout: timeoutMs });

      if (res.status === 200) {
        return res;
      } else {
        lastError = `HTTP ${res.status}`;
      }
    } catch (e: unknown) {
      lastError = e instanceof Error ? e.message : String(e);
    }

    if (attempt >= maxAttempts) break;
    log(`Error: ${lastError}; attempt ${attempt}/${maxAttempts}, retry in ${delay / 1000}s`);
    await wait(delay);
    delay = Math.min(delay + 10000, maxRetryDelayMs);
  }

  throw new Error(`获取 ${url} 失败：已尝试 ${maxAttempts} 次；最后错误：${lastError}`);
}
