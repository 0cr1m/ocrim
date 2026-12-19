/** Vue 应用构建入口；SW 由独立生成步骤处理，不提供安装入口。 */
import { defineConfig, loadEnv, type ViteDevServer } from 'vite';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import vue from '@vitejs/plugin-vue';
import { ENV_DIRECTORY, WEB_BUILD_DIRECTORY, CACHE_DIRECTORY, STATIC_ASSETS_DIRECTORY, resolveRepositoryPaths } from './paths.mts';
import { publishedDataPlugin } from './published-data.mts';
import {
  injectCloudflareWebAnalytics,
  resolveAppBasePath,
  resolveCloudflareWebAnalyticsToken,
} from '../scripts/build-contract.mts';
import { createThirdPartyNoticesPlugins } from '../scripts/third-party-notices.mts';

/**
 * 功能：让开发与预览服务器按原始字节提供应用自行解压的数据。
 * 输入：Vite 服务器；输出：无；副作用：在静态文件中间件之前设置响应头。
 * 边界：仅匹配显式请求的 .json.br/.bin.br，兼容子路径、查询和旧数据路径。
 * 说明：Vite 的静态服务器按 .br 后缀添加 br 编码；显式 identity 可阻止浏览器提前解压。
 */
function preserveBrotliData(server: Pick<ViteDevServer, 'middlewares'>): void {
  /** 检查请求路径并为数据设置原始传输编码，其他响应继续使用 Vite 默认行为。 */
  server.middlewares.use((request, response, next) => {
    const pathname = request.url?.split('?', 1)[0] || '';
    if (/\.(?:json|bin)\.br$/.test(pathname)) {
      response.setHeader('Content-Encoding', 'identity');
      response.setHeader('Content-Type', 'application/octet-stream');
    }
    next();
  });
}

/** 开发时按纯文本提供许可原文，避免 Vite 把无后缀的 LICENSE 作为模块转换。 */
function serveDevelopmentNotices(server: ViteDevServer): void {
  const resources = new Map([
    [`${server.config.base}LICENSE`, 'LICENSE'],
    [`${server.config.base}THIRD_PARTY_NOTICES.md`, 'THIRD_PARTY_NOTICES.md'],
  ]);
  server.middlewares.use((request, response, next) => {
    const resource = resources.get(request.url?.split('?', 1)[0] || '');
    if (!resource) return next();
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      response.statusCode = 405;
      response.end();
      return;
    }
    const body = fs.readFileSync(path.join(server.config.root, resource));
    response.setHeader('Content-Type', 'text/plain; charset=utf-8');
    response.setHeader('Content-Length', body.length);
    response.setHeader('Cache-Control', 'no-cache');
    response.end(request.method === 'HEAD' ? undefined : body);
  });
}

export default defineConfig(({ mode, command }) => {
  const base = resolveAppBasePath();
  const cartoBasemapKey = command === 'build'
    ? process.env.VUE_APP_CARTO_BASEMAP_API_KEY
    : loadEnv(mode, resolveRepositoryPaths().env, 'VUE_APP_CARTO_BASEMAP_API_KEY').VUE_APP_CARTO_BASEMAP_API_KEY;
  const cloudflareAnalyticsToken = command === 'build'
    ? resolveCloudflareWebAnalyticsToken(process.env.CLOUDFLARE_WEB_ANALYTICS_TOKEN)
    : '';
  const notices = createThirdPartyNoticesPlugins(fileURLToPath(new URL('..', import.meta.url)), { staticResources: true, serviceWorker: true });
  return {
    base,
    publicDir: STATIC_ASSETS_DIRECTORY,
    envDir: command === 'build' ? false : ENV_DIRECTORY,
    cacheDir: `${CACHE_DIRECTORY}/vite`,
    plugins: [vue(), publishedDataPlugin(), notices.main, {
      name: 'cloudflare-web-analytics',
      transformIndexHtml: {
        order: 'post',
        handler(html: string): string {
          return injectCloudflareWebAnalytics(html, cloudflareAnalyticsToken);
        },
      },
    }, {
      name: 'raw-brotli-data',
      configureServer(server) {
        preserveBrotliData(server);
        serveDevelopmentNotices(server);
      },
      configurePreviewServer: preserveBrotliData,
    }],
    worker: { plugins: notices.worker },
    server: { port: 8080, strictPort: true },
    define: {
      'process.env.NODE_ENV': JSON.stringify(command === 'build' ? 'production' : 'development'),
      'process.env.BASE_URL': JSON.stringify(base),
      'process.env.VUE_APP_CARTO_BASEMAP_API_KEY': JSON.stringify(cartoBasemapKey || ''),
      'process.env.VUE_APP_CLOUDFLARE_WEB_ANALYTICS_ENABLED': JSON.stringify(cloudflareAnalyticsToken ? 'true' : ''),
    },
    build: { outDir: WEB_BUILD_DIRECTORY, sourcemap: process.env.GENERATE_SOURCEMAP === 'true' },
  };
});
