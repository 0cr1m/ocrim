/** TEMP_RAILGO_GEOMETRY：比较当前发布的 OSM/RailGo 车次路径，输出可复查的前 N 名。 */
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import { LOCAL_DIRECTORY, PUBLISHED_DIRECTORY } from '../config/paths.mts';
import { loadCoreFromPublished } from '../preprocess/lib/core-loader.ts';
import { compareTemporaryPolylines, collectTemporaryOsmLines, type TemporaryRailgoComparison } from '../src/presentation/temporaryRailgoComparison.ts';
import type { TrainRecord, WaysMap } from '../core/index.ts';

export interface ComparisonRow extends TemporaryRailgoComparison {
  trainId: string; name: string; from: string; to: string; worstInterval: string;
}
export function rankComparisons(rows: readonly ComparisonRow[]): ComparisonRow[] {
  return [...rows].sort((a, b) => b.p95Meters - a.p95Meters || b.maxMeters - a.maxMeters || a.trainId.localeCompare(b.trainId));
}
function compareTrain(train: TrainRecord, ways: WaysMap, step: number): ComparisonRow | null {
  const reference: unknown = Reflect.get(train, '__temporaryRailgoGeometry');
  if (!train.route || !reference || typeof reference !== 'object' || !('projection' in reference) || reference.projection !== 'EPSG:3857'
    || !('coordinates' in reference) || !Array.isArray(reference.coordinates)) return null;
  const metrics = compareTemporaryPolylines(collectTemporaryOsmLines(train.route.paths, ways), reference.coordinates, step);
  if (!metrics) return null;
  const interval = metrics.worst.intervalIndex;
  return { ...metrics, trainId: train.id, name: train.name, from: train.stops[0]?.station ?? '', to: train.stops.at(-1)?.station ?? '',
    worstInterval: `${train.stops[interval]?.station ?? '?'} → ${train.stops[interval + 1]?.station ?? '?'}` };
}
function formatRow(row: ComparisonRow, index: number): string {
  return `| ${index + 1} | ${row.name} | ${row.from} → ${row.to} | ${(row.p95Meters / 1000).toFixed(2)} | ${(row.meanMeters / 1000).toFixed(2)} | ${(row.maxMeters / 1000).toFixed(2)} | ${row.coverage50Percent.toFixed(1)}% | ${row.worstInterval} | ${(row.endpointGapMeters / 1000).toFixed(2)} |`;
}
export async function runComparison(args: string[]): Promise<void> {
  const { values } = parseArgs({ args, options: {
    'published-dir': { type: 'string', default: PUBLISHED_DIRECTORY },
    output: { type: 'string', default: `${LOCAL_DIRECTORY}/reports/railgo-comparison` },
    limit: { type: 'string', default: '30' }, 'sample-step': { type: 'string', default: '100' },
    'refine-step': { type: 'string', default: '20' },
  } });
  const limit = Number(values.limit), step = Number(values['sample-step']), refine = Number(values['refine-step']);
  if (!Number.isInteger(limit) || limit < 1 || !Number.isFinite(step) || step <= 0 || !Number.isFinite(refine) || refine <= 0 || refine > step) {
    throw new Error('limit 必须为正整数，采样间距必须为正数且 refine-step 不大于 sample-step。');
  }
  const published = path.resolve(values['published-dir']);
  const manifest = JSON.parse(fs.readFileSync(path.join(published, 'data-manifest.json'), 'utf8'));
  const core = await loadCoreFromPublished({ baseDir: published });
  const rows: ComparisonRow[] = [];
  const skipped: Array<{ id: string; reason: string }> = [];
  const started = Date.now();
  let eligible = 0;
  for (const train of core.trains?.trainsMap.values() ?? []) {
    if (train.network !== 'CR') continue;
    eligible += 1;
    try {
      const row = compareTrain(train, core.rail.waysMap, step);
      if (row) rows.push(row);
      else skipped.push({ id: train.id, reason: '没有两条可比较的路径' });
    } catch (error) { skipped.push({ id: train.id, reason: error instanceof Error ? error.message : String(error) }); }
    if (eligible % 100 === 0) console.log(`TEMP_RAILGO_GEOMETRY：已检查 ${eligible} 个 CR 车次，可比较 ${rows.length}，耗时 ${((Date.now() - started) / 1000).toFixed(1)}s。`);
  }
  const coarse = rankComparisons(rows);
  if (coarse.length === 0) throw new Error('当前发布数据没有可比较的 RailGo 路径。');
  const cutoff = coarse[Math.min(limit, coarse.length) - 1]!.p95Meters;
  // 等距中点采样的距离场为 1-Lipschitz：候选带覆盖粗、细采样的误差，避免只细化初排前 N。
  const candidates = coarse.filter(row => row.p95Meters >= cutoff - step);
  console.log(`TEMP_RAILGO_GEOMETRY：粗排完成，${candidates.length} 个候选按 ${refine}m 细化。`);
  for (const row of candidates) {
    const train = core.trains!.trainsMap.get(row.trainId)!;
    const refined = compareTrain(train, core.rail.waysMap, refine);
    if (refined) Object.assign(row, refined);
  }
  const ranked = rankComparisons(rows);
  const top = ranked.slice(0, limit);
  const output = path.resolve(values.output);
  fs.mkdirSync(output, { recursive: true });
  const date = manifest.assets?.['trains.json']?.metadata?.trainScheduleDate ?? null;
  const metadata = {
    marker: 'TEMP_RAILGO_GEOMETRY', generatedAt: new Date().toISOString(), trainScheduleDate: date,
    publishedDirectory: published, sourceManifest: manifest, eligibleCrTrains: eligible, comparedTrains: rows.length,
    skippedTrains: skipped.length, sampleStepMeters: step, refineStepMeters: refine, refinedCandidates: candidates.length,
    ranking: 'max(P95(OSM→RailGo), P95(RailGo→OSM)) descending',
    locationProjection: 'EPSG:3857',
    distanceModel: 'WGS84 经纬度上的球面大圆距离，地球半径 6371008.8m；不使用 EPSG:3857 平面米数。',
    sampling: '两向按弧长均匀中点采样；平均值取两向均值的平均，P95 取两向较大值，覆盖率取较小值；最大偏差另检查所有顶点。',
    refinedMaxDistanceErrorBoundMeters: refine / 2, coarseMaxDistanceErrorBoundMeters: step / 2,
    worstIntervalAttribution: 'OSM 最大偏差使用实际区间；RailGo 最大偏差按最近 OSM 片段归属区间，偏离很大时仅为定位参考。',
    endpointPolicy: '保留整趟路径，不自动裁去端点不一致的几何；端点差另列，不能据此直接判断 OSM 数据错误。',
  };
  fs.writeFileSync(path.join(output, 'comparison.json'), JSON.stringify({ metadata, top30: top, rankings: ranked, skipped }, null, 2));
  const lines = ['# RailGo / OSM 路径差异前 ' + limit + ' 名', '',
    `数据车次日期：${date}。可比较 ${rows.length} 个 CR 车次，跳过 ${skipped.length} 个；按双向 P95 较大值降序排列。`, '',
    `先以 ${step}m 等距采样比较全量，再对排名边界附近 ${candidates.length} 个候选以 ${refine}m 细化。平均偏差取两个方向均值的平均；P95 取两向较大值；覆盖率取两向较小值。`, '',
    '球面大圆距离以米计；表内距离显示为 km。最大偏差为采样近似，细化后未捕获峰值的理论上界为采样最大值再加 ' + refine / 2 + 'm。', '',
    '**端点差大的记录可能是 RailGo 几何缺失、端点不一致或真实绕行，不代表 OSM 一定有误。RailGo 侧最大偏离区间按最近 OSM 区间归属，远距离时仅供定位。**', '',
    '| 排名 | 车次 | 始发 → 终到 | P95 km | 平均 km | 最大 km | 50m 内覆盖率 | 最大偏差区间 | 端点差 km |',
    '| --- | --- | --- | ---: | ---: | ---: | ---: | --- | ---: |', ...top.map(formatRow), '',
    '## 本轮产物', '', '- comparison.json：来源清单、双向统计、完整排名、最大偏离点与对照点坐标、跳过原因。',
    '- 本文和脚本属于 TEMP_RAILGO_GEOMETRY 临时代码。', ''];
  fs.writeFileSync(path.join(output, 'top30.md'), lines.join('\n'));
  const byMaximum = [...ranked].sort((a, b) => b.maxMeters - a.maxMeters || b.p95Meters - a.p95Meters || a.trainId.localeCompare(b.trainId)).slice(0, limit);
  fs.writeFileSync(path.join(output, 'top30-max.md'), [
    '# 按局部最大偏差排序的前 ' + limit + ' 个车次', '',
    `车次日期：${date}。此榜按最大偏差排序，用于查找局部最严重偏离；主榜 top30.md 按 P95 排序。`,
    `各行使用 20m 或 100m 采样，并额外检查全部顶点；未捕获峰值的误差上界为对应采样间距的一半。端点差异和区间归属解释见主榜。`, '',
    '| 排名 | 车次 | 始发 → 终到 | P95 km | 平均 km | 最大 km | 50m 内覆盖率 | 最大偏差区间 | 端点差 km |',
    '| --- | --- | --- | ---: | ---: | ---: | ---: | --- | ---: |', ...byMaximum.map(formatRow), '',
  ].join('\n'));
  console.log(lines.slice(0, -5).join('\n'));
  console.log(`结果目录：${output}`);
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await runComparison(process.argv.slice(2));
