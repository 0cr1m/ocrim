/** TEMP_RAILGO_GEOMETRY：折线对照的地面距离、双向统计、空间索引与排名。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { compareTemporaryPolylines, collectTemporaryOsmLines, type ComparisonLine } from '../src/presentation/temporaryRailgoComparison.ts';
import { rankComparisons, type ComparisonRow } from '../scripts/compare-railgo-routes.mts';
import type { Coord2D, MWay } from '../core/index.ts';
const project = (lon: number, lat: number): Coord2D => [6378137 * lon * Math.PI / 180,
  6378137 * Math.asinh(Math.tan(lat * Math.PI / 180))];
const line = (coordinates: Coord2D[], intervalIndex = 0): ComparisonLine => ({ coordinates, intervalIndex });

test('comparison is insensitive to vertex density and reverse storage direction', () => {
  const a = [project(0, 0), project(0.02, 0)];
  const b = [a[1]!, project(0.015, 0), project(0.003, 0), a[0]!];
  const metrics = compareTemporaryPolylines([line(a)], b, 25)!;
  assert.ok(metrics.maxMeters < 0.001);
  assert.ok(metrics.meanMeters < 0.001);
  assert.equal(metrics.coverage25Percent, 100);
  assert.equal(metrics.endpointGapMeters, 0);
  assert.ok(Math.abs(metrics.osmLengthKm - metrics.railgoLengthKm) < 1e-8);
});

test('comparison uses ground distance at high latitude rather than Mercator planar meters', () => {
  const a = [project(0, 60), project(0.02, 60)];
  const b = [project(0, 60.001), project(0.02, 60.001)];
  const metrics = compareTemporaryPolylines([line(a)], b, 20)!;
  assert.ok(Math.abs(metrics.meanMeters - 111.195) < 0.2);
  assert.ok(Math.abs(metrics.p95Meters - 111.195) < 0.2);
  assert.ok(Math.abs(a[0]![1] - b[0]![1]) > 220, 'input projection has approximately double the ground scale');
  assert.equal(metrics.coverage100Percent, 0);
});

test('opposite directions are reported separately so a partial path cannot claim full coverage', () => {
  const a = [project(0, 0), project(0.01, 0)];
  const b = [project(0, 0), project(0.02, 0)];
  const metrics = compareTemporaryPolylines([line(a)], b, 10)!;
  assert.equal(metrics.osmToRailgo.coverage50Percent, 100);
  assert.ok(metrics.railgoToOsm.coverage50Percent < 55);
  assert.equal(metrics.coverage50Percent, metrics.railgoToOsm.coverage50Percent);
  assert.ok(metrics.maxMeters > 1110 && metrics.maxMeters < 1113);
  assert.ok(metrics.p95Meters > 990);
  assert.ok(metrics.endpointGapMeters > 1110);
});

test('a local detour has a worst interval and a lower whole-route P95', () => {
  const a = [line([project(0, 0), project(0.01, 0)], 0), line([project(0.01, 0), project(0.1, 0)], 1)];
  const b = [project(0, 0), project(0.005, 0.005), project(0.01, 0), project(0.1, 0)];
  const metrics = compareTemporaryPolylines(a, b, 20)!;
  assert.ok(metrics.maxMeters > 550);
  assert.ok(metrics.p95Meters < metrics.maxMeters);
  assert.ok(metrics.meanMeters < metrics.p95Meters);
  assert.equal(metrics.worst.intervalIndex, 0);
  assert.equal(metrics.worst.source, 'railgo');
  assert.ok(metrics.worst.point[1] > metrics.worst.nearest[1]);
});

test('disconnected OSM pieces do not gain an invented straight joining segment', () => {
  const a = [line([project(0, 0), project(0.01, 0)], 0), line([project(0.99, 0), project(1, 0)], 1)];
  const metrics = compareTemporaryPolylines(a, [project(0, 0), project(1, 0)], 500)!;
  assert.ok(metrics.maxMeters > 54000);
  assert.equal(metrics.osmToRailgo.coverage50Percent, 100);
  assert.ok(metrics.railgoToOsm.coverage50Percent < 5);
});

test('nearest arc matching covers long segments and arc interiors beyond endpoint bounds', () => {
  const long = [project(-20, 60), project(20, 60)];
  const metrics = compareTemporaryPolylines([line(long)], long, 10000)!;
  assert.ok(metrics.maxMeters < 0.001);
  assert.ok(metrics.p95Meters < 0.001);
});

test('empty, degenerate and invalid comparison inputs are handled explicitly', () => {
  const valid = [project(0, 0), project(0.01, 0)];
  assert.equal(compareTemporaryPolylines([], valid), null);
  assert.equal(compareTemporaryPolylines([line([valid[0]!, valid[0]!])], valid), null);
  assert.throws(() => compareTemporaryPolylines([line(valid)], valid, 0), /采样间距/);
  assert.throws(() => compareTemporaryPolylines([line(valid)], [[NaN, 0], [1, 2]]), /坐标/);
});

test('OSM segment collection respects traversal direction, keeps leg indexes and skips node path items', () => {
  const ways = new Map<number, MWay>([[7, { tags: {}, len: 1, endpos: [[0, 0], [1, 0]], ways: [
    { tag: 'N', nodes: [[1, 1], [2, 2]] }, { tag: 'B', nodes: [[2, 2], [3, 3]] },
  ] }]]);
  assert.deepEqual(collectTemporaryOsmLines([[[0, 2], [7, 1], [1, 2]]], ways), [
    line([[3, 3], [2, 2]], 0), line([[2, 2], [1, 1]], 0),
  ]);
  assert.throws(() => collectTemporaryOsmLines([[[99, 0]]], ways), /找不到 OSM way/);
});

test('ranking is descending P95, then maximum, and keeps the caller order unchanged', () => {
  const metrics = compareTemporaryPolylines([line([project(0, 0), project(0.01, 0)])], [project(0, 0), project(0.01, 0)])!;
  const make = (trainId: string, p95Meters: number, maxMeters: number): ComparisonRow => ({ ...metrics, trainId, name: trainId,
    from: '甲', to: '乙', worstInterval: '甲 → 乙', p95Meters, maxMeters });
  const rows = [make('C', 10, 1000), make('B', 20, 30), make('A', 20, 40)];
  assert.deepEqual(rankComparisons(rows).map(row => row.trainId), ['A', 'B', 'C']);
  assert.deepEqual(rows.map(row => row.trainId), ['C', 'B', 'A']);
});
