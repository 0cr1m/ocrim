import {
  highlightPointOverlay,
  HIGHLIGHT_STATION_ID_PROPERTY,
} from './highlightOverlay.ts';
import {
  buildHighlightLabelRect,
  HIGHLIGHT_LABEL_DIRECTIONS,
  HIGHLIGHT_LABEL_FONT,
} from './labelGeometry.ts';
import type {
  LabelDirection,
  LabelRect,
  LabelSize,
} from './labelGeometry.ts';
import type { Coord2D } from '../../../core/index.ts';
import type OLMap from 'ol/Map.js';
import type { HighlightOverlayRuntime } from './highlightOverlay.ts';

type Direction = LabelDirection;

interface TextPlacementStop {
  name: string;
  centroid: Coord2D;
  pointStrokeColor?: string;
}

export interface HighlightTextPlacementStop extends TextPlacementStop {
  id: string;
}

interface TextPlacementOptions {
  stationPoints?: Coord2D[];
  viewportSize?: Coord2D;
  obstacles?: LabelRect[];
  measureText?: (_text: string) => LabelSize;
  timeBudgetMs?: number;
  now?: () => number;
}

interface PlacementCandidate {
  direction: Direction;
  rect: LabelRect;
  staticLoss: number;
  stationOwnershipLoss: number;
  routeIntersectionCount: number;
  directionIndex: number;
}

interface StationObstacle {
  point: Coord2D;
  ownerIndex: number;
}

interface PixelSegment {
  id: number;
  from: Coord2D;
  to: Coord2D;
  bounds: LabelRect;
}

type RectGrid = Map<string, Set<number>>;
type PointGrid = Map<string, StationObstacle[]>;
type SegmentGrid = Map<string, PixelSegment[]>;

const GRID_CELL_SIZE = 64;
const LABEL_CLEARANCE_PX = 4;
const COLOCATED_STATION_DISTANCE_PX = 4;
const MAX_COUNTED_ROUTE_INTERSECTIONS = 8;
const MAX_CONTINUOUS_SEGMENT_PX = 256;
const DEFAULT_TIME_BUDGET_MS = 150;
const MAX_IMPROVEMENT_PASSES = 4;
const ENDPOINT_MATCH_DISTANCE_PX = 8;
const ENDPOINT_TANGENT_SAMPLE_PX = 20;
const ENDPOINT_DIRECTION_LOSS = 40;
const AMBIGUOUS_STATION_LOSS = 1_000_000;
const COVERED_STATION_LOSS = 500_000;
const LABEL_OVERLAP_LOSS = 100_000;
const VIEWPORT_OVERFLOW_LOSS = 50_000;
const ROUTE_INTERSECTION_LOSS = 250;
const UI_OCCLUSION_LOSS = 2_000_000;
const HORIZONTAL_EDGE_DIRECTION_LOSS = 100;

/** 功能：返回当前运行环境可用的单调时钟。 */
function defaultNow(): number {
  return typeof performance !== 'undefined' ? performance.now() : Date.now();
}

/** 功能：估算无 Canvas 环境中的标签尺寸，中文按全角字符处理。 */
function estimateTextSize(text: string): LabelSize {
  const width = Array.from(text).reduce(
    (sum, character) => sum + (/^[\x20-\x7e]$/.test(character) ? 6.2 : 10.5),
    0,
  );
  return { width: Math.max(width, 1), height: 12 };
}

/**
 * 功能：创建与 OpenLayers 标签字体一致的文字测量器，并缓存重复站名。
 * 副作用：浏览器环境中会创建一个不挂载到 DOM 的 Canvas。
 */
function createTextMeasurer(customMeasure?: (_text: string) => LabelSize): (_text: string) => LabelSize {
  const cache = new Map<string, LabelSize>();
  let context: CanvasRenderingContext2D | null = null;
  if (!customMeasure && typeof document !== 'undefined') {
    context = document.createElement('canvas').getContext('2d');
    if (context) context.font = HIGHLIGHT_LABEL_FONT;
  }

  return (text: string): LabelSize => {
    const cached = cache.get(text);
    if (cached) return cached;

    let size = customMeasure?.(text);
    if (!size && context) {
      const metrics = context.measureText(text);
      const measuredHeight = metrics.actualBoundingBoxAscent + metrics.actualBoundingBoxDescent;
      size = {
        width: Math.max(metrics.width, 1),
        height: measuredHeight > 0 ? measuredHeight : 12,
      };
    }
    size ||= estimateTextSize(text);
    cache.set(text, size);
    return size;
  };
}

