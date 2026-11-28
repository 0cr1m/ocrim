/** TEMP_RAILGO_GEOMETRY：临时路径对照；球面距离避免 Web Mercator 米数的纬度缩放。 */
import type { Coord2D, MWay, RoutePathItem } from '../../core/index.ts';

type Vector = [number, number, number];
export interface ComparisonLine { coordinates: readonly (readonly [number, number])[]; intervalIndex: number }
interface Segment { a: Vector; b: Vector; normal: Vector; normalSquared: number; dot: number; angle: number; length: number; intervalIndex: number; start: Coord2D; end: Coord2D; bounds: number[] }
interface TreeNode { bounds: number[]; segments?: Segment[]; left?: TreeNode; right?: TreeNode }
export interface DirectionComparison {
  meanMeters: number; p95Meters: number; maxMeters: number; sampleCount: number;
  coverage25Percent: number; coverage50Percent: number; coverage100Percent: number;
}
export interface TemporaryRailgoComparison {
  sampleStepMeters: number; meanMeters: number; p95Meters: number; maxMeters: number;
  coverage25Percent: number; coverage50Percent: number; coverage100Percent: number;
  osmLengthKm: number; railgoLengthKm: number; endpointGapMeters: number;
  osmToRailgo: DirectionComparison; railgoToOsm: DirectionComparison;
  worst: { source: 'osm' | 'railgo'; intervalIndex: number; point: Coord2D; nearest: Coord2D; segment: [Coord2D, Coord2D] };
}
const EARTH_RADIUS = 6371008.8;
const MERCATOR_RADIUS = 6378137;
const clamp = (value: number) => Math.max(-1, Math.min(1, value));
const squared = (a: Vector, b: Vector) => (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2;
const dot = (a: Vector, b: Vector) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const meters = (chordSquared: number) => 2 * EARTH_RADIUS * Math.asin(Math.min(1, Math.sqrt(Math.max(0, chordSquared)) / 2));
function toSphere(point: readonly [number, number]): Vector {
  const longitude = point[0] / MERCATOR_RADIUS;
  const latitude = Math.atan(Math.sinh(point[1] / MERCATOR_RADIUS));
  const cosine = Math.cos(latitude);
  return [cosine * Math.cos(longitude), cosine * Math.sin(longitude), Math.sin(latitude)];
}
function toMap(point: Vector): Coord2D {
  return [MERCATOR_RADIUS * Math.atan2(point[1], point[0]),
    MERCATOR_RADIUS * Math.asinh(point[2] / Math.hypot(point[0], point[1]))];
}
function pointIsValid(point: readonly [number, number]): boolean {
  return Number.isFinite(point[0]) && Number.isFinite(point[1]) && Math.abs(point[0]) <= 20037509 && Math.abs(point[1]) <= 20037509;
}
function segmentsFrom(lines: readonly ComparisonLine[]): Segment[] {
  const segments: Segment[] = [];
  for (const line of lines) {
    for (let i = 1; i < line.coordinates.length; i += 1) {
      const start = line.coordinates[i - 1]!, end = line.coordinates[i]!;
      if (!pointIsValid(start) || !pointIsValid(end)) throw new Error('路径对照坐标无效');
      const a = toSphere(start), b = toSphere(end);
      const product = clamp(dot(a, b));
      const angle = 2 * Math.asin(Math.min(1, Math.sqrt(squared(a, b)) / 2));
      if (angle * EARTH_RADIUS < 0.01) continue;
      if (angle >= Math.PI - 1e-8) throw new Error('路径对照不支持对跖点线段');
      const normal: Vector = [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
      // 球面弧相对弦的最大弓高，扩充包围盒，确保最近邻剪枝不会漏掉弧内点。
      const padding = 2 * Math.sin(angle / 4) ** 2 + 1e-14;
      segments.push({ a, b, dot: product, angle, normal, normalSquared: dot(normal, normal), length: angle * EARTH_RADIUS,
        intervalIndex: line.intervalIndex, start: [start[0], start[1]], end: [end[0], end[1]],
        bounds: [Math.min(a[0], b[0]) - padding, Math.min(a[1], b[1]) - padding, Math.min(a[2], b[2]) - padding,
          Math.max(a[0], b[0]) + padding, Math.max(a[1], b[1]) + padding, Math.max(a[2], b[2]) + padding] });
    }
  }
  return segments;
}
function buildTree(segments: Segment[]): TreeNode {
  const bounds = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
  for (const segment of segments) for (let i = 0; i < 3; i += 1) {
    bounds[i] = Math.min(bounds[i]!, segment.bounds[i]!);
    bounds[i + 3] = Math.max(bounds[i + 3]!, segment.bounds[i + 3]!);
  }
  if (segments.length <= 8) return { bounds, segments };
  let axis = 0;
  for (let i = 1; i < 3; i += 1) if (bounds[i + 3]! - bounds[i]! > bounds[axis + 3]! - bounds[axis]!) axis = i;
  segments.sort((a, b) => (a.bounds[axis]! + a.bounds[axis + 3]!) - (b.bounds[axis]! + b.bounds[axis + 3]!));
  const middle = Math.floor(segments.length / 2);
  return { bounds, left: buildTree(segments.slice(0, middle)), right: buildTree(segments.slice(middle)) };
}
function boundDistance(point: Vector, bounds: number[]): number {
  let distance = 0;
  for (let i = 0; i < 3; i += 1) {
    const gap = Math.max(bounds[i]! - point[i]!, 0, point[i]! - bounds[i + 3]!);
    distance += gap * gap;
  }
  return distance;
}
class SegmentIndex {
  private root: TreeNode;
  private best = Infinity;
  matched!: Segment;
  nearestPoint: Vector = [0, 0, 0];
  constructor(segments: Segment[]) { this.root = buildTree([...segments]); }
  nearest(point: Vector): number {
    this.best = Infinity;
    this.visit(this.root, point);
    return meters(this.best);
  }
  private visit(node: TreeNode, point: Vector): void {
    if (boundDistance(point, node.bounds) > this.best) return;
    if (node.segments) {
      for (const segment of node.segments) this.check(segment, point);
    } else {
      const left = node.left!, right = node.right!;
      if (boundDistance(point, left.bounds) < boundDistance(point, right.bounds)) { this.visit(left, point); this.visit(right, point); }
      else { this.visit(right, point); this.visit(left, point); }
    }
  }
  private check(segment: Segment, point: Vector): void {
    const { a, b, normal, normalSquared } = segment;
    const scale = dot(point, normal) / normalSquared;
    let x = point[0] - normal[0] * scale, y = point[1] - normal[1] * scale, z = point[2] - normal[2] * scale;
    const length = Math.hypot(x, y, z);
    if (length > 1e-15) { x /= length; y /= length; z /= length; }
    const qa = x * a[0] + y * a[1] + z * a[2], qb = x * b[0] + y * b[1] + z * b[2];
    if (length <= 1e-15 || qb - segment.dot * qa < -1e-15 || qa - segment.dot * qb < -1e-15) {
      const endpoint = squared(point, a) < squared(point, b) ? a : b;
      [x, y, z] = endpoint;
    }
    const distance = (point[0] - x) ** 2 + (point[1] - y) ** 2 + (point[2] - z) ** 2;
    if (distance < this.best) {
      this.best = distance; this.matched = segment;
      this.nearestPoint[0] = x; this.nearestPoint[1] = y; this.nearestPoint[2] = z;
    }
  }
}
function scan(source: Segment[], target: SegmentIndex, step: number, direction: 'osm' | 'railgo') {
  const length = source.reduce((sum, segment) => sum + segment.length, 0);
  const count = Math.max(1, Math.ceil(length / step));
  const spacing = length / count;
  const distances = new Array<number>(count);
  let sum = 0, maximum = -1, covered25 = 0, covered50 = 0, covered100 = 0;
  let worst!: TemporaryRailgoComparison['worst'];
  const observe = (point: Vector, segment: Segment): number => {
    const distance = target.nearest(point);
    if (distance > maximum) {
      maximum = distance;
      worst = { source: direction, intervalIndex: direction === 'osm' ? segment.intervalIndex : target.matched.intervalIndex,
        point: toMap(point), nearest: toMap(target.nearestPoint), segment: [segment.start, segment.end] };
    }
    return distance;
  };
  let segmentIndex = 0, segmentStart = 0;
  for (let i = 0; i < count; i += 1) {
    const along = (i + 0.5) * spacing;
    while (segmentIndex + 1 < source.length && along > segmentStart + source[segmentIndex]!.length) {
      segmentStart += source[segmentIndex]!.length; segmentIndex += 1;
    }
    const segment = source[segmentIndex]!;
    const t = Math.min(1, (along - segmentStart) / segment.length);
    const denominator = Math.sin(segment.angle);
    const from = Math.sin((1 - t) * segment.angle) / denominator, to = Math.sin(t * segment.angle) / denominator;
    const point: Vector = [from * segment.a[0] + to * segment.b[0], from * segment.a[1] + to * segment.b[1], from * segment.a[2] + to * segment.b[2]];
    const distance = observe(point, segment);
    distances[i] = distance; sum += distance;
    if (distance <= 25) covered25 += 1;
    if (distance <= 50) covered50 += 1;
    if (distance <= 100) covered100 += 1;
  }
  // 最大偏差额外检查所有顶点；均值/P95/覆盖率只使用等距中点，避免点密度加权。
  for (const segment of source) { observe(segment.a, segment); observe(segment.b, segment); }
  distances.sort((a, b) => a - b);
  const statistics: DirectionComparison = { meanMeters: sum / count, p95Meters: distances[Math.ceil(count * 0.95) - 1]!,
    maxMeters: maximum, sampleCount: count, coverage25Percent: covered25 / count * 100,
    coverage50Percent: covered50 / count * 100, coverage100Percent: covered100 / count * 100 };
  return { statistics, worst, length };
}

/** 两向 P95 取较大值、覆盖率取较小值；最大距离为采样近似，误差上界为 step/2。 */
export function compareTemporaryPolylines(osmLines: readonly ComparisonLine[], railgo: readonly (readonly [number, number])[], sampleStepMeters = 100): TemporaryRailgoComparison | null {
  if (!Number.isFinite(sampleStepMeters) || sampleStepMeters <= 0) throw new Error('采样间距必须为正数');
  const osm = segmentsFrom(osmLines), reference = segmentsFrom([{ coordinates: railgo, intervalIndex: -1 }]);
  if (osm.length === 0 || reference.length === 0) return null;
  const outward = scan(osm, new SegmentIndex(reference), sampleStepMeters, 'osm');
  const inward = scan(reference, new SegmentIndex(osm), sampleStepMeters, 'railgo');
  const a = outward.statistics, b = inward.statistics;
  const first = osm[0]!.a, last = osm.at(-1)!.b, refFirst = reference[0]!.a, refLast = reference.at(-1)!.b;
  const endpoints = Math.min(Math.max(meters(squared(first, refFirst)), meters(squared(last, refLast))),
    Math.max(meters(squared(first, refLast)), meters(squared(last, refFirst))));
  return { sampleStepMeters, meanMeters: (a.meanMeters + b.meanMeters) / 2, p95Meters: Math.max(a.p95Meters, b.p95Meters),
    maxMeters: Math.max(a.maxMeters, b.maxMeters), coverage25Percent: Math.min(a.coverage25Percent, b.coverage25Percent),
    coverage50Percent: Math.min(a.coverage50Percent, b.coverage50Percent), coverage100Percent: Math.min(a.coverage100Percent, b.coverage100Percent),
    osmLengthKm: outward.length / 1000, railgoLengthKm: inward.length / 1000, endpointGapMeters: endpoints,
    osmToRailgo: a, railgoToOsm: b, worst: a.maxMeters >= b.maxMeters ? outward.worst : inward.worst };
}

/** 逐几何片段保留真实边界，不在不相连的 way 之间补直线；停站区间索引随片段保留。 */
export function collectTemporaryOsmLines(paths: readonly (readonly RoutePathItem[])[], ways: ReadonlyMap<number, MWay>): ComparisonLine[] {
  const lines: ComparisonLine[] = [];
  paths.forEach((path, intervalIndex) => {
    for (const [wayId, kind] of path) {
      if (kind >= 2) continue;
      const way = ways.get(wayId);
      if (!way) throw new Error(`路径对照找不到 OSM way ${wayId}`);
      const parts = kind === 1 ? [...way.ways].reverse() : way.ways;
      for (const part of parts) lines.push({ coordinates: kind === 1 ? [...part.nodes].reverse() : part.nodes, intervalIndex });
    }
  });
  return lines;
}
