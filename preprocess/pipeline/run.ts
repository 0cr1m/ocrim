/** 预处理入口只编排来源下载、六阶段处理与发布后路线自检。 */
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawn } from 'node:child_process';
import { readdirSync, rmSync } from 'node:fs';
import { constants } from 'node:os';
import { join } from 'node:path';
import { PROJECTS_DIRECTORY } from '../../config/paths.mts';
import { resolvePipelineOptions, inspectProject, getMissingPreprocessInputs, formatMissingPreprocessInputs, terminalSupportsColor } from '../lib/interactive-options.ts';
import { PIPELINE_USAGE } from '../lib/pipeline-options.ts';

const intermediateFiles = new Set([
  'data-process-1.json',
  'data-process-2.json',
  'data-process-2-near-points-different-ways.json',
  'data-process-3.json',
  'data-process-4.json',
  'data-process-5.json',
  'trains-1.json',
]);

function cleanIntermediates(projectname: string): void {
  const directory = join(PROJECTS_DIRECTORY, projectname);
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    // 原子写入被中断时，可能留下以 UUID 命名的同目录临时文件。
    const name = entry.name.replace(/\.[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\.tmp$/, '');
    if (intermediateFiles.has(name) && (entry.isFile() || entry.isSymbolicLink())) {
      rmSync(join(directory, entry.name), { force: true });
    }
  }
}

function runStage(args: string[]): Promise<number> {
  const child = spawn(process.execPath, args, { stdio: 'inherit' });
  return new Promise((resolve, reject) => {
    const interrupt = () => child.kill('SIGINT');
    const terminate = () => child.kill('SIGTERM');
    process.on('SIGINT', interrupt);
    process.on('SIGTERM', terminate);
    child.once('error', reject);
    child.once('close', (code, signal) => {
      process.off('SIGINT', interrupt);
      process.off('SIGTERM', terminate);
      resolve(code ?? (signal ? 128 + constants.signals[signal] : 1));
    });
  });
}

/**
 * 功能：按选择下载数据，或顺序运行处理阶段 0～5 和发布后自检。
 * 输入：命令行项目参数；无参数时通过交互菜单选择操作。
 * 输出：全部完成时正常退出，任一阶段失败时以非零状态退出。
 * 边界与异常：处理前列出缺失输入；子进程启动失败时抛出错误。
 * 副作用：子进程继承工作目录和终端，读取项目输入并发布数据，默认清理项目中间文件。
 */
async function runPipeline(): Promise<void> {
  const commandArgs = process.argv.slice(2);
  if (commandArgs.includes('--help')) {
    console.log(`${PIPELINE_USAGE}\n  --keep-intermediate  Keep intermediate files from all processing stages.\n  --railgo-comparison  Include RailGo reference geometry for route comparison (default: off).`);
    return;
  }
  const interactive = commandArgs.length === 0
    || (commandArgs.length === 1 && /^--brotli-quality=(9|11)$/.test(commandArgs[0]!));
  let previousProject: string | undefined;
  while (true) {
    const options = await resolvePipelineOptions(commandArgs, previousProject);
    if (!options) return;
    const { projectname, quality, keepIntermediate } = options;
    const downloads = [
      ...(options.downloadOsm ? ['../download/download-OSM-osmium.ts'] : []),
      ...(options.downloadCr ? [`../download/download-CR-${options.downloadCr}.ts`] : []),
      ...(options.downloadTr ? ['../download/download-TR.ts'] : []),
    ];
    const stages = [
      ...downloads,
      ...(options.downloadOnly ? [] : [
        ...Array.from({ length: 6 }, (_, index) => `data-process-${index}.ts`),
        '../validation/self-check1.ts',
      ]),
    ];
    let processingStarted = false;
    try {
      for (const stage of stages) {
        if (stage === 'data-process-0.ts') {
          const missing = getMissingPreprocessInputs(inspectProject(projectname));
          if (missing.length > 0) {
            console.error(formatMissingPreprocessInputs(missing, terminalSupportsColor(process.stderr.isTTY)));
            process.exitCode = 1;
            return;
          }
          processingStarted = true;
        }
        const args = ['--import', import.meta.resolve('tsx'), fileURLToPath(new URL(stage, import.meta.url))];
        if (stage !== '../validation/self-check1.ts') args.push(`--projectname=${projectname}`);
        if (stage.includes('download-CR-') || stage === '../download/download-TR.ts') {
          args.push(`--train-date=${options.trainDate}`);
        }
        if (stage.startsWith('../download/') && options.refresh) args.push('--refresh');
        if (stage === '../download/download-OSM-osmium.ts') {
          if (options.osmiumSkipDownload) args.push('--skip-download');
          if (options.osmiumForce) args.push('--force');
        }
        if (stage === 'data-process-5.ts') {
          args.push(`--brotli-quality=${quality}`);
          if (options.railgoComparison) args.push('--railgo-comparison');
        }
        const status = await runStage(args);
        if (status !== 0) {
          process.exitCode = status;
          return;
        }
      }
    } finally {
      if (processingStarted && !keepIntermediate) cleanIntermediates(projectname);
    }
    if (!interactive || !options.downloadOnly) return;
    previousProject = projectname;
  }
}

/** 判断当前文件是否由 CLI 直接执行，导入时不启动流水线。 */
function isMainModule(): boolean {
  return process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;
}

if (isMainModule()) await runPipeline();