/** 功能：把矩形按指定像素向四周扩展。 */
function expandRect(rect: LabelRect, padding: number): LabelRect {
  return {
    left: rect.left - padding,
    right: rect.right + padding,
    top: rect.top - padding,
    bottom: rect.bottom + padding,
  };
}

/** 功能：计算矩形面积。 */
function rectArea(rect: LabelRect): number {
  return Math.max(0, rect.right - rect.left) * Math.max(0, rect.bottom - rect.top);
}

/** 功能：计算两个矩形的交叠面积。 */
function rectIntersectionArea(left: LabelRect, right: LabelRect): number {
  const width = Math.min(left.right, right.right) - Math.max(left.left, right.left);
  const height = Math.min(left.bottom, right.bottom) - Math.max(left.top, right.top);
  return width > 0 && height > 0 ? width * height : 0;
}

/** 功能：计算两个矩形边界之间的最短距离。 */
function rectDistance(left: LabelRect, right: LabelRect): number {
  const dx = Math.max(left.left - right.right, right.left - left.right, 0);
  const dy = Math.max(left.top - right.bottom, right.top - left.bottom, 0);
  return Math.hypot(dx, dy);
}

/** 功能：计算点到矩形的最短距离。 */
function pointToRectDistance(point: Coord2D, rect: LabelRect): number {
  const dx = Math.max(rect.left - point[0], point[0] - rect.right, 0);
  const dy = Math.max(rect.top - point[1], point[1] - rect.bottom, 0);
  return Math.hypot(dx, dy);
}

/** 功能：返回矩形覆盖的空间网格范围。 */
function getGridRange(rect: LabelRect): [number, number, number, number] {
  return [
    Math.floor(rect.left / GRID_CELL_SIZE),
    Math.floor(rect.right / GRID_CELL_SIZE),
    Math.floor(rect.top / GRID_CELL_SIZE),
    Math.floor(rect.bottom / GRID_CELL_SIZE),
  ];
}

/** 功能：遍历矩形覆盖的全部空间网格键。 */
function getGridKeys(rect: LabelRect): string[] {
  const [minX, maxX, minY, maxY] = getGridRange(rect);
  const keys: string[] = [];
  for (let x = minX; x <= maxX; x += 1) {
    for (let y = minY; y <= maxY; y += 1) keys.push(`${x}:${y}`);
  }
  return keys;
}

/** 功能：向动态矩形网格加入一个已选标签。 */
function addRectToGrid(grid: RectGrid, index: number, rect: LabelRect): void {
  getGridKeys(rect).forEach((key) => {
    let entries = grid.get(key);
    if (!entries) {
      entries = new Set<number>();
      grid.set(key, entries);
    }
    entries.add(index);
  });
}

/** 功能：从动态矩形网格移除一个已选标签。 */
function removeRectFromGrid(grid: RectGrid, index: number, rect: LabelRect): void {
  getGridKeys(rect).forEach((key) => {
    const entries = grid.get(key);
    entries?.delete(index);
    if (entries?.size === 0) grid.delete(key);
  });
}

/** 功能：查询可能与给定矩形相邻的已选标签索引。 */
function queryRectGrid(grid: RectGrid, rect: LabelRect): Set<number> {
  const result = new Set<number>();
  getGridKeys(rect).forEach((key) => grid.get(key)?.forEach((index) => result.add(index)));
  return result;
}

/** 功能：构建车站点空间网格。 */
function buildPointGrid(points: StationObstacle[]): PointGrid {
  const grid: PointGrid = new Map();
  points.forEach((obstacle) => {
    const key = `${Math.floor(obstacle.point[0] / GRID_CELL_SIZE)}:${Math.floor(obstacle.point[1] / GRID_CELL_SIZE)}`;
    const entries = grid.get(key) || [];
    entries.push(obstacle);
    grid.set(key, entries);
  });
  return grid;
}

