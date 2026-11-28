/** 只清理可重建发布产物，保留本地来源、处理中间数据与环境配置。 */
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { resolveRepositoryPaths } from '../config/paths.mts';

export function cleanBuild(root?: string): void {
  fs.rmSync(resolveRepositoryPaths(root).build, { recursive: true, force: true });
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) cleanBuild();
