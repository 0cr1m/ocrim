import type { Coord2D, NodeId, NodeTuple, WayTagMap, WayNodeIdRecord, PlatformOutline } from '../contracts.ts';
import { readJSON, writeJSON } from '../lib/json-io.ts';
import { parseProjectName } from '../lib/pipeline-options.ts';
import { PROJECTS_DIRECTORY } from '../../config/paths.mts';
/** 阶段 1：阶段算法保留在本文件，通用 I/O、参数和数据契约共用。 */
import { calculateWebMercatorDistanceKm } from '../../core/rules.ts';

import { pathToFileURL } from 'node:url';

// 空间几何与网格

type GridCoordinate = [number, number, ...number[]];

type GridPointEntry = [string, GridCoordinate];

/**
 * Calculates the geodesic distance between two points using the Haversine formula.
 * Assumes input coordinates are in Web Mercator projection (EPSG:3857).
 * @param {number} x1 - Web Mercator x-coordinate of the first point (meters).
 * @param {number} y1 - Web Mercator y-coordinate of the first point (meters).
 * @param {number} x2 - Web Mercator x-coordinate of the second point (meters).
 * @param {number} y2 - Web Mercator y-coordinate of the second point (meters).
 * @returns {number} The distance in kilometers.
 */
export function calculateDistance(x1: number, y1: number, x2: number, y2: number): number {
    return calculateWebMercatorDistanceKm(x1, y1, x2, y2);
}

export class Grid {
    gridSize: number;
    grid: Map<string, GridPointEntry[]>;

    /**
     * Initializes the grid structure.
     * @param {Object.<string, number[]>} points - An object where keys are point IDs and values are [x, y] coordinates.
     * @param {number} distanceThreshold - The size of each grid cell (in meters).
     */
    constructor(points: Record<string, GridCoordinate>, distanceThreshold: number) {
        this.gridSize = distanceThreshold;
        this.grid = new Map(); // Use a Map for robust keying (e.g., "x,y")

        for (const id in points) {
            const [x, y] = points[id]!;
            this.addPoint(id, x, y);
        }
    }

    /**
     * Converts a point's coordinates to grid cell indices.
     * @param {number} x - The x-coordinate.
     * @param {number} y - The y-coordinate.
     * @returns {number[]} The grid cell indices [gridX, gridY].
     */
    pointToGrid(x: number, y: number): [number, number] {
        return [Math.floor(x / this.gridSize), Math.floor(y / this.gridSize)];
    }

    /**
     * Adds a point to the appropriate grid cell.
     * @param {string} pointId - The ID of the point.
     * @param {number} x - The x-coordinate.
     * @param {number} y - The y-coordinate.
     */
    addPoint(pointId: string, x: number, y: number): void {
        const [gridX, gridY] = this.pointToGrid(x, y);
        const key = `${gridX},${gridY}`;
        if (!this.grid.has(key)) {
            this.grid.set(key, []);
        }
        this.grid.get(key)?.push([pointId, [x, y]]);
    }

    /**
     * Queries for all points in the 3x3 grid neighborhood around a given coordinate.
     * @param {number} x - The x-coordinate of the query point.
     * @param {number} y - The y-coordinate of the query point.
     * @returns {Array} A list of points [id, [x, y]] in the neighboring cells.
     */
    queryPoints(x: number, y: number): GridPointEntry[] {
        const [gridX, gridY] = this.pointToGrid(x, y);
        const closePoints: GridPointEntry[] = [];

        // Iterate through the 3x3 neighborhood (including the center cell)
        for (let dx = -1; dx <= 1; dx++) {
            for (let dy = -1; dy <= 1; dy++) {
                const key = `${gridX + dx},${gridY + dy}`;
                const neighborCell = this.grid.get(key) || [];
                for (const entry of neighborCell) {
                    closePoints.push(entry);
                }
            }
        }
        return closePoints;
    }

}

/**
 * Finds pairs of points from two sets that are within a given distance.
 * @param {Object.<string, number[]>} points - The set of points to be searched.
 * @param {Object.<string, number[]>} queries - The set of points to query against.
 * @param {number} distance - The distance threshold in meters.
 * @returns {Object.<string, string[]>} An object where keys are query IDs and values are arrays of nearby point IDs.
 */
export function findClosePairs(
    points: Record<string, GridCoordinate>,
    queries: Record<string, GridCoordinate>,
    distance: number
): Record<string, string[]> {
    const grid = new Grid(points, distance);
    return findClosePairsInGrid(grid, queries, distance);
}