/** 功能：查询给定矩形附近的车站点。 */
function queryPointGrid(grid: PointGrid, rect: LabelRect): StationObstacle[] {
  const result: StationObstacle[] = [];
  getGridKeys(rect).forEach((key) => {
    const entries = grid.get(key);
    if (entries) result.push(...entries);
  });
  return result;
}

/** 功能：判断点是否位于矩形内部或边界上。 */
function rectContainsPoint(rect: LabelRect, point: Coord2D): boolean {
  return point[0] >= rect.left && point[0] <= rect.right
    && point[1] >= rect.top && point[1] <= rect.bottom;
}

/** 功能：判断两条线段是否相交。 */
function segmentsIntersect(a: Coord2D, b: Coord2D, c: Coord2D, d: Coord2D): boolean {
  const cross = (p: Coord2D, q: Coord2D, r: Coord2D) => (
    (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0])
  );
  const abC = cross(a, b, c);
  const abD = cross(a, b, d);
  const cdA = cross(c, d, a);
  const cdB = cross(c, d, b);
  return ((abC <= 0 && abD >= 0) || (abC >= 0 && abD <= 0))
    && ((cdA <= 0 && cdB >= 0) || (cdA >= 0 && cdB <= 0));
}

/** 功能：判断线段是否穿过标签矩形。 */
function segmentIntersectsRect(segment: PixelSegment, rect: LabelRect): boolean {
  if (segment.bounds.right < rect.left
    || segment.bounds.left > rect.right
    || segment.bounds.bottom < rect.top
    || segment.bounds.top > rect.bottom) return false;
  if (rectContainsPoint(rect, segment.from) || rectContainsPoint(rect, segment.to)) return true;
  const topLeft: Coord2D = [rect.left, rect.top];
  const topRight: Coord2D = [rect.right, rect.top];
  const bottomLeft: Coord2D = [rect.left, rect.bottom];
  const bottomRight: Coord2D = [rect.right, rect.bottom];
  return segmentsIntersect(segment.from, segment.to, topLeft, topRight)
    || segmentsIntersect(segment.from, segment.to, topRight, bottomRight)
    || segmentsIntersect(segment.from, segment.to, bottomRight, bottomLeft)
    || segmentsIntersect(segment.from, segment.to, bottomLeft, topLeft);
}

/** 功能：构建高亮线路段空间网格，并跳过疑似不连续的超长连接。 */
function buildSegmentGrid(nodes: Coord2D[]): SegmentGrid {
  const grid: SegmentGrid = new Map();
  for (let index = 1; index < nodes.length; index += 1) {
    const from = nodes[index - 1]!;
    const to = nodes[index]!;
    const length = Math.hypot(to[0] - from[0], to[1] - from[1]);
    if (length <= 0 || length > MAX_CONTINUOUS_SEGMENT_PX) continue;
    const segment: PixelSegment = {
      id: index - 1,
      from,
      to,
      bounds: {
        left: Math.min(from[0], to[0]),
        right: Math.max(from[0], to[0]),
        top: Math.min(from[1], to[1]),
        bottom: Math.max(from[1], to[1]),
      },
    };
    getGridKeys(segment.bounds).forEach((key) => {
      const entries = grid.get(key) || [];
      entries.push(segment);
      grid.set(key, entries);
    });
  }
  return grid;
}

/** 功能：计算标签矩形落到视口外的比例损失。 */
function getViewportLoss(rect: LabelRect, viewportSize?: Coord2D): number {
  if (!viewportSize || viewportSize[0] <= 0 || viewportSize[1] <= 0) return 0;
  const visibleRect: LabelRect = {
    left: Math.max(0, rect.left),
    right: Math.min(viewportSize[0], rect.right),
    top: Math.max(0, rect.top),
    bottom: Math.min(viewportSize[1], rect.bottom),
  };
  const area = rectArea(rect);
  if (area <= 0) return 0;
  return VIEWPORT_OVERFLOW_LOSS * (1 - rectArea(visibleRect) / area);
}

