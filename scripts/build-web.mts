/** 使用同一环境顺序执行 Vite、SW 生成与校验，不依赖 shell 的变量赋值语法。 */
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { parseArgs } from 'node:util';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { REPOSITORY_ROOT } from '../config/paths.mts';

/** 显式开关覆盖环境；默认构建保留 GENERATE_SOURCEMAP 的既有行为。 */
export function resolveBuildSourcemap(args: string[], environmentValue?: string): boolean {
  const { values } = parseArgs({ args, options: {
    sourcemap: { type: 'boolean', default: false },
    'no-sourcemap': { type: 'boolean', default: false },
  } });
  if (values.sourcemap && values['no-sourcemap']) {
    throw new Error('--sourcemap and --no-sourcemap cannot be combined.');
  }
  return values.sourcemap || (!values['no-sourcemap'] && environmentValue === 'true');
}

/** 任一步失败即停止，所有子进程通过 Node 执行，以兼容 npm 的 Windows 入口。 */
function buildWeb(): void {
  const sourcemap = resolveBuildSourcemap(process.argv.slice(2), process.env.GENERATE_SOURCEMAP);
  const environment = { ...process.env, GENERATE_SOURCEMAP: String(sourcemap) };
  const viteCli = path.join(path.dirname(fileURLToPath(import.meta.resolve('vite/package.json'))), 'bin/vite.js');
  const steps = [
    [viteCli, 'build', '--config', path.join(REPOSITORY_ROOT, 'config/vite.config.mts')],
    ...['generate-service-worker.mts', 'check-service-worker-build.mts'].map((script) => [
      '--import', import.meta.resolve('tsx'), path.join(REPOSITORY_ROOT, 'scripts', script),
    ]),
  ];
  for (const args of steps) {
    const result = spawnSync(process.execPath, args, {
      cwd: REPOSITORY_ROOT, env: environment, stdio: 'inherit',
    });
    if (result.error) throw result.error;
    if (result.status !== 0) {
      process.exitCode = result.status ?? 1;
      return;
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) buildWeb();