/**
 * 功能：利用已构建的点网格进行距离筛选，支持同次构建内的多组查询。
 * 输入：点网格、查询坐标及米制半径；网格单元大小必须不小于筛选半径。
 * 输出：每个查询点对应的半径内点 ID；边界规则与 findClosePairs 一致。
 * 副作用：无；不修改网格或查询坐标。
 */
export function findClosePairsInGrid(
    grid: Pick<Grid, 'queryPoints'>,
    queries: Record<string, GridCoordinate>,
    distance: number,
): Record<string, string[]> {
    const closePairs: Record<string, string[]> = {};

    for (const id in queries) {
        const [x, y] = queries[id]!;
        const closePoints = grid.queryPoints(x, y);
        closePairs[id] = closePoints
            .filter(([, coords2]) => {
                const [x2, y2] = coords2;
                return calculateDistance(x, y, x2, y2) * 1000 < distance;
            })
            .map(([id2]) => id2);
    }
    return closePairs;
}

// 图连接与节点合并

/** 连通分量与度为 2 的节点合并；只处理图结构。 */
type GraphNodeId = string | number;

type GraphEdge = [GraphNodeId, GraphNodeId];

/**
 * 函数：getConnectComponents
 * 输入：
 * - edges: Array<[string | number, string | number]>
 * 输出：
 * - 返回值: string[][]
 */
export function getConnectComponents(edges: GraphEdge[]): string[][] {
    // Union-Find (Disjoint Set Union) implementation
    const parent: Record<string, string> = {};

    /**
     * 函数：find
     * 输入：
     * - x: string | number
     * 输出：
     * - 返回值: string | number
     */
    function find(x: GraphNodeId): string {
        const key = String(x);
        if (parent[key] === undefined) parent[key] = key;
        if (parent[key] !== key) parent[key] = find(parent[key]);
        return parent[key];
    }

    /**
     * 函数：union
     * 输入：
     * - x: number
     * - y: number
     * 输出：
     * - 返回值: void
     */
    function union(x: GraphNodeId, y: GraphNodeId): void {
        const px = find(x);
        const py = find(y);
        if (px !== py) parent[py] = px;
    }

    // Union all edges
    for (const [st, ed] of edges) {
        union(st, ed);
    }

    // Group nodes by root parent
    const groups: Record<string, string[]> = {};
    for (const x of Object.keys(parent)) {
        const root = find(x);
        if (!groups[root]) groups[root] = [];
        groups[root].push(x);
    }

    return Object.values(groups);
}

// 输入结构校验

/**
 * 功能：判断输入是否为普通记录对象。
 * 输入：待检查的未知值。
 * 输出：普通记录对象类型谓词。
 * 副作用：无。
 */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * 功能：判断输入是否为有限数值。
 * 输入：待检查的未知值。
 * 输出：有限数值类型谓词。
 * 副作用：无。
 */
function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

/**
 * 功能：判断输入是否为二维坐标。
 * 输入：待检查的未知值。
 * 输出：二维坐标类型谓词。
 * 副作用：无。
 */
function isCoord2D(value: unknown): value is Coord2D {
  return Array.isArray(value)
    && value.length === 2
    && isFiniteNumber(value[0])
    && isFiniteNumber(value[1]);
}

/**
 * 功能：检查站台轮廓候选，允许开放线和闭合环。
 * 输入：未知值。
 * 输出：ID 与全部线坐标有效且每条线至少有两点时返回 true。
 * 副作用：无；空轮廓候选不通过检查。
 */
export function isPlatformOutline(value: unknown): value is PlatformOutline {
  return isRecord(value)
    && typeof value.id === 'string'
    && Array.isArray(value.outlines)
    && value.outlines.length > 0
    && value.outlines.every((outline) => Array.isArray(outline) && outline.length >= 2 && outline.every(isCoord2D));
}

/**
 * 功能：判断输入是否为原始节点元组。
 * 输入：待检查的未知值。
 * 输出：节点元组类型谓词。
 * 副作用：无。
 */
export function isNodeTuple(value: unknown): value is NodeTuple {
  return Array.isArray(value)
    && value.length === 2
    && typeof value[0] === 'string'
    && isCoord2D(value[1]);
}

/**
 * 功能：判断输入是否为节点 ID。
 * 输入：待检查的未知值。
 * 输出：节点 ID 类型谓词。
 * 副作用：无。
 */
function isNodeId(value: unknown): value is NodeId {
  return typeof value === 'string' || typeof value === 'number';
}