/** 功能：优先避开地图上实际可见的搜索、信息、图例和回放控件。 */
function getOcclusionLoss(rect: LabelRect, obstacles: LabelRect[]): number {
  const area = Math.max(1, rectArea(rect));
  return obstacles.reduce((loss, obstacle) => (
    loss + UI_OCCLUSION_LOSS * rectIntersectionArea(rect, expandRect(obstacle, LABEL_CLEARANCE_PX)) / area
  ), 0);
}

/** 功能：计算标签归属其他车站或覆盖其他车站的高优先级损失。 */
function getStationOwnershipLoss(
  stopIndex: number,
  anchor: Coord2D,
  rect: LabelRect,
  stationGrid: PointGrid,
): number {
  const ownDistance = pointToRectDistance(anchor, rect);
  const threshold = ownDistance + LABEL_CLEARANCE_PX;
  let nearestOtherDistance = Infinity;

  queryPointGrid(stationGrid, expandRect(rect, threshold)).forEach((obstacle) => {
    if (obstacle.ownerIndex === stopIndex) return;
    // 缩放较小时相邻站点可能落进同一个站点圆圈，几何上无法判断标签归属。
    // 此时交给标签间的联合优化分开方向，避免两个标签被同时挤到同一侧。
    if (Math.hypot(obstacle.point[0] - anchor[0], obstacle.point[1] - anchor[1]) < COLOCATED_STATION_DISTANCE_PX) return;
    nearestOtherDistance = Math.min(nearestOtherDistance, pointToRectDistance(obstacle.point, rect));
  });

  if (nearestOtherDistance > threshold) return 0;
  const coveredLoss = nearestOtherDistance === 0 ? COVERED_STATION_LOSS : 0;
  return coveredLoss
    + AMBIGUOUS_STATION_LOSS
    + (threshold - nearestOtherDistance) * 1000;
}

/** 功能：统计候选标签矩形穿过的高亮线路段数量。 */
function countRouteIntersections(rect: LabelRect, segmentGrid: SegmentGrid): number {
  let intersections = 0;
  const visited = new Set<number>();
  for (const key of getGridKeys(rect)) {
    for (const segment of segmentGrid.get(key) || []) {
      if (visited.has(segment.id)) continue;
      visited.add(segment.id);
      if (segmentIntersectsRect(segment, rect)) intersections += 1;
      // 损失函数会在此上限截断；提前结束可避免密集线路重复扫描数百条线段。
      if (intersections >= MAX_COUNTED_ROUTE_INTERSECTIONS) return intersections;
    }
  }
  return intersections;
}

/** 功能：当站点位于线路首末端时，返回从线路向外延伸的屏幕像素方向。 */
function getEndpointOutwardVector(anchor: Coord2D, routeNodes: Coord2D[]): Coord2D | null {
  if (routeNodes.length < 2) return null;
  const first = routeNodes[0]!;
  const last = routeNodes[routeNodes.length - 1]!;
  const firstDistance = Math.hypot(anchor[0] - first[0], anchor[1] - first[1]);
  const lastDistance = Math.hypot(anchor[0] - last[0], anchor[1] - last[1]);
  const isStart = firstDistance <= lastDistance;
  const endpointDistance = isStart ? firstDistance : lastDistance;
  if (endpointDistance > ENDPOINT_MATCH_DISTANCE_PX) return null;

  const endpointIndex = isStart ? 0 : routeNodes.length - 1;
  const step = isStart ? 1 : -1;
  const endpoint = routeNodes[endpointIndex]!;
  let interior = routeNodes[endpointIndex + step]!;
  for (
    let index = endpointIndex + step;
    index >= 0 && index < routeNodes.length;
    index += step
  ) {
    const point = routeNodes[index]!;
    interior = point;
    if (Math.hypot(point[0] - endpoint[0], point[1] - endpoint[1]) >= ENDPOINT_TANGENT_SAMPLE_PX) break;
  }

  const outward: Coord2D = [endpoint[0] - interior[0], endpoint[1] - interior[1]];
  return Math.hypot(outward[0], outward[1]) > 0 ? outward : null;
}

