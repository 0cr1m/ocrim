import type { Coord2D, NodeId, WayId, NodeTuple, WayTagMap, WayNodeIdRecord, WaySegment, WayMergedRecord, StationRecord, StationMap } from '../contracts.ts';
import { readJSON, writeJSON } from '../lib/json-io.ts';
import { parseProjectName } from '../lib/pipeline-options.ts';
import { PROJECTS_DIRECTORY } from '../../config/paths.mts';
/** 阶段 3：阶段算法保留在本文件，通用 I/O、参数和数据契约共用。 */
import { isUnnamedRailway } from '../../core/rules.ts';

import { pathToFileURL } from 'node:url';

// 图连接与节点合并

/** 连通分量与度为 2 的节点合并；只处理图结构。 */
type GraphNodeId = string | number;

type MergeEdgeInput = [GraphNodeId, GraphNodeId, GraphNodeId];

type MergedGraphPathItem = [GraphNodeId, number];

type MergeEdgeRecord = [GraphNodeId, GraphNodeId, MergedGraphPathItem[]];

/**
 * 函数：mergeDeg2Nodes
 * 输入：
 * - edges: Array<[string | number, string | number, string | number]>
 * - fixNodes: Set<string | number>
 * - keepClosedPath: 可选的闭合路线保留规则
 * 输出：
 * - 返回值: Array<Array<[string | number, number]>>
 */
export function mergeDeg2Nodes(
    edges: MergeEdgeInput[],
    fixNodes: Set<GraphNodeId>,
    keepClosedPath?: (path: readonly MergedGraphPathItem[]) => boolean,
): MergedGraphPathItem[][] {
    const nodeDict = new Map<GraphNodeId, GraphNodeId[]>();
    const edgesDict = new Map<GraphNodeId, MergeEdgeRecord>();

    // 初始化 nodeDict 和 edgesDict
    for (const [id, st, ed] of edges) {
        if (!nodeDict.has(st)) nodeDict.set(st, []);
        if (!nodeDict.has(ed)) nodeDict.set(ed, []);

        nodeDict.get(st)!.push(id);
        nodeDict.get(ed)!.push(id);
        edgesDict.set(id, [st, ed, [[id, 0]]]);
    }

    // 合并度为2的非固定节点
    for (const [node, nodeEdges] of nodeDict.entries()) {
        if (!fixNodes.has(node) && nodeEdges.length === 2) {
            const [id0, id1] = nodeEdges;
            if (id0 === undefined || id1 === undefined) continue;

            if (id0 === id1) {
                const closedEdge = edgesDict.get(id0);
                if (closedEdge && !keepClosedPath?.(closedEdge[2])) edgesDict.delete(id0);
                continue;
            }

            // 辅助函数：反转边的方向
            const rev = (edge: MergeEdgeRecord): MergeEdgeRecord => {
                const [u, v, w] = edge;
                const reversedW: MergedGraphPathItem[] = [...w].reverse().map(([p, q]) => [p, 1 - q]);
                return [v, u, reversedW];
            };

            // 确保边 id0 的终点是当前节点
            const currentEdge0 = edgesDict.get(id0);
            const currentEdge1 = edgesDict.get(id1);
            if (!currentEdge0 || !currentEdge1) {
                continue;
            }
            if (currentEdge0[1] !== node) {
                edgesDict.set(id0, rev(currentEdge0));
            }

            // 确保边 id1 的起点是当前节点
            if (currentEdge1[0] !== node) {
                edgesDict.set(id1, rev(currentEdge1));
            }

            const edge0 = edgesDict.get(id0);
            const edge1 = edgesDict.get(id1);
            if (!edge0 || !edge1) {
                continue;
            }

            const newEdge: MergeEdgeRecord = [
                edge0[0],
                edge1[1],
                edge0[2].concat(edge1[2])
            ];
            edgesDict.set(id0, newEdge);

            // 更新 nodeDict
            const endNode = edge1[1];
            nodeDict.set(endNode, (nodeDict.get(endNode) || []).map((x: GraphNodeId) => (x === id1 ? id0 : x)));
            edgesDict.delete(id1);
        }
    }

    // 返回路径信息
    return Array.from(edgesDict.values()).map((p) => p[2]);
}

// 空间几何与网格

type GridCoordinate = [number, number, ...number[]];

type Bounds = { minX: number; minY: number; maxX: number; maxY: number };

type NonZeroSegment = { start: GridCoordinate; end: GridCoordinate; dx: number; dy: number };

type PolylineGridCellEntry = { key: string; gridX: number; gridY: number };

type PolylineGridAreaEntry = { key: string; leftArea: number };

/**
 * Calculates the shortest distance from a point to a line segment in a 2D plane.
 * @param {number[]} p - The point [x, y].
 * @param {number[]} a - The start point of the segment [x, y].
 * @param {number[]} b - The end point of the segment [x, y].
 * @returns {number} The shortest distance.
 */
function pointToSegmentDistance(p: GridCoordinate, a: GridCoordinate, b: GridCoordinate): number {
    const [px, py] = p;
    const [ax, ay] = a;
    const [bx, by] = b;

    // Vector AB
    const abx = bx - ax;
    const aby = by - ay;
    // Vector PA
    const pax = px - ax;
    const pay = py - ay;

    const abLenSq = abx * abx + aby * aby;
    if (abLenSq === 0) {
        // a and b are the same point
        return Math.hypot(px - ax, py - ay);
    }

    let t = (pax * abx + pay * aby) / abLenSq;
    t = Math.max(0, Math.min(1, t)); // Clamp t to the [0, 1] range

    const nearestX = ax + t * abx;
    const nearestY = ay + t * aby;
    return Math.hypot(px - nearestX, py - nearestY);
}

export class Grid {
    gridSize: number;