/**
 * 功能：判断输入是否为允许的线路标签值。
 * 输入：待检查的未知值。
 * 输出：线路标签值类型谓词。
 * 副作用：无。
 */
function isWayTagValue(value: unknown): value is string | number | boolean | undefined {
  return value === undefined
    || typeof value === 'string'
    || typeof value === 'number'
    || typeof value === 'boolean';
}

/**
 * 功能：判断输入是否为线路标签记录。
 * 输入：待检查的未知值。
 * 输出：线路标签记录类型谓词。
 * 副作用：无。
 */
function isWayTagMap(value: unknown): value is WayTagMap {
  return isRecord(value) && Object.values(value).every(isWayTagValue);
}

/**
 * 功能：判断输入是否为使用节点 ID 表示几何的线路记录。
 * 输入：待检查的未知值。
 * 输出：线路记录类型谓词。
 * 副作用：无。
 */
export function isWayNodeIdRecord(value: unknown): value is WayNodeIdRecord {
  return isRecord(value)
    && isNodeId(value.id)
    && Array.isArray(value.nodes)
    && value.nodes.every((node) => typeof node === 'string')
    && (value.tags === undefined || isWayTagMap(value.tags))
    && (value.len === undefined || isFiniteNumber(value.len));
}

// 本阶段处理与命令行入口

type PlainRecord = Record<string, unknown>;

type CoordMap = Record<string, Coord2D>;

type NodeWayIdMap = Record<string, Set<string>>;

const CLOSE_POINT_DISTANCE_METERS = 0.1;

export interface NearPointDifferentWayNode {
  id: string;
  coordinate: Coord2D;
  wayIds: string[];
}

export interface NearPointDifferentWayPair {
  distanceMeters: number;
  nodes: [NearPointDifferentWayNode, NearPointDifferentWayNode];
}

interface ProcessData1 {
  metadata?: PlainRecord;
  stations?: PlainRecord;
  nodes: NodeTuple[];
  ways: WayNodeIdRecord[];
  platformOutlines?: PlatformOutline[];
}

/**
 * 函数：isProcessData1
 * 输入：
 * - value: unknown
 * 输出：
 * - 返回值: value is ProcessData1
 */
function isProcessData1(value: unknown): value is ProcessData1 {
  return isRecord(value)
    && Array.isArray(value.nodes)
    && value.nodes.every(isNodeTuple)
    && Array.isArray(value.ways)
    && value.ways.every(isWayNodeIdRecord)
    && (value.stations === undefined || isRecord(value.stations))
    && (value.platformOutlines === undefined || (Array.isArray(value.platformOutlines) && value.platformOutlines.every(isPlatformOutline)))
    && (value.metadata === undefined || isRecord(value.metadata));
}

/**
 * 函数：readProcessData1
 * 输入：
 * - filePath: string
 * 输出：
 * - 返回值: ProcessData1
 */
function readProcessData1(filePath: string): ProcessData1 {
  const data = readJSON(filePath);
  if (!isProcessData1(data)) {
    throw new Error(`${filePath} must contain data-process-1 graph data.`);
  }
  return data;
}

/**
 * 函数：buildCloseEdges
 * 输入：
 * - closePairs: Record<string, string[]>
 * 输出：
 * - 返回值: Array<[string, string]>
 */
function buildCloseEdges(closePairs: Record<string, string[]>): Array<[string, string]> {
  return Object.entries(closePairs).flatMap(([x, neighbors]) =>
    neighbors
      .filter((y) => x < y)
      .map((y): [string, string] => [x, y])
  );
}

/**
 * 功能：建立节点到包含它的铁路 way ID 集合的反向索引。
 * 输入：待清理的铁路 way。
 * 输出：以节点 ID 为键、way ID 集合为值的索引。
 * 副作用：无。
 */
function buildNodeWayIdMap(ways: WayNodeIdRecord[]): NodeWayIdMap {
  const nodeWayIds: NodeWayIdMap = {};
  for (const way of ways) {
    const wayId = String(way.id);
    for (const nodeId of way.nodes) {
      if (!nodeWayIds[nodeId]) nodeWayIds[nodeId] = new Set();
      nodeWayIds[nodeId]!.add(wayId);
    }
  }
  return nodeWayIds;
}

/**
 * 功能：判断两个节点是否同时属于至少一条铁路 way。
 * 输入：两个节点各自所属的 way ID 集合；无归属时允许缺失。
 * 输出：存在共同 way 时返回 true。
 * 副作用：无。
 */
