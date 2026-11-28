import { resolveRepositoryPaths } from '../config/paths.mts';
/** Vite 产物完成后生成 Workbox SW；配置和验证失败均中止构建链。 */
import { generateSW } from 'workbox-build';
import { createServiceWorkerOptions, resolveAppBasePath } from './build-contract.mts';

const directory = resolveRepositoryPaths().web;
const { count, size, warnings } = await generateSW(createServiceWorkerOptions(
  directory,
  resolveAppBasePath(),
  process.env.GENERATE_SOURCEMAP === 'true',
));
if (warnings.length) throw new Error(`Service Worker generation failed: ${warnings.join('\n')}`);
console.log(`Generated Service Worker: ${count} precached files, ${(size / 1024 / 1024).toFixed(1)} MiB.`);
