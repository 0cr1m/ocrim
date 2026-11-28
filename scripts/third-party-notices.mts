/** 从实际打包模块收集许可；不读取用户数据，不把工具链依赖一并宣称为浏览器代码。 */
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import type { Plugin } from 'vite';

interface DependencyPackage {
  name: string;
  version: string;
  license?: string;
  dependencies?: Record<string, string>;
}

export interface NoticeOptions {
  staticResources?: boolean;
  serviceWorker?: boolean;
}

const noticeName = /^(?:licen[cs]e|copying|notice)(?:[._-].*)?$/i;
const separator = '\n\n' + '='.repeat(72) + '\n\n';

/** 找到模块所属的实际安装包；嵌套 package.json 没有 name 时继续向上找。 */
function findDependencyDirectory(moduleId: string): string | undefined {
  if (moduleId.startsWith('\0')) return;
  const file = moduleId.split('?', 1)[0]!;
  if (!file.replaceAll('\\', '/').includes('/node_modules/')) return;
  for (let directory = path.dirname(file); directory !== path.dirname(directory); directory = path.dirname(directory)) {
    const metadata = path.join(directory, 'package.json');
    if (fs.existsSync(metadata) && JSON.parse(fs.readFileSync(metadata, 'utf8')).name) return directory;
  }
}

/** 收集当前固定 generateSW 配置的预缓存运行时及其安装依赖，版本以安装包为准。 */
function addServiceWorkerPackages(root: string, directories: Set<string>): void {
  const require = createRequire(path.join(root, 'package.json'));
  const pending = [path.dirname(require.resolve('workbox-precaching/package.json'))];
  const visited = new Set<string>();
  while (pending.length) {
    const directory = pending.pop()!;
    if (visited.has(directory)) continue;
    visited.add(directory);
    directories.add(directory);
    const metadata = JSON.parse(fs.readFileSync(path.join(directory, 'package.json'), 'utf8')) as DependencyPackage;
    const resolveFromPackage = createRequire(path.join(directory, 'package.json'));
    for (const dependency of Object.keys(metadata.dependencies ?? {})) {
      pending.push(path.dirname(resolveFromPackage.resolve(`${dependency}/package.json`)));
    }
  }
}

/** 完整保留所有 LICENSE/COPYING/NOTICE 文件，避免双许可包只被收集到第一份文本。 */
function describePackage(directory: string, moduleIds: Iterable<string>): string {
  const metadata = JSON.parse(fs.readFileSync(path.join(directory, 'package.json'), 'utf8')) as DependencyPackage;
  const files = fs.readdirSync(directory, { withFileTypes: true })
    .filter(entry => entry.isFile() && noticeName.test(entry.name)).map(entry => entry.name).sort();
  if (!files.some(file => /^(?:licen[cs]e|copying)(?:[._-].*)?$/i.test(file))) {
    throw new Error(`Missing license text for bundled dependency ${metadata.name}@${metadata.version}`);
  }
  const notices = new Set<string>();
  for (const moduleId of moduleIds) {
    const file = moduleId.split('?', 1)[0]!;
    if (!file.startsWith(directory + path.sep) || !fs.existsSync(file) || !/\.[cm]?js$/.test(file)) continue;
    const source = fs.readFileSync(file, 'utf8');
    for (const comment of source.matchAll(/\/\*[\s\S]*?\*\//g)) {
      if (/copyright|\(c\).*authors|@license/i.test(comment[0])) notices.add(comment[0]);
    }
  }
  return [
    `${metadata.name}@${metadata.version} (${metadata.license ?? 'see license text'})`,
    ...[...notices].sort(),
    ...files.map(file => `--- ${file} ---\n${fs.readFileSync(path.join(directory, file), 'utf8').trim()}`),
  ].join('\n\n');
}

/** 纯文件收集入口，供打包插件与隔离回归使用；缺失许可时阻止不完整产物发布。 */
export function collectThirdPartyNotices(root: string, moduleIds: Iterable<string>, options: NoticeOptions = {}): string {
  const modules = [...moduleIds];
  const directories = new Set(modules.map(findDependencyDirectory).filter((value): value is string => value !== undefined));
  if (options.serviceWorker) addServiceWorkerPackages(root, directories);
  const sections = [
    'OCRIM third-party notices\n\nThe project license applies to OCRIM code. Third-party software, icons, data and service marks retain their own terms. This file does not grant rights to downloaded or published railway data.',
    ...[...directories].sort().map(directory => describePackage(directory, modules)),
  ];
  const brotli = [...directories].find(directory => path.basename(directory) === 'brotli-dec-wasm');
  if (brotli) {
    const supplemental = fs.readFileSync(path.join(root, 'licenses/brotli-wasm.txt'), 'utf8').trim();
    const snapshotVersion = /^Package: brotli-dec-wasm@([^\s]+)$/m.exec(supplemental)?.[1];
    const installed = JSON.parse(fs.readFileSync(path.join(brotli, 'package.json'), 'utf8')) as DependencyPackage;
    if (installed.version !== snapshotVersion) {
      throw new Error(`Update licenses/brotli-wasm.txt for brotli-dec-wasm@${installed.version}; current verified snapshot is ${snapshotVersion ?? 'missing'}`);
    }
    sections.push(supplemental);
  }
  if (options.staticResources) {
    sections.push(fs.readFileSync(path.join(root, 'THIRD_PARTY_NOTICES.md'), 'utf8').trim());
    for (const file of ['lucide.txt', 'material-design-icons.txt']) {
      sections.push(fs.readFileSync(path.join(root, 'licenses', file), 'utf8').trim());
    }
  }
  return sections.join(separator) + '\n';
}

/** 主构建与 Worker 共用一个模块集合；Worker 自身不输出重复声明。 */
export function createThirdPartyNoticesPlugins(root: string, options: NoticeOptions = {}): {
  main: Plugin;
  worker: () => Plugin[];
} {
  const moduleIds = new Set<string>();
  const collector = (): Plugin => ({
    name: 'ocrim-notice-worker-modules',
    generateBundle(_options, bundle) {
      for (const output of Object.values(bundle)) {
        if (output.type === 'chunk') for (const id of output.moduleIds) moduleIds.add(id);
      }
    },
  });
  return {
    main: {
      name: 'ocrim-third-party-notices',
      apply: 'build',
      buildStart() { moduleIds.clear(); },
      generateBundle: {
        order: 'post',
        handler(_outputOptions, bundle) {
          for (const output of Object.values(bundle)) {
            if (output.type === 'chunk') for (const id of output.moduleIds) moduleIds.add(id);
          }
          this.emitFile({ type: 'asset', fileName: 'THIRD_PARTY_NOTICES.txt', source: collectThirdPartyNotices(root, moduleIds, options) });
          this.emitFile({ type: 'asset', fileName: options.staticResources ? 'LICENSE.txt' : 'LICENSE', source: fs.readFileSync(path.join(root, 'LICENSE'), 'utf8') });
        },
      },
    },
    worker: () => [collector()],
  };
}
