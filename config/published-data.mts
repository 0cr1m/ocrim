/** 将本地发布数据映射到开发 URL，并复制到生产目录；静态源码位于 src/assets/。 */
import fs from 'node:fs';
import path from 'node:path';
import { normalizePath, type Plugin, type ResolvedConfig } from 'vite';
import { readPublishedDataManifest } from '../scripts/build-contract.mts';
import { LOCAL_DIRECTORY, resolveRepositoryPaths } from './paths.mts';

const viteDefaultDeny = ['.env', '.env.*', '*.{crt,pem,key,p12,pfx,cer,der}', '.npmrc', '.yarnrc.yml', '**/.git/**'];
const privateDirectories = [LOCAL_DIRECTORY, '.local'];

export function publishedDataPlugin(): Plugin {
  let config: ResolvedConfig;
  return {
    name: 'local-published-data',
    config(userConfig, { command }) {
      if (command !== 'serve') return;
      const root = path.resolve(userConfig.root ?? process.cwd());
      const realRoot = fs.existsSync(root) ? fs.realpathSync(root) : root;
      const localDirectories = [...new Set([root, realRoot])].flatMap((directory) =>
        privateDirectories.map((name) => path.join(directory, name)));
      const deny = localDirectories.map((directory) => `${normalizePath(directory).replace(/[!()*?[\]{}]/g, '\\$&')}/**`);
      // Vite 用显式 deny 替换默认规则。只有 data/ 中间件可以读取发布目录。
      return { server: { fs: { deny: userConfig.server?.fs?.deny ? deny : [...viteDefaultDeny, ...deny] } } };
    },
    configResolved(resolved) { config = resolved; },
    configureServer(server) {
      const { local, published } = resolveRepositoryPaths(config.root);
      const base = config.base;
      const prefix = `${base}data/`;
      const relativeCacheDir = normalizePath(path.relative(config.root, config.cacheDir));
      const viteDepsUrlPrefix = relativeCacheDir
        && !relativeCacheDir.startsWith('..')
        && !path.isAbsolute(relativeCacheDir)
        ? `${path.posix.normalize(`/${relativeCacheDir}/deps`)}/`
        : null;
      server.middlewares.use((request, response, next) => {
        const pathname = request.url?.split('?', 1)[0] || '';
        if (!pathname.startsWith(base)) return next();

        let relativeUrl: string;
        try { relativeUrl = decodeURIComponent(pathname.slice(base.length)); }
        catch {
          if (!pathname.startsWith(prefix)) return next();
          response.statusCode = 400; response.end(); return;
        }
        // 先在 URL 层拒绝私有目录，避免静态请求依赖平台的绝对路径匹配；
        // 仅放行 Vite 开发态预构建依赖目录，由后续 transformMiddleware 与 fs.deny 继续约束。
        const projectPath = path.posix.normalize(`/${relativeUrl.replaceAll('\\', '/')}`);
        const topDirectory = projectPath.split('/', 2)[1]?.toLowerCase();
        if (topDirectory && privateDirectories.includes(topDirectory)) {
          if (viteDepsUrlPrefix && projectPath.startsWith(viteDepsUrlPrefix)) return next();
          response.statusCode = 403; response.end(); return;
        }
        if (!pathname.startsWith(prefix)) return next();
        const name = relativeUrl.slice('data/'.length);

        let fd: number | undefined;
        try {
          // 每次请求读取当前清单，发布器切换版本后无需重启开发服务。
          const manifest = fs.lstatSync(local, { throwIfNoEntry: false })?.isDirectory()
            ? readPublishedDataManifest(published) : undefined;
          const isManifest = name === 'data-manifest.json';
          if (!manifest || (!isManifest && !manifest.assets.some((asset) => asset.path === `data/${name}`))) {
            response.statusCode = 404; response.end(); return;
          }
          const file = path.join(published, name);
          const listed = isManifest ? null : fs.lstatSync(file, { throwIfNoEntry: false });
          if (listed !== null && !listed?.isFile()) { response.statusCode = 404; response.end(); return; }
          if (request.method !== 'GET' && request.method !== 'HEAD') {
            response.statusCode = 405; response.end(); return;
          }

          response.setHeader('Cache-Control', 'no-cache');
          if (listed === null) {
            response.setHeader('Content-Type', 'application/json');
            response.setHeader('Content-Length', manifest.manifestBytes.length);
            response.end(request.method === 'HEAD' ? undefined : manifest.manifestBytes);
            return;
          }

          fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0));
          const opened = fs.fstatSync(fd);
          if (!opened.isFile() || opened.dev !== listed.dev || opened.ino !== listed.ino) {
            response.statusCode = 404; response.end(); return;
          }
          response.setHeader('Content-Type', 'application/octet-stream');
          response.setHeader('Content-Length', opened.size);
          response.setHeader('Content-Encoding', 'identity');
          if (request.method === 'HEAD') { response.end(); return; }
          const stream = fs.createReadStream(file, { fd });
          fd = undefined;
          response.once('close', () => { stream.destroy(); });
          stream.on('error', () => response.destroy()).pipe(response);
        } catch (error) {
          const code = (error as NodeJS.ErrnoException).code;
          if (code === 'ENOENT' || code === 'ELOOP') {
            response.statusCode = 404;
          } else {
            response.statusCode = 500;
            server.config.logger.error(error instanceof Error ? error.message : String(error));
          }
          response.end();
        } finally {
          if (fd !== undefined) fs.closeSync(fd);
        }
      });
    },
    writeBundle() {
      const source = resolveRepositoryPaths(config.root).published;
      const manifest = readPublishedDataManifest(source);
      if (!manifest) return;

      const files = manifest.assets.map((asset) => {
        const file = path.join(source, path.basename(asset.path));
        if (!fs.lstatSync(file, { throwIfNoEntry: false })?.isFile()) {
          throw new Error(`数据清单引用的资源必须是常规文件: ${asset.path}`);
        }
        return file;
      });
      const destination = path.resolve(config.root, config.build.outDir, 'data');
      // data/ 由此插件独占，拒绝混入其他静态资源或既有目录。
      fs.mkdirSync(destination);
      files.forEach((file) => fs.copyFileSync(file, path.join(destination, path.basename(file)), fs.constants.COPYFILE_EXCL));
      fs.writeFileSync(path.join(destination, 'data-manifest.json'), manifest.manifestBytes, { flag: 'wx' });
    },
  };
}
