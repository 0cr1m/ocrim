/** Node 工具共用的磁盘布局；浏览器资源仍使用 data/ URL，Core 不依赖这些路径。 */
import path from 'node:path';

export const LOCAL_DIRECTORY = 'local';
export const PROJECTS_DIRECTORY = `${LOCAL_DIRECTORY}/projects`;
export const PUBLISHED_DIRECTORY = `${LOCAL_DIRECTORY}/published`;
export const ENV_DIRECTORY = `${LOCAL_DIRECTORY}/env`;
export const CACHE_DIRECTORY = `${LOCAL_DIRECTORY}/cache`;
export const STATIC_ASSETS_DIRECTORY = 'src/assets';
export const BUILD_DIRECTORY = 'build';
export const WEB_BUILD_DIRECTORY = `${BUILD_DIRECTORY}/web`;
export const CORE_BUILD_DIRECTORY = `${BUILD_DIRECTORY}/core`;
export const REPOSITORY_ROOT = path.resolve(import.meta.dirname, '..');

/** 显式 root 供隔离测试使用；预处理的相对目录常量保留以当前工作目录运行的能力。 */
export function resolveRepositoryPaths(root = REPOSITORY_ROOT) {
  return {
    root,
    local: path.resolve(root, LOCAL_DIRECTORY),
    projects: path.resolve(root, PROJECTS_DIRECTORY),
    published: path.resolve(root, PUBLISHED_DIRECTORY),
    env: path.resolve(root, ENV_DIRECTORY),
    cache: path.resolve(root, CACHE_DIRECTORY),
    assets: path.resolve(root, STATIC_ASSETS_DIRECTORY),
    build: path.resolve(root, BUILD_DIRECTORY),
    web: path.resolve(root, WEB_BUILD_DIRECTORY),
    core: path.resolve(root, CORE_BUILD_DIRECTORY),
  };
}