/** 功能：计算标签方向偏离线路端点向外切线的轻量视觉损失。 */
function getEndpointDirectionLoss(direction: Direction, outwardPixelVector: Coord2D | null): number {
  if (!outwardPixelVector) return 0;
  const directionPixel: Coord2D = [direction[0], -direction[1]];
  const directionLength = Math.hypot(directionPixel[0], directionPixel[1]);
  const outwardLength = Math.hypot(outwardPixelVector[0], outwardPixelVector[1]);
  if (directionLength <= 0 || outwardLength <= 0) return 0;
  const similarity = Math.max(-1, Math.min(1, (
    directionPixel[0] * outwardPixelVector[0] + directionPixel[1] * outwardPixelVector[1]
  ) / (directionLength * outwardLength)));
  return ENDPOINT_DIRECTION_LOSS * (1 - similarity) / 2;
}

/** 功能：计算两个已选标签之间的交叠与安全间距损失。 */
function getPairLoss(left: LabelRect, right: LabelRect): number {
  const overlapArea = rectIntersectionArea(left, right);
  if (overlapArea > 0) {
    const smallerArea = Math.max(1, Math.min(rectArea(left), rectArea(right)));
    return LABEL_OVERLAP_LOSS * (overlapArea / smallerArea) + overlapArea;
  }
  const distance = rectDistance(left, right);
  return distance < LABEL_CLEARANCE_PX
    ? Math.pow(LABEL_CLEARANCE_PX - distance, 2) * 100
    : 0;
}

/** 功能：计算一个候选相对当前全部已选标签的增量损失。 */
function getCandidateLoss(
  candidate: PlacementCandidate,
  assignmentGrid: RectGrid,
  assignedRects: Array<LabelRect | null>,
): number {
  let loss = candidate.staticLoss;
  queryRectGrid(assignmentGrid, expandRect(candidate.rect, LABEL_CLEARANCE_PX)).forEach((index) => {
    const assignedRect = assignedRects[index];
    if (assignedRect) loss += getPairLoss(candidate.rect, assignedRect);
  });
  return loss;
}

/**
 * 功能：使用全局贪心初始化和局部迭代改进，在时间预算内选择标签方向。
 * 副作用：无。
 */
