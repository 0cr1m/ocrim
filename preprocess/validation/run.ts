/** 三组发布自检共用一次读取、解压及 Core 初始化，按原顺序输出诊断。 */
import { pathToFileURL } from 'node:url';
import type { CoreRuntime } from '../../core/index.ts';
import { loadCoreFromPublished } from '../lib/core-loader.ts';
import { runSelfCheck1 } from './self-check1.ts';
import { runSelfCheck2 } from './self-check2.ts';
import { runSelfCheck3 } from './self-check3.ts';

type ValidationCheck = (core: CoreRuntime) => void | Promise<void>;

/** 读取或检查失败时直接停止；诊断告警继续由各检查输出，不改变数据。 */
export async function runValidation(
  loadCore: () => Promise<CoreRuntime> = loadCoreFromPublished,
  checks: readonly ValidationCheck[] = [runSelfCheck1, runSelfCheck2, runSelfCheck3],
): Promise<void> {
  const core = await loadCore();
  for (const check of checks) await check(core);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await runValidation();
}