function haveSharedWay(first: Set<string> | undefined, second: Set<string> | undefined): boolean {
  if (!first || !second) return false;
  const [smaller, larger] = first.size <= second.size ? [first, second] : [second, first];
  return Array.from(smaller).some((wayId) => larger.has(wayId));
}

/**
 * 功能：提取距离小于阈值、但没有共同铁路 way 的节点对。
 * 输入：近邻查询结果、节点坐标和铁路 way。
 * 输出：去重后的节点对，包含距离、坐标以及各自所属 way ID。
 * 边界：任一节点不属于铁路 way 时忽略该节点对。
 * 副作用：无。
 */
export function extractNearPointPairsFromDifferentWays(
  closePairs: Record<string, string[]>,
  coordinates: CoordMap,
  ways: WayNodeIdRecord[],
): NearPointDifferentWayPair[] {
  const nodeWayIds = buildNodeWayIdMap(ways);
  return buildCloseEdges(closePairs).flatMap(([firstId, secondId]) => {
    const firstWayIds = nodeWayIds[firstId];
    const secondWayIds = nodeWayIds[secondId];
    if (!firstWayIds?.size || !secondWayIds?.size) return [];
    if (haveSharedWay(firstWayIds, secondWayIds)) return [];
    const firstCoordinate = coordinates[firstId];
    const secondCoordinate = coordinates[secondId];
    if (!firstCoordinate || !secondCoordinate) return [];

    const distanceMeters = calculateDistance(
      firstCoordinate[0],
      firstCoordinate[1],
      secondCoordinate[0],
      secondCoordinate[1],
    ) * 1000;
    return [{
      distanceMeters: Number(distanceMeters.toFixed(6)),
      nodes: [
        {
          id: firstId,
          coordinate: firstCoordinate,
          wayIds: Array.from(firstWayIds).sort(),
        },
        {
          id: secondId,
          coordinate: secondCoordinate,
          wayIds: Array.from(secondWayIds).sort(),
        },
      ],
    }];
  });
}

/**
 * 函数：buildNodeDegree
 * 输入：
 * - ways: WayNodeIdRecord[]
 * 输出：
 * - 返回值: Record<string, number>
 */
function buildNodeDegree(ways: WayNodeIdRecord[]): Record<string, number> {
  const degree: Record<string, number> = {};
  for (const way of ways) {
    for (const node of way.nodes) {
      degree[node] = (degree[node] || 0) + 1;
    }
  }
  return degree;
}

/**
 * 函数：splitWayByDegree
 * 输入：
 * - way: WayNodeIdRecord
 * - degree: Record<string, number>
 * 输出：
 * - 返回值: WayNodeIdRecord[]
 */
function splitWayByDegree(way: WayNodeIdRecord, degree: Record<string, number>): WayNodeIdRecord[] {
  const nodes = way.nodes;
  if (!nodes.slice(1, -1).some((node) => (degree[node] || 0) > 1)) {
    return [way];
  }

  const parts: WayNodeIdRecord[] = [];
  let start = 0;
  let index = 1;
  for (let i = 1; i < nodes.length; i++) {
    const node = nodes[i];
    if ((node !== undefined && (degree[node] || 0) > 1) || i === nodes.length - 1) {
      parts.push({
        ...way,
        id: `${way.id}_${index}`,
        nodes: nodes.slice(start, i + 1),
      });
      index++;
      start = i;
    }
  }
  return parts;
}

/**
 * 函数：buildWayEndpointEdges
 * 输入：
 * - ways: WayNodeIdRecord[]
 * 输出：
 * - 返回值: Array<[string, string]>
 */
function buildWayEndpointEdges(ways: WayNodeIdRecord[]): Array<[string, string]> {
  return ways
    .filter((way) => way.nodes.length >= 2)
    .map((way): [string, string] => [way.nodes[0]!, way.nodes[way.nodes.length - 1]!]);
}

/**
 * 函数：keepTopConnectedComponents
 * 输入：
 * - components: string[][]
 * - topN: number
 * 输出：
 * - 返回值: Set<string>
 */
function keepTopConnectedComponents(components: string[][], topN: number): Set<string> {
  return new Set(
    components
      .slice()
      .sort((a, b) => b.length - a.length)
      .slice(0, topN)
      .flat()
  );
}

/**
 * 函数：filterNodesByWays
 * 输入：
 * - nodes: NodeTuple[]
 * - ways: WayNodeIdRecord[]
 * 输出：
 * - 返回值: NodeTuple[]
 */