    /**
     * Initializes the geometry grid.
     * @param {number} distanceThreshold - The size of each grid cell (in meters).
     */
    constructor(distanceThreshold: number) {
        this.gridSize = distanceThreshold;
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
     * Gets the bounds of one grid cell.
     * @param {number} gridX - The grid x-index.
     * @param {number} gridY - The grid y-index.
     * @returns {{ minX: number, minY: number, maxX: number, maxY: number }} The cell bounds.
     */
    getGridBounds(gridX: number, gridY: number): Bounds {
        const minX = gridX * this.gridSize;
        const minY = gridY * this.gridSize;
        return {
            minX,
            minY,
            maxX: minX + this.gridSize,
            maxY: minY + this.gridSize,
        };
    }

    /**
     * Removes consecutive duplicate points.
     * @param {Array<number[]>} points - A list of points [[x, y], ...].
     * @param {number} epsilon - Tolerance for duplicate detection.
     * @returns {Array<number[]>} Points without consecutive duplicates.
     */
    dedupeSequentialPoints(points: GridCoordinate[], epsilon = 1e-9): GridCoordinate[] {
        if (!Array.isArray(points) || points.length === 0) {
            return [];
        }

        const deduped: GridCoordinate[] = [points[0]!];
        for (let i = 1; i < points.length; i++) {
            const [prevX, prevY] = deduped[deduped.length - 1]!;
            const [x, y] = points[i]!;
            if (Math.abs(prevX - x) <= epsilon && Math.abs(prevY - y) <= epsilon) {
                continue;
            }
            deduped.push(points[i]!);
        }
        return deduped;
    }

    /**
     * Gets the first or last non-zero polyline segment.
     * @param {Array<number[]>} lineCoords - Polyline coordinates [[x, y], ...].
     * @param {boolean} fromStart - Whether to scan from the start.
     * @returns {{ start: number[], end: number[], dx: number, dy: number } | null} The segment.
     */
    getNonZeroSegment(lineCoords: GridCoordinate[], fromStart = true): NonZeroSegment | null {
        if (!Array.isArray(lineCoords) || lineCoords.length < 2) {
            return null;
        }

        if (fromStart) {
            for (let i = 0; i < lineCoords.length - 1; i++) {
                const start = lineCoords[i]!;
                const end = lineCoords[i + 1]!;
                const dx = end[0] - start[0];
                const dy = end[1] - start[1];
                if (dx !== 0 || dy !== 0) {
                    return { start, end, dx, dy };
                }
            }
            return null;
        }

        for (let i = lineCoords.length - 2; i >= 0; i--) {
            const start = lineCoords[i]!;
            const end = lineCoords[i + 1]!;
            const dx = end[0] - start[0];
            const dy = end[1] - start[1];
            if (dx !== 0 || dy !== 0) {
                return { start, end, dx, dy };
            }
        }
        return null;
    }

    /**
     * Projects a ray from one point to the boundary of an axis-aligned box.
     * @param {number[]} point - Start point [x, y].
     * @param {number} dx - Ray direction x-component.
     * @param {number} dy - Ray direction y-component.
     * @param {{ minX: number, minY: number, maxX: number, maxY: number }} bounds - Box bounds.
     * @returns {number[] | null} The boundary intersection point.
     */
    projectRayToBounds(point: GridCoordinate, dx: number, dy: number, bounds: Bounds): GridCoordinate | null {
        const [x, y] = point;
        const epsilon = 1e-9;
        let bestT = Infinity;
        let bestPoint: GridCoordinate | null = null;

        const tryUpdate = (t: number, px: number, py: number): void => {
            if (t < epsilon || t >= bestT) {
                return;
            }
            if (px < bounds.minX - epsilon || px > bounds.maxX + epsilon) {
                return;
            }
            if (py < bounds.minY - epsilon || py > bounds.maxY + epsilon) {
                return;
            }
            bestT = t;
            bestPoint = [
                Math.min(bounds.maxX, Math.max(bounds.minX, px)),
                Math.min(bounds.maxY, Math.max(bounds.minY, py)),
            ];
        };

        if (dx > epsilon) {
            const t = (bounds.maxX - x) / dx;
            tryUpdate(t, bounds.maxX, y + t * dy);
        } else if (dx < -epsilon) {
            const t = (bounds.minX - x) / dx;
            tryUpdate(t, bounds.minX, y + t * dy);
        }

        if (dy > epsilon) {
            const t = (bounds.maxY - y) / dy;
            tryUpdate(t, x + t * dx, bounds.maxY);
        } else if (dy < -epsilon) {
            const t = (bounds.minY - y) / dy;
            tryUpdate(t, x + t * dx, bounds.minY);
        }

        return bestPoint;
    }

    /**
     * Converts a boundary point to its clockwise position on the box perimeter.
     * @param {number[]} point - Boundary point [x, y].
     * @param {{ minX: number, minY: number, maxX: number, maxY: number }} bounds - Box bounds.
     * @returns {number} The clockwise perimeter distance from the bottom-left corner.
     */
    getBoundaryPosition(point: GridCoordinate, bounds: Bounds): number {
        const [x, y] = point;
        const width = bounds.maxX - bounds.minX;
        const height = bounds.maxY - bounds.minY;
        const epsilon = 1e-7;

        if (Math.abs(y - bounds.minY) <= epsilon) {
            return x - bounds.minX;
        }
        if (Math.abs(x - bounds.maxX) <= epsilon) {
            return width + (y - bounds.minY);
        }
        if (Math.abs(y - bounds.maxY) <= epsilon) {
            return width + height + (bounds.maxX - x);
        }
        if (Math.abs(x - bounds.minX) <= epsilon) {
            return width * 2 + height + (bounds.maxY - y);
        }

        throw new Error(`Point ${point} is not on the boundary.`);
    }

    /**
     * Builds the clockwise boundary path between two boundary points.
     * @param {number[]} from - Start boundary point [x, y].
     * @param {number[]} to - End boundary point [x, y].
     * @param {{ minX: number, minY: number, maxX: number, maxY: number }} bounds - Box bounds.
     * @returns {Array<number[]>} The boundary polyline.
     */
    buildClockwiseBoundaryPath(from: GridCoordinate, to: GridCoordinate, bounds: Bounds): GridCoordinate[] {
        const width = bounds.maxX - bounds.minX;
        const height = bounds.maxY - bounds.minY;
        const perimeter = 2 * (width + height);
        const corners: Array<{ pos: number; point: GridCoordinate }> = [
            { pos: 0, point: [bounds.minX, bounds.minY] },
            { pos: width, point: [bounds.maxX, bounds.minY] },
            { pos: width + height, point: [bounds.maxX, bounds.maxY] },
            { pos: width * 2 + height, point: [bounds.minX, bounds.maxY] },
        ];
        const fromPos = this.getBoundaryPosition(from, bounds);
        const toPos = this.getBoundaryPosition(to, bounds);
        const distance = (toPos - fromPos + perimeter) % perimeter;
        const epsilon = 1e-9;

        if (distance <= epsilon) {
            return this.dedupeSequentialPoints([from, to]);
        }

        const path: GridCoordinate[] = [from];
        const orderedCorners = corners
            .map((corner) => ({
                ...corner,
                delta: (corner.pos - fromPos + perimeter) % perimeter,
            }))
            .filter(({ delta }) => delta > epsilon && delta < distance - epsilon)
            .sort((left, right) => left.delta - right.delta);
        for (const corner of orderedCorners) {
            path.push(corner.point);
        }
        path.push(to);
        return this.dedupeSequentialPoints(path);
    }

    /**
     * Builds the counter-clockwise boundary path between two boundary points.
     * @param {number[]} from - Start boundary point [x, y].
     * @param {number[]} to - End boundary point [x, y].
     * @param {{ minX: number, minY: number, maxX: number, maxY: number }} bounds - Box bounds.
     * @returns {Array<number[]>} The boundary polyline.
     */
    buildCounterClockwiseBoundaryPath(from: GridCoordinate, to: GridCoordinate, bounds: Bounds): GridCoordinate[] {
        return this.buildClockwiseBoundaryPath(to, from, bounds).slice().reverse();
    }

    /**
     * Checks whether a point lies on a line segment.
     * @param {number[]} point - Query point [x, y].
     * @param {number[]} segStart - Segment start [x, y].
     * @param {number[]} segEnd - Segment end [x, y].
     * @param {number} epsilon - Tolerance.
     * @returns {boolean} Whether the point lies on the segment.
     */
    isPointOnSegment(point: GridCoordinate, segStart: GridCoordinate, segEnd: GridCoordinate, epsilon = 1e-9): boolean {
        const [px, py] = point;
        const [x1, y1] = segStart;
        const [x2, y2] = segEnd;
        const cross = (px - x1) * (y2 - y1) - (py - y1) * (x2 - x1);
        if (Math.abs(cross) > epsilon) {
            return false;
        }

        const dot = (px - x1) * (px - x2) + (py - y1) * (py - y2);
        return dot <= epsilon;
    }

    /**
     * Checks whether a point lies inside or on the boundary of a polygon.
     * @param {number[]} point - Query point [x, y].
     * @param {Array<number[]>} polygon - Polygon vertices [[x, y], ...].
     * @returns {boolean} Whether the point lies inside the polygon.
     */
    pointInPolygon(point: GridCoordinate, polygon: GridCoordinate[]): boolean {
        if (!Array.isArray(polygon) || polygon.length < 3) {
            return false;
        }

        for (let i = 0; i < polygon.length; i++) {
            const current = polygon[i]!;
            const next = polygon[(i + 1) % polygon.length]!;
            if (this.isPointOnSegment(point, current, next, 1e-7)) {
                return true;
            }
        }

        const [x, y] = point;
        let inside = false;
        for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
            const [xi, yi] = polygon[i]!;
            const [xj, yj] = polygon[j]!;
            const intersect = ((yi > y) !== (yj > y))
                && (x < ((xj - xi) * (y - yi)) / (yj - yi) + xi);
            if (intersect) {
                inside = !inside;
            }
        }
        return inside;
    }

    /**
     * Calculates the signed polygon area.
     * @param {Array<number[]>} polygon - Polygon vertices [[x, y], ...].
     * @returns {number} The signed area.
     */
    polygonSignedArea(polygon: GridCoordinate[]): number {
        if (!Array.isArray(polygon) || polygon.length < 3) {
            return 0;
        }

        let area2 = 0;
        for (let i = 0; i < polygon.length; i++) {
            const [x1, y1] = polygon[i]!;
            const [x2, y2] = polygon[(i + 1) % polygon.length]!;
            area2 += x1 * y2 - x2 * y1;
        }
        return area2 / 2;
    }

    /**
     * Clips a polygon against one half-plane.
     * @param {Array<number[]>} polygon - Polygon vertices [[x, y], ...].
     * @param {(point: number[]) => boolean} isInside - Half-plane test.
     * @param {(start: number[], end: number[]) => number[]} intersect - Segment intersection calculator.
     * @returns {Array<number[]>} The clipped polygon.
     */
    clipPolygonHalfPlane(
        polygon: GridCoordinate[],
        isInside: (point: GridCoordinate) => boolean,
        intersect: (start: GridCoordinate, end: GridCoordinate) => GridCoordinate
    ): GridCoordinate[] {
        if (!Array.isArray(polygon) || polygon.length === 0) {
            return [];
        }

        const output: GridCoordinate[] = [];
        for (let i = 0; i < polygon.length; i++) {
            const current = polygon[i]!;
            const prev = polygon[(i + polygon.length - 1) % polygon.length]!;
            const currentInside = isInside(current);
            const prevInside = isInside(prev);

            if (currentInside) {
                if (!prevInside) {
                    output.push(intersect(prev, current));
                }
                output.push(current);
            } else if (prevInside) {
                output.push(intersect(prev, current));
            }
        }

        return this.dedupeSequentialPoints(output);
    }

    /**
     * Clips a polygon to an axis-aligned rectangle.
     * @param {Array<number[]>} polygon - Polygon vertices [[x, y], ...].
     * @param {{ minX: number, minY: number, maxX: number, maxY: number }} bounds - Rectangle bounds.
     * @returns {Array<number[]>} The clipped polygon.
     */
    clipPolygonToRect(polygon: GridCoordinate[], bounds: Bounds): GridCoordinate[] {
        const epsilon = 1e-9;
        let clipped = this.dedupeSequentialPoints(polygon);

        clipped = this.clipPolygonHalfPlane(
            clipped,
            ([x]) => x >= bounds.minX - epsilon,
            (start, end) => {
                const [x1, y1] = start;
                const [x2, y2] = end;
                if (Math.abs(x2 - x1) <= epsilon) {
                    return [bounds.minX, y1];
                }
                const t = (bounds.minX - x1) / (x2 - x1);
                return [bounds.minX, y1 + t * (y2 - y1)];
            }
        );
        clipped = this.clipPolygonHalfPlane(
            clipped,
            ([x]) => x <= bounds.maxX + epsilon,
            (start, end) => {
                const [x1, y1] = start;
                const [x2, y2] = end;
                if (Math.abs(x2 - x1) <= epsilon) {
                    return [bounds.maxX, y1];
                }
                const t = (bounds.maxX - x1) / (x2 - x1);
                return [bounds.maxX, y1 + t * (y2 - y1)];
            }
        );
        clipped = this.clipPolygonHalfPlane(
            clipped,
            ([, y]) => y >= bounds.minY - epsilon,
            (start, end) => {
                const [x1, y1] = start;
                const [x2, y2] = end;
                if (Math.abs(y2 - y1) <= epsilon) {
                    return [x1, bounds.minY];
                }
                const t = (bounds.minY - y1) / (y2 - y1);
                return [x1 + t * (x2 - x1), bounds.minY];
            }
        );
        clipped = this.clipPolygonHalfPlane(
            clipped,
            ([, y]) => y <= bounds.maxY + epsilon,
            (start, end) => {
                const [x1, y1] = start;
                const [x2, y2] = end;
                if (Math.abs(y2 - y1) <= epsilon) {
                    return [x1, bounds.maxY];
                }
                const t = (bounds.maxY - y1) / (y2 - y1);
                return [x1 + t * (x2 - x1), bounds.maxY];
            }
        );

        return this.dedupeSequentialPoints(clipped);
    }