export function resolvePixelTextPlacementDirections(
  stops: TextPlacementStop[],
  routeNodes: Coord2D[],
  options: TextPlacementOptions = {},
): Direction[] {
  if (!Array.isArray(stops) || stops.length === 0) return [];
  const now = options.now || defaultNow;
  const deadline = now() + Math.max(1, options.timeBudgetMs ?? DEFAULT_TIME_BUDGET_MS);
  const measureText = createTextMeasurer(options.measureText);
  const stationObstacles: StationObstacle[] = stops.map((stop, ownerIndex) => ({
    point: stop.centroid,
    ownerIndex,
  }));
  (options.stationPoints || []).forEach((point) => stationObstacles.push({ point, ownerIndex: -1 }));
  const stationGrid = buildPointGrid(stationObstacles);
  const segmentGrid = buildSegmentGrid(routeNodes);
  const routeBounds = { left: Infinity, right: -Infinity, top: Infinity, bottom: -Infinity };
  for (const [x, y] of routeNodes.length ? routeNodes : stops.map(stop => stop.centroid)) {
    routeBounds.left = Math.min(routeBounds.left, x);
    routeBounds.right = Math.max(routeBounds.right, x);
    routeBounds.top = Math.min(routeBounds.top, y);
    routeBounds.bottom = Math.max(routeBounds.bottom, y);
  }
  const isHorizontal = routeBounds.right - routeBounds.left > (routeBounds.bottom - routeBounds.top) * 1.2;
  const minStationX = stops.reduce((x, stop) => Math.min(x, stop.centroid[0]), Infinity);
  const maxStationX = stops.reduce((x, stop) => Math.max(x, stop.centroid[0]), -Infinity);

  const candidatesByStop = stops.map((stop, stopIndex) => {
    const size = measureText(stop.name);
    const endpointOutwardVector = getEndpointOutwardVector(stop.centroid, routeNodes);
    const isHorizontalEdge = isHorizontal && (
      stop.centroid[0] <= minStationX + LABEL_CLEARANCE_PX
      || stop.centroid[0] >= maxStationX - LABEL_CLEARANCE_PX
    );
    const candidates = HIGHLIGHT_LABEL_DIRECTIONS.map((direction, directionIndex): PlacementCandidate => {
      const rect = buildHighlightLabelRect(stop.centroid, size, direction);
      const stationOwnershipLoss = getStationOwnershipLoss(stopIndex, stop.centroid, rect, stationGrid);
      const routeIntersectionCount = countRouteIntersections(rect, segmentGrid);
      return {
        direction: [direction[0], direction[1]],
        rect,
        directionIndex,
        stationOwnershipLoss,
        routeIntersectionCount,
        staticLoss: stationOwnershipLoss
          + routeIntersectionCount * ROUTE_INTERSECTION_LOSS
          + getViewportLoss(rect, options.viewportSize)
          + getOcclusionLoss(rect, options.obstacles || [])
          + (isHorizontalEdge && direction[0] !== 0 ? HORIZONTAL_EDGE_DIRECTION_LOSS : 0)
          + getEndpointDirectionLoss(direction, endpointOutwardVector)
          + directionIndex * 0.01,
      };
    });
    // 归属关系仍是硬筛选；线路相交保留为高权重损失，让联合优化能在
    // “两个站名完全重叠”和“一个标签轻微穿线”之间选择总体更清晰的方案。
    const ownershipSafeCandidates = candidates.filter((candidate) => candidate.stationOwnershipLoss === 0);
    const ownershipCandidates = ownershipSafeCandidates.length > 0 ? ownershipSafeCandidates : candidates;
    return ownershipCandidates;
  });

  const placementOrder = stops.map((_, index) => index).sort((leftIndex, rightIndex) => {
    const leftCandidates = candidatesByStop[leftIndex]!;
    const rightCandidates = candidatesByStop[rightIndex]!;
    const leftFeasible = leftCandidates.filter((candidate) => candidate.staticLoss < AMBIGUOUS_STATION_LOSS).length;
    const rightFeasible = rightCandidates.filter((candidate) => candidate.staticLoss < AMBIGUOUS_STATION_LOSS).length;
    if (leftFeasible !== rightFeasible) return leftFeasible - rightFeasible;
    const leftArea = rectArea(leftCandidates[0]!.rect);
    const rightArea = rectArea(rightCandidates[0]!.rect);
    return rightArea - leftArea || leftIndex - rightIndex;
  });

  const assignedCandidateIndexes = new Int16Array(stops.length);
  assignedCandidateIndexes.fill(-1);
  const assignedRects: Array<LabelRect | null> = stops.map(() => null);
  const assignmentGrid: RectGrid = new Map();

  placementOrder.forEach((stopIndex) => {
    const candidates = candidatesByStop[stopIndex]!;
    let bestCandidateIndex = 0;
    let bestLoss = Infinity;
    candidates.forEach((candidate, candidateIndex) => {
      const loss = now() < deadline
        ? getCandidateLoss(candidate, assignmentGrid, assignedRects)
        : candidate.staticLoss;
      if (loss < bestLoss) {
        bestLoss = loss;
        bestCandidateIndex = candidateIndex;
      }
    });
    const bestCandidate = candidates[bestCandidateIndex]!;
    assignedCandidateIndexes[stopIndex] = bestCandidateIndex;
    assignedRects[stopIndex] = bestCandidate.rect;
    addRectToGrid(assignmentGrid, stopIndex, bestCandidate.rect);
  });

  // 单标签坐标下降无法交换两个相互卡住的方向；先对贪心结果中发生冲突的
  // 邻近标签穷举 8×8 方向组合，避免后续迭代耗尽时间预算才处理关键冲突。
  const conflictPairs: Array<[number, number]> = [];
  assignedRects.forEach((rect, leftIndex) => {
    if (!rect) return;
    queryRectGrid(assignmentGrid, expandRect(rect, LABEL_CLEARANCE_PX)).forEach((rightIndex) => {
      const rightRect = assignedRects[rightIndex];
      if (rightIndex > leftIndex && rightRect && getPairLoss(rect, rightRect) > 0) {
        conflictPairs.push([leftIndex, rightIndex]);
      }
    });
  });

  for (const [leftIndex, rightIndex] of conflictPairs) {
    if (now() >= deadline) break;
    const currentLeftIndex = assignedCandidateIndexes[leftIndex]!;
    const currentRightIndex = assignedCandidateIndexes[rightIndex]!;
    const currentLeftRect = assignedRects[leftIndex]!;
    const currentRightRect = assignedRects[rightIndex]!;
    removeRectFromGrid(assignmentGrid, leftIndex, currentLeftRect);
    removeRectFromGrid(assignmentGrid, rightIndex, currentRightRect);
    assignedRects[leftIndex] = null;
    assignedRects[rightIndex] = null;

    const leftCandidates = candidatesByStop[leftIndex]!;
    const rightCandidates = candidatesByStop[rightIndex]!;
    let bestLeftIndex = currentLeftIndex;
    let bestRightIndex = currentRightIndex;
    let bestLoss = Infinity;
    for (let leftCandidateIndex = 0; leftCandidateIndex < leftCandidates.length; leftCandidateIndex += 1) {
      if (now() >= deadline) break;
      const leftCandidate = leftCandidates[leftCandidateIndex]!;
      const leftLoss = getCandidateLoss(leftCandidate, assignmentGrid, assignedRects);
      for (let rightCandidateIndex = 0; rightCandidateIndex < rightCandidates.length; rightCandidateIndex += 1) {
        const rightCandidate = rightCandidates[rightCandidateIndex]!;
        const loss = leftLoss
          + getCandidateLoss(rightCandidate, assignmentGrid, assignedRects)
          + getPairLoss(leftCandidate.rect, rightCandidate.rect);
        if (loss + 1e-6 < bestLoss) {
          bestLoss = loss;
          bestLeftIndex = leftCandidateIndex;
          bestRightIndex = rightCandidateIndex;
        }
      }
    }

    const bestLeft = leftCandidates[bestLeftIndex]!;
    const bestRight = rightCandidates[bestRightIndex]!;
    assignedCandidateIndexes[leftIndex] = bestLeftIndex;
    assignedCandidateIndexes[rightIndex] = bestRightIndex;
    assignedRects[leftIndex] = bestLeft.rect;
    assignedRects[rightIndex] = bestRight.rect;
    addRectToGrid(assignmentGrid, leftIndex, bestLeft.rect);
    addRectToGrid(assignmentGrid, rightIndex, bestRight.rect);
  }

  for (let pass = 0; pass < MAX_IMPROVEMENT_PASSES && now() < deadline; pass += 1) {
    let changed = false;
    const iterationOrder = pass % 2 === 0 ? placementOrder : [...placementOrder].reverse();
    for (const stopIndex of iterationOrder) {
      if (now() >= deadline) break;
      const currentCandidateIndex = assignedCandidateIndexes[stopIndex]!;
      const currentRect = assignedRects[stopIndex]!;
      removeRectFromGrid(assignmentGrid, stopIndex, currentRect);
      assignedRects[stopIndex] = null;

      const candidates = candidatesByStop[stopIndex]!;
      let bestCandidateIndex = currentCandidateIndex;
      let bestLoss = getCandidateLoss(candidates[currentCandidateIndex]!, assignmentGrid, assignedRects);
      candidates.forEach((candidate, candidateIndex) => {
        if (candidateIndex === currentCandidateIndex) return;
        const loss = getCandidateLoss(candidate, assignmentGrid, assignedRects);
        if (loss + 1e-6 < bestLoss) {
          bestLoss = loss;
          bestCandidateIndex = candidateIndex;
        }
      });

      const bestCandidate = candidates[bestCandidateIndex]!;
      assignedCandidateIndexes[stopIndex] = bestCandidateIndex;
      assignedRects[stopIndex] = bestCandidate.rect;
      addRectToGrid(assignmentGrid, stopIndex, bestCandidate.rect);
      if (bestCandidateIndex !== currentCandidateIndex) changed = true;
    }
    if (!changed) break;
  }

  return candidatesByStop.map((candidates, stopIndex) => {
    const candidateIndex = assignedCandidateIndexes[stopIndex] ?? -1;
    const candidate = candidates[candidateIndex >= 0 ? candidateIndex : 0]!;
    return [candidate.direction[0], candidate.direction[1]];
  });
}