function filterNodesByWays(nodes: NodeTuple[], ways: WayNodeIdRecord[]): NodeTuple[] {
  const validNodes = new Set(ways.flatMap((way) => way.nodes));
  return nodes.filter(([id]) => validNodes.has(id));
}

/**
 * 函数：splitWays
 * 功能：
 * - 基于节点度数拆分被中间接入的 `way`，把一条长边切分为多段拓扑边。
 * 副作用：
 * - 无（返回新的数据对象，不直接修改入参 `currentData`）。
 * 输入：
 * - currentData: ProcessData1
 * 输出：
 * - 返回值: ProcessData1
 */
function splitWays(currentData: ProcessData1, diagnostics: string[]): ProcessData1 { // 如果一个 way 的中间被其他 way 接入，则将其拆分成多个部分
  const degree = buildNodeDegree(currentData.ways);
  const ways = currentData.ways.flatMap((way) => splitWayByDegree(way, degree));

  diagnostics.push(`split into ${ways.length} ways`);
  return {
    ...currentData,
    ways,
  };
}

/**
 * 函数：checkConnect
 * 功能：
 * - 计算 `way` 端点连通分量，仅保留最大的前 3 个连通块对应的边与节点。
 * 副作用：
 * - 无（返回过滤后的新数据对象，不直接修改入参 `currentData`）。
 * 输入：
 * - currentData: ProcessData1
 * 输出：
 * - 返回值: ProcessData1
 */
function checkConnect(currentData: ProcessData1, diagnostics: string[]): ProcessData1 { // 检查连通性
  const edges = buildWayEndpointEdges(currentData.ways);
  const components = getConnectComponents(edges);
  const sortedComponents = components.slice().sort((a, b) => b.length - a.length); // 将联通块从大到小排序
  diagnostics.push(`Size of TOP5 connected components: ${sortedComponents.slice(0, 5).map((c) => c.length)}`);

  const keepNodes = keepTopConnectedComponents(sortedComponents, 3); // 取前 3 个 (CR, TRA, THSR)
  const ways = currentData.ways.filter((way) => {
    const firstNode = way.nodes[0];
    return firstNode !== undefined && keepNodes.has(firstNode);
  });
  const nodes = filterNodesByWays(currentData.nodes, ways);
  return {
    ...currentData,
    ways,
    nodes,
  };
  // }
}

/**
 * 功能：清理铁路拓扑，但保留所有原始节点 ID，不合并坐标接近或重合的节点。
 * 输入：第一阶段生成的铁路图数据。
 * 输出：完成 way 拆分和主要连通分量筛选的数据。
 * 副作用：不修改输入数据，只追加本次调用的诊断；不写文件或控制台。
 */
export function buildDataProcess2Output(currentData: ProcessData1, diagnostics: string[] = []): ProcessData1 {
  return checkConnect(splitWays(currentData, diagnostics), diagnostics);
}

function runDataProcess1(projectName: string): void {
  console.log('\n\n>>> data-process-1.ts');
  const data = readProcessData1(`${PROJECTS_DIRECTORY}/${projectName}/data-process-1.json`);
  const coordinates: CoordMap = Object.fromEntries(data.nodes);

  console.log(data.nodes.length + ' nodes');
  console.log(data.ways.length + ' ways');

  const closePairs = findClosePairs(
    coordinates,
    coordinates,
    CLOSE_POINT_DISTANCE_METERS,
  );
  const nearPointsFromDifferentWays = extractNearPointPairsFromDifferentWays(
    closePairs,
    coordinates,
    data.ways,
  );
  const diagnosticPath = `${PROJECTS_DIRECTORY}/${projectName}/data-process-2-near-points-different-ways.json`;
  writeJSON(diagnosticPath, {
    metadata: data.metadata || {},
    distanceThresholdMeters: CLOSE_POINT_DISTANCE_METERS,
    pairCount: nearPointsFromDifferentWays.length,
    pairs: nearPointsFromDifferentWays,
  });
  console.log(`Extracted ${nearPointsFromDifferentWays.length} near point pairs from different ways`);

  const diagnostics: string[] = [];
  const outputData = buildDataProcess2Output(data, diagnostics);
  diagnostics.forEach((message) => console.log(message));

  writeJSON(`${PROJECTS_DIRECTORY}/${projectName}/data-process-2.json`, outputData);
}

function isMainModule(): boolean {
  if (!process.argv[1]) return false;
  return import.meta.url === pathToFileURL(process.argv[1]).href;
}

if (isMainModule()) {
  runDataProcess1(parseProjectName());
}