    /**
     * Builds the polygon representing the area on the left side of a polyline.
     * @param {Array<number[]>} lineCoords - Polyline coordinates [[x, y], ...].
     * @returns {Array<number[]> | null} The left-side polygon, or null for degenerate input.
     */
    getPolylineLeftRegionPolygon(lineCoords: GridCoordinate[]): GridCoordinate[] | null {
        const normalizedCoords = this.dedupeSequentialPoints(lineCoords);
        if (normalizedCoords.length < 2) {
            return null;
        }

        const startSegment = this.getNonZeroSegment(normalizedCoords, true);
        const endSegment = this.getNonZeroSegment(normalizedCoords, false);
        if (!startSegment || !endSegment) {
            return null;
        }

        let minX = Infinity;
        let minY = Infinity;
        let maxX = -Infinity;
        let maxY = -Infinity;
        for (const [x, y] of normalizedCoords) {
            minX = Math.min(minX, x);
            minY = Math.min(minY, y);
            maxX = Math.max(maxX, x);
            maxY = Math.max(maxY, y);
        }

        const margin = Math.max(this.gridSize, 1);
        const bounds = {
            minX: minX - margin,
            minY: minY - margin,
            maxX: maxX + margin,
            maxY: maxY + margin,
        };
        const startBoundary = this.projectRayToBounds(
            startSegment.start,
            -startSegment.dx,
            -startSegment.dy,
            bounds
        );
        const endBoundary = this.projectRayToBounds(
            endSegment.end,
            endSegment.dx,
            endSegment.dy,
            bounds
        );
        if (!startBoundary || !endBoundary) {
            return null;
        }

        const lineWithBoundary = this.dedupeSequentialPoints([
            startBoundary,
            ...normalizedCoords,
            endBoundary,
        ]);

        const length = Math.hypot(startSegment.dx, startSegment.dy);
        if (length === 0) {
            return null;
        }
        const sampleOffset = Math.max(this.gridSize * 1e-4, 1e-6);
        const samplePoint: GridCoordinate = [
            (startSegment.start[0] + startSegment.end[0]) / 2 - (startSegment.dy / length) * sampleOffset,
            (startSegment.start[1] + startSegment.end[1]) / 2 + (startSegment.dx / length) * sampleOffset,
        ];

        const clockwiseBoundary = this.buildClockwiseBoundaryPath(endBoundary, startBoundary, bounds);
        const counterClockwiseBoundary = this.buildCounterClockwiseBoundaryPath(endBoundary, startBoundary, bounds);
        const clockwisePolygon = this.dedupeSequentialPoints([
            ...lineWithBoundary,
            ...clockwiseBoundary.slice(1),
        ]);
        const counterClockwisePolygon = this.dedupeSequentialPoints([
            ...lineWithBoundary,
            ...counterClockwiseBoundary.slice(1),
        ]);

        if (this.pointInPolygon(samplePoint, clockwisePolygon)) {
            return clockwisePolygon;
        }
        if (this.pointInPolygon(samplePoint, counterClockwisePolygon)) {
            return counterClockwisePolygon;
        }

        return Math.abs(this.polygonSignedArea(clockwisePolygon)) >= Math.abs(this.polygonSignedArea(counterClockwisePolygon))
            ? clockwisePolygon
            : counterClockwisePolygon;
    }

    /**
     * Calculates the intersection area between a polygon and one grid cell.
     * @param {Array<number[]>} polygon - Polygon vertices [[x, y], ...].
     * @param {number} gridX - The grid x-index.
     * @param {number} gridY - The grid y-index.
     * @returns {number} The clipped area.
     */
    getPolygonGridIntersectionArea(polygon: GridCoordinate[], gridX: number, gridY: number): number {
        const bounds = this.getGridBounds(gridX, gridY);
        const clipped = this.clipPolygonToRect(polygon, bounds);
        const area = Math.abs(this.polygonSignedArea(clipped));
        const cellArea = this.gridSize * this.gridSize;
        const epsilon = 1e-6;
        if (area <= epsilon) {
            return 0;
        }
        if (area >= cellArea - epsilon) {
            return cellArea;
        }
        return area;
    }

    /**
     * Finds all grid cells that a line segment passes through using a DDA-like algorithm.
     * @param {number} x1 - Start x-coordinate of the line.
     * @param {number} y1 - Start y-coordinate of the line.
     * @param {number} x2 - End x-coordinate of the line.
     * @param {number} y2 - End y-coordinate of the line.
     * @returns {Array<number[]>} A list of grid cells [gridX, gridY] the line intersects.
     */
    lineThroughGrids(x1: number, y1: number, x2: number, y2: number): Array<[number, number]> {
        const [gridX1, gridY1] = this.pointToGrid(x1, y1);
        const [gridX2, gridY2] = this.pointToGrid(x2, y2);

        const grids: Array<[number, number]> = [[gridX1, gridY1]];
        if (gridX1 === gridX2 && gridY1 === gridY2) {
            return grids;
        }

        const dx = x2 - x1;
        const dy = y2 - y1;

        const stepX = dx === 0 ? 0 : (dx > 0 ? 1 : -1);
        const stepY = dy === 0 ? 0 : (dy > 0 ? 1 : -1);

        const nextGridX = stepX > 0 ? (gridX1 + 1) * this.gridSize : gridX1 * this.gridSize;
        const nextGridY = stepY > 0 ? (gridY1 + 1) * this.gridSize : gridY1 * this.gridSize;

        let tMaxX = stepX === 0 ? Infinity : (nextGridX - x1) / dx;
        let tMaxY = stepY === 0 ? Infinity : (nextGridY - y1) / dy;

        const tDeltaX = stepX === 0 ? Infinity : Math.abs(this.gridSize / dx);
        const tDeltaY = stepY === 0 ? Infinity : Math.abs(this.gridSize / dy);

        let currentGridX = gridX1;
        let currentGridY = gridY1;

        while (currentGridX !== gridX2 || currentGridY !== gridY2) {
            if (tMaxX < tMaxY) {
                currentGridX += stepX;
                tMaxX += tDeltaX;
            } else if (tMaxY < tMaxX) {
                currentGridY += stepY;
                tMaxY += tDeltaY;
            } else {
                currentGridX += stepX;
                currentGridY += stepY;
                tMaxX += tDeltaX;
                tMaxY += tDeltaY;
            }
            grids.push([currentGridX, currentGridY]);
        }

        return grids;
    }

    /**
     * Gets all grid cell keys a polyline passes through.
     * @param {Array<number[]>} lineCoords - Polyline coordinates [[x, y], ...].
     * @param {{ withLeftArea?: boolean }} [options] - Extra return options.
     * @returns {string[] | Array<{ key: string, leftArea: number }>} A de-duplicated grid list.
     */
    getPolylineGridKeys(lineCoords: GridCoordinate[], options?: { withLeftArea?: false }): string[];
    getPolylineGridKeys(lineCoords: GridCoordinate[], options: { withLeftArea: true }): PolylineGridAreaEntry[];
    getPolylineGridKeys(
        lineCoords: GridCoordinate[],
        options: { withLeftArea?: boolean } = {}
    ): string[] | PolylineGridAreaEntry[] {
        if (!Array.isArray(lineCoords) || lineCoords.length === 0) {
            return [];
        }

        const { withLeftArea = false } = options;
        const keySet = new Set<string>();
        const gridEntries: PolylineGridCellEntry[] = [];
        const pushGrid = (gridX: number, gridY: number): void => {
            const key = `${gridX},${gridY}`;
            if (keySet.has(key)) {
                return;
            }
            keySet.add(key);
            gridEntries.push({ key, gridX, gridY });
        };

        if (lineCoords.length === 1) {
            const [x, y] = lineCoords[0]!;
            const [gridX, gridY] = this.pointToGrid(x, y);
            pushGrid(gridX, gridY);
        } else {
            for (let i = 0; i < lineCoords.length - 1; i++) {
                const [x1, y1] = lineCoords[i]!;
                const [x2, y2] = lineCoords[i + 1]!;
                const grids = this.lineThroughGrids(x1, y1, x2, y2);

                for (const [gridX, gridY] of grids) {
                    pushGrid(gridX, gridY);
                }
            }
        }

        if (!withLeftArea) {
            return gridEntries.map(({ key }) => key);
        }

        const leftRegionPolygon = this.getPolylineLeftRegionPolygon(lineCoords);
        return gridEntries.map(({ key, gridX, gridY }) => ({
            key,
            leftArea: leftRegionPolygon
                ? this.getPolygonGridIntersectionArea(leftRegionPolygon, gridX, gridY)
                : 0,
        }));
    }

}

/**
 * Simplifies a polyline using the Ramer-Douglas-Peucker algorithm.
 * @param {Array<Array<number>>} nodes - List of node coordinates.
 * @param {number} epsilon - The distance threshold.
 * @returns {Array<number|string>} Simplified list of node IDs.
 */
export function ramerDouglasPeucker(nodes: GridCoordinate[], epsilon: number): GridCoordinate[] {
    if (nodes.length < 2) {
        return nodes;
    }

    /**
     * 函数：rdpRec
     * 输入：
     * - start: number
     * - end: number
     * 输出：
     * - 返回值: Record<string, unknown>
     */
    const rdpRec = (start: number, end: number): GridCoordinate[] => {
        let maxDist = 0;
        let index = -1;

        for (let i = start + 1; i < end; i++) {
            const dist = pointToSegmentDistance(nodes[i]!, nodes[start]!, nodes[end]!);
            if (dist > maxDist) {
                maxDist = dist;
                index = i;
            }
        }

        if (maxDist > epsilon) {
            const leftNodes: GridCoordinate[] = rdpRec(start, index);
            const rightNodes: GridCoordinate[] = rdpRec(index, end);
            return leftNodes.slice(0, -1).concat(rightNodes);
        } else {
            return [nodes[start]!, nodes[end]!];
        }
    };

    return rdpRec(0, nodes.length - 1);
}