/**
 * 功能：按当前地图像素矩阵投影车站、路径与视口，并求出标签方向。
 * 输入：地图运行时、带稳定站点 ID 的标签和高亮路径坐标。
 * 输出：与标签输入顺序一致的方向数组。
 * 副作用：读取当前地图视图；不触发渲染或创建地图要素。
 */
function resolveMapTextPlacementDirections(
  mapRuntime: HighlightOverlayRuntime & { olmap: OLMap },
  stops: HighlightTextPlacementStop[],
  nodes: Coord2D[],
): Direction[] {
  const toMapPixel = (coordinate: Coord2D): Coord2D => {
    const pixel = mapRuntime.olmap.getPixelFromCoordinate(coordinate);
    return [Number(pixel[0]), Number(pixel[1])];
  };
  const pixelStops = stops.map((stop) => {
    const station = mapRuntime.core?.rail.stationsById.get(stop.id);
    return { ...stop, centroid: toMapPixel(station?.pos ? [...station.pos] : stop.centroid) };
  });
  const mapSize = mapRuntime.olmap.getSize();
  const placementOptions: TextPlacementOptions = {};
  if (mapSize) placementOptions.viewportSize = [Number(mapSize[0] ?? 0), Number(mapSize[1] ?? 0)];
  const mapTarget = mapRuntime.olmap.getTargetElement?.();
  const layout = mapTarget?.closest('[data-map-layout]');
  if (layout && mapTarget) {
    const mapBounds = mapTarget.getBoundingClientRect();
    placementOptions.obstacles = [...layout.querySelectorAll<HTMLElement>('[data-map-occlusion]')]
      .filter(element => getComputedStyle(element).visibility !== 'hidden')
      .map(element => element.getBoundingClientRect())
      .filter(bounds => bounds.width > 0 && bounds.height > 0)
      .map(bounds => ({
        left: bounds.left - mapBounds.left, right: bounds.right - mapBounds.left,
        top: bounds.top - mapBounds.top, bottom: bounds.bottom - mapBounds.top,
      }));
  }
  return resolvePixelTextPlacementDirections(pixelStops, nodes.map(toMapPixel), placementOptions);
}