// 站点轮廓筛选

/**
 * 功能：移除站区、站房和站台几何，保留站点名称、位置与线路图字段。
 * 输入：原始或已编码的车站记录。
 * 输出：不含轮廓字段的新记录；原记录没有轮廓时仍返回副本。
 * 副作用：无，不修改输入记录。
 */
export function withoutStationOutlines(station: StationRecord): StationRecord {
  const nextStation = { ...station };
  delete nextStation.buildingOutline;
  delete nextStation.trainStationBuildingOutlines;
  delete nextStation.relationOutlines;
  delete nextStation.trainStationBuildingRelationOutlines;
  delete nextStation.platformOutlines;
  return nextStation;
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
 * 功能：判断值是否为绝对坐标组成的闭合轮廓。
 * 输入：待检查的未知值。
 * 输出：二维坐标数组类型谓词；至少包含三个顶点和一个闭合终点。
 * 副作用：无。
 */
function isClosedCoordPath(value: unknown): value is Coord2D[] {
  if (!Array.isArray(value) || value.length < 4 || !value.every(isCoord2D)) return false;
  const first = value[0]!;
  const last = value[value.length - 1]!;
  return first[0] === last[0] && first[1] === last[1];
}

/**
 * 功能：判断值是否为闭合轮廓列表。
 * 输入：待检查的未知值。
 * 输出：全部条目均为闭合绝对坐标环时返回 true。
 * 副作用：无。
 */
function isClosedCoordPathList(value: unknown): value is Coord2D[][] {
  return Array.isArray(value) && value.every(isClosedCoordPath);
}

/**
 * 功能：判断值是否为多边形列表，每个多边形至少包含一个闭合外环。
 * 输入：待检查的未知值。
 * 输出：嵌套轮廓结构有效时返回 true。
 * 副作用：无。
 */
function isClosedCoordPolygonList(value: unknown): value is Coord2D[][][] {
  return Array.isArray(value)
    && value.every((polygon) => Array.isArray(polygon) && polygon.length > 0 && polygon.every(isClosedCoordPath));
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

/**
 * 功能：判断输入是否为车站记录。
 * 输入：待检查的未知值。
 * 输出：车站记录类型谓词。
 * 副作用：无。
 */
function isStationRecord(value: unknown): value is StationMap[string] {
  return isRecord(value)
    && typeof value.id === 'string'
    && typeof value.name === 'string'
    && typeof value.networkId === 'string'
    && isCoord2D(value.pos)
    && (value.buildingOutline === undefined || isClosedCoordPath(value.buildingOutline))
    && (value.trainStationBuildingOutlines === undefined || isClosedCoordPathList(value.trainStationBuildingOutlines))
    && (value.relationOutlines === undefined || isClosedCoordPolygonList(value.relationOutlines))
    && (value.trainStationBuildingRelationOutlines === undefined || isClosedCoordPolygonList(value.trainStationBuildingRelationOutlines))
    && (value.platformOutlines === undefined || (Array.isArray(value.platformOutlines)
      && value.platformOutlines.every((outline) => Array.isArray(outline) && outline.length >= 2 && outline.every(isCoord2D))))
    && (value.cityName === undefined || typeof value.cityName === 'string')
    && (value.nodes === undefined || (Array.isArray(value.nodes) && value.nodes.every(isNodeId)))
    && (value.display === undefined || isFiniteNumber(value.display))
    && (value.display_all === undefined || isFiniteNumber(value.display_all))
    && (value.display_highspeed === undefined || isFiniteNumber(value.display_highspeed))
    && (value.display_local === undefined || isFiniteNumber(value.display_local));
}

/**
 * 功能：判断输入是否为以名称索引的车站记录集合。
 * 输入：待检查的未知值。
 * 输出：车站集合类型谓词。
 * 副作用：无。
 */
export function isStationMap(value: unknown): value is StationMap {
  return isRecord(value) && Object.values(value).every(isStationRecord);
}

// 原始 OSM way 标识

/**
 * 功能：从流水线 way ID 中提取原始 OpenStreetMap way ID。
 * 输入：`w<OSM ID>`，以及边拆分后带下划线后缀的同源 ID。
 * 输出：可安全写入 JSON number 的 OSM way ID。
 * 副作用：无。
 * 边界与异常：格式不匹配、非正整数或超出 JavaScript 安全整数范围时抛错。
 */
export function extractOsmWayId(wayId: WayId): number {
  const match = /^w(\d+)(?:_|$)/.exec(String(wayId));
  const osmWayId = match?.[1] === undefined ? Number.NaN : Number(match[1]);
  if (!Number.isSafeInteger(osmWayId) || osmWayId <= 0) {
    throw new Error(`无法从流水线 way ID 提取 OSM way ID: ${String(wayId)}`);
  }
  return osmWayId;
}

// 本阶段处理与命令行入口

type PlainRecord = Record<string, unknown>;

type CoordMap = Record<string, Coord2D>;

type RawWayData = { ways: WayNodeIdRecord[], [k: string]: unknown };

type RawRouteInput = RawWayData & { nodes: NodeTuple[], stations: StationMap, metadata?: PlainRecord };

type RouteProcessData = { ways: WayMergedRecord[], stations: StationMap, [k: string]: unknown };

type DeltaEncodeResult = { encodedNodes: number[], lastNode: Coord2D };

type NodeIndexMap = Map<NodeId, number>;

type WorkingWay = WayNodeIdRecord & { tags: WayTagMap; len: number; del?: number };

type NodeAngleEntry = { wayId: WayId; angle: number };

type MergeEdge = [WayId, NodeId, NodeId];

type MergedPathEntry = [WayId, number];

type RelabeledStationsResult = {
    stationsWithNodes: StationMap;
    stationsWithoutNodes: StationMap;
    stationPosById: Map<string, Coord2D>;
};

function isCoordList(nodes: WaySegment['nodes']): nodes is Coord2D[] {
    return Array.isArray(nodes)
        && nodes.every((node) => Array.isArray(node) && node.length >= 2);
}

/**
 * 函数：isRawRouteInput
 * 输入：
 * - value: unknown
 * 输出：
 * - 返回值: value is RawRouteInput
 */
function isRawRouteInput(value: unknown): value is RawRouteInput {
    return isRecord(value)
        && Array.isArray(value.nodes)
        && value.nodes.every(isNodeTuple)
        && Array.isArray(value.ways)
        && value.ways.every(isWayNodeIdRecord)
        && isStationMap(value.stations)
        && (value.metadata === undefined || isRecord(value.metadata));
}

/**
 * 函数：readRawRouteInput
 * 输入：
 * - filePath: string
 * 输出：
 * - 返回值: RawRouteInput
 */
function readRawRouteInput(filePath: string): RawRouteInput {
    const data = readJSON(filePath);
    if (!isRawRouteInput(data)) {
        throw new Error(`${filePath} must contain data-process-3 route graph data.`);
    }
    return data;
}

/**
 * 函数：getAngle
 * 输入：
 * - node0: GridCoordinate
 * - node1: GridCoordinate
 * 输出：
 * - 返回值: number
 */
const getAngle = (node0: Coord2D, node1: Coord2D): number => {
    const dx = node0[0] - node1[0];
    const dy = node0[1] - node1[1];
    let r = Math.atan2(dy, dx) / Math.PI * 180;
    r = Math.round(r);
    if (r < 0) r += 360;
    return r;
};

/**
 * 函数：deleteUnusedWays
 * 功能：
 * - 基于端点度数与角度分布，递归标记不位于车站间有效通道上的边。
 * 副作用：
 * - 无（返回带 `del` 标记的新数据对象，不直接修改入参 `currentData`）。
 * 输入：
 * - currentData: RawRouteInput
 * - coordinates: CoordMap
 * - allStationNodes: Set<NodeId>
 * 输出：
 * - 返回值: RawRouteInput
 */
function deleteUnusedWays(
    currentData: RawRouteInput,
    coordinates: CoordMap,
    allStationNodes: Set<NodeId>
): RawRouteInput { // 删除不在两个车站中间的边
    const ways: WorkingWay[] = currentData.ways.map((way) => ({
        ...way,
        nodes: [...way.nodes],
        tags: { ...(way.tags || {}) },
        len: way.len ?? 0,
    }));
    const wayDict = new Map<WayId, WorkingWay>(ways.map((way) => [way.id, way]));
    const nodeDict: Record<string, NodeAngleEntry[]> = {};

    /**
     * 函数：shouldDelete
     * 输入：
     * - node: string | number
     * 输出：
     * - 返回值: boolean
     */
    const shouldDelete = (node: string): boolean => {
        if (!nodeDict[node] || nodeDict[node].length === 0) return false;
        if (allStationNodes.has(node)) return false;
        if (nodeDict[node].length === 1) return true;

        const sectorAngle = 110;
        const angles = nodeDict[node].map((item) => item.angle).sort((a, b) => a - b);
        const extendedAngles = [...angles, ...angles.map(angle => angle + 360)];
        const n = angles.length;

        for (let i = 0; i < n; i++) {
            if (extendedAngles[i + n - 1]! - extendedAngles[i]! <= sectorAngle) {
                return true;
            }
        }
        return false;
    };

    for (const way of ways) {
        const { nodes, id } = way;
        if (nodes.length < 2) continue;
        const startNode = nodes[0]!;
        const endNode = nodes[nodes.length - 1]!;
        const secondNode = nodes[1]!;
        const beforeEndNode = nodes[nodes.length - 2]!;
        const startCoord = coordinates[startNode];
        const endCoord = coordinates[endNode];
        const secondCoord = coordinates[secondNode];
        const beforeEndCoord = coordinates[beforeEndNode];
        if (!startCoord || !endCoord || !secondCoord || !beforeEndCoord) continue;

        if (!nodeDict[startNode]) nodeDict[startNode] = [];
        if (!nodeDict[endNode]) nodeDict[endNode] = [];

        nodeDict[startNode]!.push({ wayId: id, angle: getAngle(startCoord, secondCoord) });
        nodeDict[endNode]!.push({ wayId: id, angle: getAngle(endCoord, beforeEndCoord) });
    }

    const deleteQueue: string[] = []; // bfs 删除一度点
    const initialDeletes = new Set<string>();
    for (const node in nodeDict) {
        if (shouldDelete(node)) {
            deleteQueue.push(node);
            initialDeletes.add(node);
        }
    }

    while (deleteQueue.length > 0) {
        const node = deleteQueue.shift();
        if (node === undefined) continue;

        if (!nodeDict[node]) continue;

        for (const { wayId } of [...nodeDict[node]]) {
            const way = wayDict.get(wayId);
            if (!way || way.del) continue;

            way.del = initialDeletes.has(node) ? 3 : 2;

            const firstNode = way.nodes[0];
            const lastNode = way.nodes[way.nodes.length - 1];
            if (firstNode === undefined || lastNode === undefined) continue;
            const nxtNode = firstNode == node ? lastNode : firstNode;
            if (nodeDict[nxtNode]) {
                nodeDict[nxtNode] = nodeDict[nxtNode].filter(e => e.wayId !== wayId);
                if (shouldDelete(nxtNode)) {
                    deleteQueue.push(nxtNode);
                }
            }
        }
        nodeDict[node] = [];
    }

    return {
        ...currentData,
        ways,
    };
}

/**
 * 函数：buildRouteGraph
 * 功能：
 * - 按固定节点规则合并度为 2 的边，生成用于路由和渲染的聚合边结构。
 * 副作用：
 * - 追加合并后图规模诊断，不写控制台。
 * 输入：
 * - currentData: RawRouteInput
 * - coordinates: CoordMap
 * - allStationNodes: Set<NodeId>
 * 输出：
 * - 返回值: RouteProcessData
 */
export function buildRouteGraph(
    currentData: RawRouteInput,
    coordinates: CoordMap,
    allStationNodes: Set<NodeId>,
    diagnostics: string[] = [],
): RouteProcessData { // 合并度为2的节点，输出的图用来计算列车经由，以及放大后的地图
    const ways: WorkingWay[] = currentData.ways.map((way) => ({
        ...way,
        nodes: [...way.nodes],
        tags: { ...(way.tags || {}) },
        len: way.len ?? 0,
    }));
    const wayDict = new Map<WayId, WorkingWay>(ways.map((way) => [way.id, way]));
    const nodeDict: Record<string, WayId[]> = {};
    const edges: MergeEdge[] = [];

    for (const way of ways) {
        const { nodes, id } = way;
        if (nodes.length < 2) continue;
        const startNode = nodes[0]!;
        const endNode = nodes[nodes.length - 1]!;
        edges.push([id, startNode, endNode]);

        if (!nodeDict[startNode]) nodeDict[startNode] = [];
        if (!nodeDict[endNode]) nodeDict[endNode] = [];
        nodeDict[startNode]!.push(id);
        nodeDict[endNode]!.push(id);
    }

    /**
     * 函数：rewriteShortStationStubWays
     * 功能：
     * - 在合并度为 2 的节点前，识别“车站节点 -> 短接入边 -> 2 度非车站节点”的场景。
     * - 当短接入边长度小于 500 米，且 2 度点另一侧边的名称不同，用对侧边的整套 `tags` 覆盖短接入边。
     * - 这样后续固定点判定与边合并会把短接入边视为主线信息的一部分。
     * 副作用：
     * - 就地修改 `ways/wayDict` 中命中边的 `tags`。
     * - 追加改写数量诊断，不写控制台。
     * 输入：
     * - ways: WayNodeIdRecord[]
     * - wayDict: Map<string | number, WayNodeIdRecord>
     * - nodeDict: Record<string, Array<string | number>>
     * - allStationNodes: Set<NodeId>
     * 输出：
     * - 返回值: void
     */
    function rewriteShortStationStubWays(
        ways: WorkingWay[],
        wayDict: Map<WayId, WorkingWay>,
        nodeDict: Record<string, WayId[]>,
        allStationNodes: Set<NodeId>
    ): void {
        const maxStubLengthKm = 0.5;
        let rewriteCnt = 0;

        for (const way of ways) {
            const nodes = way.nodes;
            if (nodes.length < 2 || (way.len ?? Infinity) >= maxStubLengthKm) continue;
            const startNode = nodes[0]!;
            const endNode = nodes[nodes.length - 1]!;

            const startIsStation = allStationNodes.has(startNode);
            const endIsStation = allStationNodes.has(endNode);
            if (startIsStation === endIsStation) continue;

            const deg2Node = startIsStation ? endNode : startNode;
            if (allStationNodes.has(deg2Node)) continue;

            const incidentWayIds = nodeDict[deg2Node] || [];
            if (incidentWayIds.length !== 2) continue;

            const oppositeWayId = incidentWayIds.find((id) => id !== way.id);
            if (oppositeWayId === undefined) continue;

            const oppositeWay = wayDict.get(oppositeWayId);
            if (!oppositeWay) continue;

            const currentName = way.tags?.name || '';
            const oppositeName = oppositeWay.tags?.name || '';
            if (currentName === oppositeName) continue;

            way.tags = { ...(oppositeWay.tags || {}) };
            rewriteCnt++;
        }

        if (rewriteCnt > 0) {
            diagnostics.push(`Rewrote ${rewriteCnt} short station stub ways before degree-2 merge`);
        }
    }

    rewriteShortStationStubWays(ways, wayDict, nodeDict, allStationNodes);

    for (const way of ways) {
        const nodes = way.nodes;
        if (nodes.length < 2) continue;
        const startNode = nodes[0]!;
        const endNode = nodes[nodes.length - 1]!;
        if (nodeDict[startNode]?.length === 2 && nodeDict[endNode]?.length === 2) {
            const neighbors = [...nodeDict[startNode]!, ...nodeDict[endNode]!].filter(id => id !== way.id);
            const leftNeighbor = neighbors[0];
            const rightNeighbor = neighbors[1];
            const leftWay = leftNeighbor === undefined ? undefined : wayDict.get(leftNeighbor);
            const rightWay = rightNeighbor === undefined ? undefined : wayDict.get(rightNeighbor);
            if (neighbors.length === 2 && leftWay && rightWay && leftWay.tags?.name === rightWay.tags?.name) {
                way.tags.name = leftWay.tags.name;
            }
        }
    }

    const fixNodes = new Set<NodeId>();

    for (const node in nodeDict) {
        let isFixed = true;
        const ways = nodeDict[node];
        if (ways && !allStationNodes.has(node) && ways.length === 2) {
            const way1 = wayDict.get(ways[0]!);
            const way2 = wayDict.get(ways[1]!);
            if (way1 && way2 &&
                (way1.tags.name || '') === (way2.tags.name || '') &&
                (way1.tags.service || '') === (way2.tags.service || '') &&
                (way1.tags.usage || '') === (way2.tags.usage || '') &&
                (way1.tags.electrified ? 1 : 0) === (way2.tags.electrified ? 1 : 0)
            ) {
                isFixed = false;
            }
        }
        if (isFixed) {
            fixNodes.add(node);
        }
    }

    const cc: MergedPathEntry[][] = mergeDeg2Nodes(edges, fixNodes, (path) => {
        // 原来由限速变化隔开的闭环仍需保留几何，供地图分色。
        const firstSpeed = wayDict.get(path[0]![0])?.tags.maxspeed || '';
        return path.some(([wayId]) => (wayDict.get(wayId)?.tags.maxspeed || '') !== firstSpeed);
    });
    const newWays: WayMergedRecord[] = [];

    cc.forEach((mergedLine, index) => {
        const waysOutput: WaySegment[] = [];
        const segmentMaxspeeds: NonNullable<WayMergedRecord['segmentMaxspeeds']> = [];
        const segmentLengths: number[] = [];
        const osmWayIds: number[] = [];
        let totalLength = 0;
        let maxDel = 0;
        const endpos: Array<[NodeId, number]> = [];
        let globalTags: WayTagMap = {};

        for (let i=0; i<mergedLine.length; i++) {
            const [wayId, rev] = mergedLine[i]!;
            const way = wayDict.get(wayId);
            if (!way) continue;
            const tags = way.tags;
            maxDel = Math.max(maxDel, way.del || 0);
            const orderedNodeIds = rev ? [...way.nodes].reverse() : [...way.nodes];
            if (orderedNodeIds.length < 2) continue;
            const firstNode = orderedNodeIds[0]!;
            const secondNode = orderedNodeIds[1]!;
            const lastNode = orderedNodeIds[orderedNodeIds.length - 1]!;
            const beforeLastNode = orderedNodeIds[orderedNodeIds.length - 2]!;
            const firstCoord = coordinates[firstNode];
            const secondCoord = coordinates[secondNode];
            const lastCoord = coordinates[lastNode];
            const beforeLastCoord = coordinates[beforeLastNode];
            if (!firstCoord || !secondCoord || !lastCoord || !beforeLastCoord) continue;

            if (i === 0) {
                endpos[0] = [firstNode, getAngle(firstCoord, secondCoord)];
                globalTags = { ...way.tags };
            }
            if (i === mergedLine.length - 1) {
                endpos[1] = [
                    lastNode,
                    getAngle(lastCoord, beforeLastCoord),
                ];
            }
            const orderedCoords = orderedNodeIds
                .map((id: string) => coordinates[id])
                .filter((coord): coord is Coord2D => Boolean(coord));
            if (orderedCoords.length < 2) continue;
            const simplifiedNodes = ramerDouglasPeucker(
                orderedCoords.map((coord): Coord2D => [coord[0], coord[1]]),
                0.5
            ).map((node): Coord2D => [node[0], node[1]]);

            waysOutput.push({
                nodes: simplifiedNodes,
                tag: (tags.bridge && tags.bridge !== 'no') || tags['bridge:name'] ? 'B' : (tags.tunnel && tags.tunnel !== 'no') || tags['tunnel:name'] ? 'T' : 'N' // 桥梁/隧道/普通
            });
            const speed = tags.maxspeed;
            segmentMaxspeeds.push(typeof speed === 'string' || typeof speed === 'number' ? speed : null);
            segmentLengths.push(way.len);
            osmWayIds.push(extractOsmWayId(wayId));

            totalLength += way.len;
        }

        delete globalTags.bridge;
        delete globalTags['bridge:name'];
        delete globalTags.tunnel;
        delete globalTags['tunnel:name'];

        const hasMixedSpeeds = segmentMaxspeeds.some(speed => speed !== segmentMaxspeeds[0]);
        if (hasMixedSpeeds) {
            // 边级标签保留最高限速，寻路与地图可读取各片段的限速。
            delete globalTags.maxspeed;
            let highestSpeed = 0;
            for (const speed of segmentMaxspeeds) {
                const value = Number(speed);
                if (speed !== null && Number.isFinite(value) && value > highestSpeed) {
                    highestSpeed = value;
                    globalTags.maxspeed = speed;
                }
            }
        }

        const newWay: WayMergedRecord = {
            id: index,
            tags: globalTags,
            endpos: endpos,
            len: totalLength,
            ways: waysOutput,
            ...(hasMixedSpeeds ? { segmentMaxspeeds, segmentLengths } : {}),
            osmWayIds,
        };
        if (maxDel) newWay.del = maxDel;
        newWays.push(newWay);
    });

    const numNodes = new Set(newWays.flatMap((way) => (
        way.endpos.length >= 2 ? [way.endpos[0]![0], way.endpos[1]![0]] : []
    ))).size;
    diagnostics.push(`Merged 2-deg nodes, there are ${numNodes} nodes and ${newWays.length} edges`);
    return {
        ...currentData,
        ways: newWays,
    };
}

/**
 * 函数：matchNeighborWays
 * 功能：
 * - 按线路名称分组，基于 100 米网格统计重叠长度，建立可多邻边的邻接关系，并聚合推断单向方向标记。
 * 副作用：
 * - 无（返回写入 `neighbour` 与 `oneway` 的新数据对象，不直接修改入参 `currentData`）。
 * 输入：
 * - currentData: RouteProcessData
 * 输出：
 * - 返回值: RouteProcessData
 */
export function matchNeighborWays(currentData: RouteProcessData, diagnostics: string[] = []): RouteProcessData { // 匹配长距离重叠的邻边
    const neighborGridSize = 100;
    const minNeighborLength = 3000;
    const overlapRatioThreshold = 0.7;
    const ways: WayMergedRecord[] = currentData.ways.map((way): WayMergedRecord => ({
        ...way,
        neighbour: [],
        oneway: 0,
    }));
    const waysById = new Map<string, WayMergedRecord>(ways.map((way) => [String(way.id), way]));
    const neighborSets = new Map<string, Set<WayId>>();
    /**
     * 函数：distSq
     * 输入：
     * - a: GridCoordinate
     * - b: GridCoordinate
     * 输出：
     * - 返回值: number
     */
    const distSq = (a: Coord2D, b: Coord2D): number => {
        const dx = a[0] - b[0];
        const dy = a[1] - b[1];
        return dx * dx + dy * dy;
    };
    const gridHelper = new Grid(neighborGridSize);
    /**
     * 函数：getPolyline
     * 输入：
     * - wayId: string
     * 输出：
     * - 返回值: GridCoordinate[] | null
     */
    const getPolyline = (wayId: string): Coord2D[] | null => {
        const mway = waysById.get(wayId);
        if (!mway || !mway.ways) return null;
        const points: Coord2D[] = [];
        for (const segment of mway.ways) {
            if (!isCoordList(segment?.nodes)) continue;
            for (const node of segment.nodes) {
                if (points.length) {
                    const prev = points[points.length - 1]!;
                    if (prev[0] === node[0] && prev[1] === node[1]) continue;
                }
                points.push([node[0], node[1]]);
            }
        }
        return points;
    };
    /**
     * 函数：shouldReverseToMatchStart
     * 输入：
     * - basePoints: GridCoordinate[] | null
     * - candidatePoints: GridCoordinate[] | null
     * 输出：
     * - 返回值: boolean
     */
    const shouldReverseToMatchStart = (basePoints: Coord2D[] | null, candidatePoints: Coord2D[] | null): boolean => {
        if (!basePoints || !candidatePoints || basePoints.length < 2 || candidatePoints.length < 2) {
            return false;
        }
        const baseStart = basePoints[0]!;
        const baseEnd = basePoints[basePoints.length - 1]!;
        const candidateStart = candidatePoints[0]!;
        const candidateEnd = candidatePoints[candidatePoints.length - 1]!;
        const directScore = distSq(baseStart, candidateStart) + distSq(baseEnd, candidateEnd);
        const reverseScore = distSq(baseStart, candidateEnd) + distSq(baseEnd, candidateStart);
        if (directScore !== reverseScore) {
            return reverseScore < directScore;
        }
        return distSq(baseStart, candidateEnd) < distSq(baseStart, candidateStart);
    };
    /**
     * 函数：addNeighborPair
     * 输入：
     * - leftId: string
     * - rightId: string
     * 输出：
     * - 返回值: void
     */
    const addNeighborPair = (leftId: string, rightId: string): void => {
        if (leftId === rightId) return;
        const leftWay = waysById.get(leftId);
        const rightWay = waysById.get(rightId);
        if (!leftWay || !rightWay) return;
        if (!neighborSets.has(leftId)) neighborSets.set(leftId, new Set());
        if (!neighborSets.has(rightId)) neighborSets.set(rightId, new Set());
        neighborSets.get(leftId)!.add(rightWay.id);
        neighborSets.get(rightId)!.add(leftWay.id);
    };

    const waysByName = new Map<string, WayMergedRecord[]>();
    // 先按线路名分组；邻边识别只在同名线路内部进行，避免把平行但不同线别的区间混在一起。
    for (const way of ways) {
        const name = way.tags?.name;
        if (typeof name !== 'string' || isUnnamedRailway(way.tags)) continue;
        if (!waysByName.has(name)) waysByName.set(name, []);
        waysByName.get(name)!.push(way);
    }

    for (const groupWays of waysByName.values()) {
        if (groupWays.length < 2) continue;

        // 每次只保留一个同名线路组的网格索引，避免把全国所有折线和网格键同时缓存到堆中。
        const groupGridKeys = new Map<string, string[]>();
        const cellWayIds = new Map<string, string[]>();
        for (const way of groupWays) {
            const wayId = String(way.id);
            const polyline = getPolyline(wayId);
            if (!polyline || polyline.length < 2) continue;
            const gridKeys = gridHelper.getPolylineGridKeys(polyline);
            groupGridKeys.set(wayId, gridKeys);
            for (const key of gridKeys) {
                if (!cellWayIds.has(key)) cellWayIds.set(key, []);
                cellWayIds.get(key)!.push(wayId);
            }
        }

        for (const way of groupWays) {
            const wayId = String(way.id);
            const gridKeys = groupGridKeys.get(wayId) || [];
            const totalBlockCount = gridKeys.length;
            // 只对足够长的线做邻边识别，避免站场或短支线因局部贴近而被误判成并行主线。
            if ((way.len || 0) * 1000 <= minNeighborLength || totalBlockCount === 0) continue;

            const overlapBlockCounts = new Map();
            for (const key of gridKeys) {
                const candidateIds = cellWayIds.get(key) || [];
                for (const candidateId of candidateIds) {
                    if (candidateId === wayId) continue;
                    // 用“共同经过多少个网格”近似重叠长度。
                    overlapBlockCounts.set(candidateId, (overlapBlockCounts.get(candidateId) || 0) + 1);
                }
            }

            for (const [candidateId, overlapBlockCount] of overlapBlockCounts.entries()) {
                // 重叠比例高于阈值时，视为长距离平行/重叠的邻边。
                // 这里的 neighbour 不是端点连通关系，而是同名线路中的“并行对应边”。
                if (overlapBlockCount / totalBlockCount > overlapRatioThreshold) {
                    addNeighborPair(wayId, candidateId);
                }
            }
        }
    }

    for (const way of ways) {
        const set = neighborSets.get(String(way.id));
        way.neighbour = set ? Array.from(set) : [];
    }

    const isolatedOnewayIds = new Set<string>();
    // 全局孤立判断只需要每个网格中的线路数量，不需要保存 lineId 或完整折线。
    const isolatedCellWayCounts = new Map<string, number>();
    for (const way of ways) {
        const polyline = getPolyline(String(way.id));
        if (!polyline || polyline.length < 2) continue;
        const gridKeys = gridHelper.getPolylineGridKeys(polyline);
        for (const key of gridKeys) {
            isolatedCellWayCounts.set(key, (isolatedCellWayCounts.get(key) || 0) + 1);
        }
    }
    for (const way of ways) {
        const wayId = String(way.id);
        const polyline = getPolyline(wayId);
        if (!polyline || polyline.length < 2) continue;
        const gridKeys = gridHelper.getPolylineGridKeys(polyline);
        if (gridKeys.length === 0) continue;

        let selfOnlyBlockCount = 0;
        for (const key of gridKeys) {
            if (isolatedCellWayCounts.get(key) === 1) {
                selfOnlyBlockCount++;
            }
        }
        // 若大部分网格都只有自己，说明附近没有稳定的并行参照线，后续记作特殊单向值 2。
        if (selfOnlyBlockCount / gridKeys.length > overlapRatioThreshold) {
            isolatedOnewayIds.add(wayId);
        }
    }

    const onewayVotes = new Map<string, number[]>();
    /**
     * 函数：pushOnewayVote
     * 输入：
     * - wayId: string
     * - value: number
     * 输出：
     * - 返回值: void
     */
    const pushOnewayVote = (wayId: string, value: number): void => {
        if (!onewayVotes.has(wayId)) onewayVotes.set(wayId, []);
        onewayVotes.get(wayId)!.push(value);
    };
    const leftAreaDiffEpsilon = 1e-6;
    // 左侧面积只对确有并行邻边的少数线路按需缓存。
    const directionPolylineCache = new Map<string, Coord2D[]>();
    const directionLeftAreaMapCache = new Map<string, Map<string, number>>();
    const getDirectionPolyline = (wayId: string): Coord2D[] | null => {
        const cached = directionPolylineCache.get(wayId);
        if (cached) return cached;
        const points = getPolyline(wayId);
        if (!points || points.length < 2) return null;
        directionPolylineCache.set(wayId, points);
        return points;
    };
    const getDirectionLeftAreaMap = (wayId: string, reverse = false): Map<string, number> => {
        const cacheKey = `${wayId}|${reverse ? 'reverse' : 'forward'}`;
        const cached = directionLeftAreaMapCache.get(cacheKey);
        if (cached) return cached;
        const points = getDirectionPolyline(wayId);
        if (!points) return new Map();
        const orientedPoints = reverse ? points.slice().reverse() : points;
        const areaMap = new Map(
            gridHelper.getPolylineGridKeys(orientedPoints, { withLeftArea: true })
                .map(({ key, leftArea }) => [key, leftArea])
        );
        directionLeftAreaMapCache.set(cacheKey, areaMap);
        return areaMap;
    };

    for (const way of ways) {
        const wayId = String(way.id);
        const neighbors = Array.isArray(way.neighbour) ? way.neighbour : [];
        if (neighbors.length === 0) continue;
        const currentPoints = getDirectionPolyline(wayId);
        const currentAreaMap = getDirectionLeftAreaMap(wayId, false);
        if (!currentPoints || currentPoints.length < 2 || currentAreaMap.size === 0) continue;

        for (const neighborRawId of neighbors) {
            const neighborId = String(neighborRawId);
            const neighborPoints = getDirectionPolyline(neighborId);
            if (!neighborPoints || neighborPoints.length < 2) {
                pushOnewayVote(wayId, 0);
                continue;
            }
            const reverseNeighbor = shouldReverseToMatchStart(currentPoints, neighborPoints);
            const neighborAreaMap = getDirectionLeftAreaMap(neighborId, reverseNeighbor);
            if (neighborAreaMap.size === 0) {
                pushOnewayVote(wayId, 0);
                continue;
            }

            let currentLeftAreaSum = 0;
            let neighborLeftAreaSum = 0;
            let sharedGridCount = 0;
            for (const [key, leftArea] of currentAreaMap.entries()) {
                const neighborLeftArea = neighborAreaMap.get(key);
                if (neighborLeftArea === undefined) continue;
                sharedGridCount++;
                currentLeftAreaSum += leftArea;
                neighborLeftAreaSum += neighborLeftArea;
            }
            if (sharedGridCount === 0) {
                pushOnewayVote(wayId, 0);
                continue;
            }

            // 将邻边按起点距离对齐到当前边方向后，左侧面积更小的一侧位于整体道路左边。
            // 目标是统一为左侧行驶，因此左侧那条边保持当前方向，右侧那条边反向。
            const diff = currentLeftAreaSum - neighborLeftAreaSum;
            let vote: number;
            if (Math.abs(diff) <= leftAreaDiffEpsilon) {
                vote = 0;
            } else if (diff < 0) {
                vote = 1;
            } else {
                vote = -1;
            }
            pushOnewayVote(wayId, vote);
        }
    }

    for (const way of ways) {
        const votes = onewayVotes.get(String(way.id)) || [];
        const hasForward = votes.includes(1);
        const hasBackward = votes.includes(-1);
        if (hasForward && hasBackward) {
            way.oneway = 0;
        } else if (hasForward) {
            way.oneway = 1;
        } else if (hasBackward) {
            way.oneway = -1;
        } else {
            way.oneway = 0;
        }
        if (isolatedOnewayIds.has(String(way.id))) {
            way.oneway = 2;
        }
    }

    const onewayCounts: Record<string, number> = {
        '-1': 0,
        '0': 0,
        '1': 0,
        '2': 0,
    };
    for (const way of ways) {
        const key = String(way.oneway);
        if (key in onewayCounts) {
            onewayCounts[key] = (onewayCounts[key] || 0) + 1;
        }
    }
    diagnostics.push(`Oneway counts: -1=${onewayCounts['-1']} +1=${onewayCounts['1']} 0=${onewayCounts['0']} 2=${onewayCounts['2']}`);

    return {
        ...currentData,
        ways,
    };
}

/**
 * 函数：encodeSegmentNodesWithDelta
 * 输入：
 * - nodes: GridCoordinate[]
 * - lastNode: GridCoordinate
 * 输出：
 * - 返回值: DeltaEncodeResult
 */
function encodeSegmentNodesWithDelta(nodes: Coord2D[], lastNode: Coord2D): DeltaEncodeResult {
    let nextLastNode: Coord2D = [...lastNode];
    const encodedNodes: number[] = [];
    nodes.forEach((node) => {
        const currentNode: Coord2D = [node[0], node[1]];
        const deltaX10 = Math.round((node[0] - nextLastNode[0]) * 10);
        const deltaY10 = Math.round((node[1] - nextLastNode[1]) * 10);
        encodedNodes.push(deltaX10, deltaY10);
        nextLastNode = currentNode;
    });
    return {
        encodedNodes,
        lastNode: nextLastNode,
    };
}

/**
 * 函数：encodeWaySegmentsWithDelta
 * 输入：
 * - segments: Array<{ nodes?: GridCoordinate[], [k: string]: unknown }>
 * 输出：
 * - 返回值: Array<{ nodes?: number[], [k: string]: unknown }>
 */
function encodeWaySegmentsWithDelta(segments: WaySegment[]): WaySegment[] {
    let lastNode: Coord2D = [0, 0];
    return segments.map((segment) => {
        if (!segment?.nodes) {
            return segment;
        }
        if (!isCoordList(segment.nodes)) {
            return segment;
        }
        const encoded = encodeSegmentNodesWithDelta(segment.nodes, lastNode);
        lastNode = encoded.lastNode;
        return {
            ...segment,
            nodes: encoded.encodedNodes,
        };
    });
}

/**
 * 函数：encodeWaysWithDelta
 * 输入：
 * - ways: WayMergedRecord[]
 * 输出：
 * - 返回值: WayMergedRecord[]
 */
function encodeWaysWithDelta(ways: WayMergedRecord[]): WayMergedRecord[] {
    return ways.map((way) => {
        if (!way.ways) {
            return way;
        }
        return {
            ...way,
            ways: encodeWaySegmentsWithDelta(way.ways),
        };
    });
}

/**
 * 功能：把单个车站建筑闭合轮廓编码为 0.1 米单位的扁平差分数组。
 * 输入：Web Mercator 绝对坐标轮廓。
 * 输出：编码后的数字数组；没有有效绝对坐标轮廓时返回 `undefined`。
 * 副作用：无。
 */
export function encodeStationBuildingOutlineWithDelta(
    outline: StationRecord['buildingOutline']
): number[] | undefined {
    if (!outline || !isCoordList(outline) || outline.length < 4) return undefined;
    const first = outline[0]!;
    const last = outline[outline.length - 1]!;
    if (first[0] !== last[0] || first[1] !== last[1]) return undefined;
    return encodeSegmentNodesWithDelta(outline, [0, 0]).encodedNodes;
}

/**
 * 功能：差分编码一组独立闭合环，并丢弃无效环。
 * 输入：站房轮廓列表。
 * 输出：至少含一个有效环时返回编码列表，否则返回 undefined。
 * 副作用：无。
 */
export function encodeStationOutlineRingsWithDelta(
    outlines: StationRecord['trainStationBuildingOutlines']
): number[][] | undefined {
    if (!outlines) return undefined;
    const encoded = outlines
        .map(encodeStationBuildingOutlineWithDelta)
        .filter((outline): outline is number[] => outline !== undefined);
    return encoded.length > 0 ? encoded : undefined;
}

/**
 * 功能：把开放或闭合的站台轮廓编码为 0.1 米扁平差分坐标。
 * 输入：绝对坐标轮廓列表。
 * 输出：有效轮廓编码；没有有效的至少两点折线时返回 undefined。
 * 副作用：无；每条轮廓分别从原点开始编码。
 */
export function encodePlatformOutlinesWithDelta(outlines: StationRecord['platformOutlines']): number[][] | undefined {
    const encoded = (outlines || [])
        .filter((outline): outline is Coord2D[] => isCoordList(outline) && outline.length >= 2)
        .map((outline) => encodeSegmentNodesWithDelta(outline, [0, 0]).encodedNodes);
    return encoded.length > 0 ? encoded : undefined;
}

/**
 * 功能：差分编码 multipolygon 列表，并保留每个 polygon 的外环/内环分组。
 * 输入：relation 多边形列表。
 * 输出：至少含一个有效外环时返回编码结果，否则返回 undefined。
 * 副作用：无。
 */
export function encodeStationRelationOutlinesWithDelta(
    polygons: StationRecord['relationOutlines']
): number[][][] | undefined {
    if (!polygons) return undefined;
    const encoded = polygons.flatMap((polygon) => {
        const outerRing = encodeStationBuildingOutlineWithDelta(polygon[0]);
        if (!outerRing) return [];
        const innerRings = polygon
            .slice(1)
            .map(encodeStationBuildingOutlineWithDelta)
            .filter((ring): ring is number[] => ring !== undefined);
        return [[outerRing, ...innerRings]];
    });
    return encoded.length > 0 ? encoded : undefined;
}

/**
 * 功能：差分编码全部车站的可选建筑轮廓。
 * 输入：以 OSM 站点键索引的车站集合。
 * 输出：轮廓已编码的新车站集合。
 * 副作用：无。
 */
function encodeStationBuildingOutlinesWithDelta(stations: StationMap): StationMap {
    return Object.fromEntries(
        Object.entries(stations).map(([stationId, station]) => {
            const buildingOutline = encodeStationBuildingOutlineWithDelta(station.buildingOutline);
            const trainStationBuildingOutlines = encodeStationOutlineRingsWithDelta(
                station.trainStationBuildingOutlines
            );
            const relationOutlines = encodeStationRelationOutlinesWithDelta(station.relationOutlines);
            const trainStationBuildingRelationOutlines = encodeStationRelationOutlinesWithDelta(
                station.trainStationBuildingRelationOutlines
            );
            const platformOutlines = encodePlatformOutlinesWithDelta(station.platformOutlines);
            return [stationId, {
                ...station,
                ...(buildingOutline ? { buildingOutline } : {}),
                ...(trainStationBuildingOutlines ? { trainStationBuildingOutlines } : {}),
                ...(relationOutlines ? { relationOutlines } : {}),
                ...(trainStationBuildingRelationOutlines ? { trainStationBuildingRelationOutlines } : {}),
                ...(platformOutlines ? { platformOutlines } : {}),
            }];
        })
    );
}

/**
 * 函数：encodeDeltaCoords
 * 功能：
 * - 将 `way.ways[].nodes` 和车站建筑轮廓从绝对坐标改为差分坐标，并乘以 10 后扁平到一维数组。
 * 副作用：
 * - 无（返回差分编码后的新数据对象，不直接修改入参 `currentData`）。
 * 输入：
 * - currentData: RouteProcessData
 * 输出：
 * - 返回值: RouteProcessData
 */
function encodeDeltaCoords(currentData: RouteProcessData): RouteProcessData { // 差分坐标减小文件大小
    return {
        ...currentData,
        ways: encodeWaysWithDelta(currentData.ways),
        stations: encodeStationBuildingOutlinesWithDelta(currentData.stations),
    };
}

/**
 * 函数：buildEndpointIndexMap
 * 输入：
 * - ways: WayMergedRecord[]
 * 输出：
 * - 返回值: NodeIndexMap
 */
function buildEndpointIndexMap(ways: WayMergedRecord[]): NodeIndexMap {
    const idToIndex: NodeIndexMap = new Map();
    for (const way of ways) {
        const startEndpos = way.endpos[0];
        const endEndpos = way.endpos[1];
        if (!startEndpos || !endEndpos) continue;
        idToIndex.set(startEndpos[0], 0);
        idToIndex.set(endEndpos[0], 0);
    }

    let newIndex = 1;
    for (const key of idToIndex.keys()) {
        idToIndex.set(key, newIndex++);
    }
    return idToIndex;
}

/**
 * 函数：relabelStationsWithNodeIndex
 * 输入：
 * - stations: StationMap
 * - idToIndex: NodeIndexMap
 * 输出：
 * - 返回值: RelabeledStationsResult
 */
function relabelStationsWithNodeIndex(stations: StationMap, idToIndex: NodeIndexMap): RelabeledStationsResult {
    const stationsWithNodes: StationMap = {};
    const stationsWithoutNodes: StationMap = {};
    const stationPosById = new Map<string, Coord2D>();

    for (const [stationId, station] of Object.entries(stations)) {
        if (!station.nodes) {
            stationsWithoutNodes[stationId] = station;
            continue;
        }

        const mappedNodes = station.nodes
            .map((nodeId) => idToIndex.get(nodeId))
            .filter((nodeId) => nodeId !== undefined);

        if (mappedNodes.length === 0) {
            const { nodes: _unusedNodes, ...stationWithoutNodes } = station;
            stationsWithoutNodes[stationId] = stationWithoutNodes;
            continue;
        }

        if (stationsWithNodes[station.id]) {
            throw new Error(`客运站点 ID 重复: ${station.id}`);
        }
        stationsWithNodes[station.id] = {
            ...station,
            nodes: mappedNodes,
        };
        stationPosById.set(station.id, station.pos);
    }

    return {
        stationsWithNodes,
        stationsWithoutNodes,
        stationPosById,
    };
}

/**
 * 函数：buildNonPassengerRailwayPoints
 * 输入：
 * - stationsWithoutNodes: StationMap
 * - stationPosById: Map<string, GridCoordinate>
 * 输出：
 * - 返回值: 不含站区、站房或站台几何的 StationMap
 * 副作用：无，不修改输入记录；无对应客运站或相距超过 500m 的点保留。
 */
export function buildNonPassengerRailwayPoints(stationsWithoutNodes: StationMap, stationPosById: Map<string, Coord2D>): StationMap {
    return Object.fromEntries(
        Object.entries(stationsWithoutNodes).filter(([, station]) => {
            if (!stationPosById.has(station.id)) return true;
            const pos = stationPosById.get(station.id);
            if (!pos) return true;
            const dist = Math.hypot(pos[0] - station.pos[0], pos[1] - station.pos[1]);
            return dist > 500;
        }).map(([sourceId, station]) => {
            const id = `OSM:${sourceId}`;
            return [id, { ...withoutStationOutlines(station), id }];
        })
    );
}

/**
 * 函数：relabelWayEndpos
 * 输入：
 * - ways: WayMergedRecord[]
 * - idToIndex: NodeIndexMap
 * 输出：
 * - 返回值: WayMergedRecord[]
 */
function relabelWayEndpos(ways: WayMergedRecord[], idToIndex: NodeIndexMap): WayMergedRecord[] {
    return ways.map((way) => {
        const startEndpos = way.endpos[0];
        const endEndpos = way.endpos[1];
        if (!startEndpos || !endEndpos) return way;
        return {
            ...way,
            endpos: [
                [idToIndex.get(startEndpos[0]) ?? startEndpos[0], startEndpos[1]],
                [idToIndex.get(endEndpos[0]) ?? endEndpos[0], endEndpos[1]],
            ],
        };
    });
}

/**
 * 函数：relabelDataEndpos
 * 输入：
 * - currentData: RouteProcessData
 * 输出：
 * - 返回值: RouteProcessData
 */
function relabelDataEndpos(currentData: RouteProcessData): RouteProcessData {
    const idToIndex = buildEndpointIndexMap(currentData.ways);
    const {
        stationsWithNodes,
        stationsWithoutNodes,
        stationPosById,
    } = relabelStationsWithNodeIndex(currentData.stations, idToIndex);

    const { nodes: _unusedNodes, ...rest } = currentData;
    return {
        ...rest,
        ways: relabelWayEndpos(currentData.ways, idToIndex),
        stations: stationsWithNodes,
        nonPassengerRailwayPoints: buildNonPassengerRailwayPoints(stationsWithoutNodes, stationPosById),
    };
}

/**
 * 函数：relabelEndpos
 * 功能：
 * - 将端点节点 ID 重新映射为紧凑序号，并同步重写站点节点索引与 `nonPassengerRailwayPoints`。
 * 副作用：
 * - 无（返回重标号后的新数据对象，不直接修改入参 `currentData`）。
 * 输入：
 * - currentData: RouteProcessData
 * 输出：
 * - 返回值: RouteProcessData
 */
function relabelEndpos(currentData: RouteProcessData): RouteProcessData {
    return relabelDataEndpos(currentData);
}

/**
 * 功能：完成路由图合并、邻边匹配、坐标编码和端点标注。
 * 输入：已校验的原始站点图；输出：阶段 4 数据与本次诊断。
 * 副作用：不修改输入，不读写文件或控制台；计算异常直接传播。
 */
export function buildDataProcess4Output(inputData: RawRouteInput): { data: RouteProcessData; diagnostics: string[] } {
    const diagnostics = [`${inputData.nodes.length} nodes`, `${inputData.ways.length} ways`];
    const coordinates = Object.fromEntries(inputData.nodes);
    const allStationNodes = new Set<NodeId>(Object.values(inputData.stations).flatMap((s) => s.nodes || []));
    const retainedData = deleteUnusedWays(inputData, coordinates, allStationNodes);
    const graph = buildRouteGraph(retainedData, coordinates, allStationNodes, diagnostics);
    // 后续产物移除原始 nodes，计算上下文在本次调用完成后释放。
    const { nodes: _unusedNodes, ...dataWithoutSourceNodes } = graph;
    let data = matchNeighborWays(dataWithoutSourceNodes, diagnostics);
    data = encodeDeltaCoords(data);
    data = relabelEndpos(data);
    return { data, diagnostics };
}

/** 功能：读取本项目输入、打印诊断并写结果；文件系统和输入格式异常直接传播。 */
function runDataProcess3(projectName: string): void {
    console.log('\n\n>>> data-process-3.ts');
    const inputData = readRawRouteInput(`${PROJECTS_DIRECTORY}/${projectName}/data-process-3.json`);
    const { data, diagnostics } = buildDataProcess4Output(inputData);
    diagnostics.forEach((message) => console.log(message));
    writeJSON(`${PROJECTS_DIRECTORY}/${projectName}/data-process-4.json`, data);
}

function isMainModule(): boolean {
    if (!process.argv[1]) return false;
    return import.meta.url === pathToFileURL(process.argv[1]).href;
}

if (isMainModule()) {
    runDataProcess3(parseProjectName());
}