/**
 * 功能：按真实地图像素坐标安排站名方向，并把标签要素写入高亮层。
 * 副作用：向高亮图层新增站点标签要素。
 */
export function placeTextLabels(
  mapRuntime: HighlightOverlayRuntime & { olmap: OLMap },
  stops: HighlightTextPlacementStop[],
  nodes: Coord2D[],
): void {
  // `View.fit()` 会先更新视图状态，地图的坐标转像素矩阵要到下一帧才刷新。
  // 同步渲染后再读取像素，避免用旧矩阵安排已经缩放后的标签。
  mapRuntime.olmap.renderSync();
  const directions = resolveMapTextPlacementDirections(mapRuntime, stops, nodes);
  directions.forEach((direction, index) => {
    const stop = stops[index];
    if (!stop) return;
    highlightPointOverlay(mapRuntime, stop.id, direction, stop.pointStrokeColor);
  });
}

/**
 * 功能：地图缩放或平移结束后，按当前屏幕像素重新安排已有高亮站名方向。
 * 副作用：更新高亮站点副本的样式，不新增或删除要素。
 */
export function refreshTextLabels(
  mapRuntime: HighlightOverlayRuntime & { olmap: OLMap },
  stops: HighlightTextPlacementStop[],
  nodes: Coord2D[],
): void {
  if (!mapRuntime.highlight || stops.length === 0) return;
  const directions = resolveMapTextPlacementDirections(mapRuntime, stops, nodes);
  const featuresByStationId = new Map(
    mapRuntime.clonedFeatures
      .map((feature) => [feature.get(HIGHLIGHT_STATION_ID_PROPERTY), feature] as const)
      .filter(([stationId]) => typeof stationId === 'string'),
  );
  stops.forEach((stop, index) => {
    const feature = featuresByStationId.get(stop.id);
    const direction = directions[index];
    if (!feature || !direction) return;
    feature.setStyle(mapRuntime.CF.highlightNodeStyle(stop.name, direction, stop.pointStrokeColor));
  });
}
