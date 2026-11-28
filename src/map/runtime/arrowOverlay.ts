import type { ArrowGroup } from '../ports.ts';
import Feature from 'ol/Feature.js';
import Point from 'ol/geom/Point.js';
import type { Coord2D } from '../../../core/index.ts';
import type OLMap from 'ol/Map.js';
import type { MapStyleFactory } from '../styles/styleFactory.ts';

type ArrowMarkPoint = [number, number, number];

export interface ArrowOverlayRuntime {
  ArrowLineGroups: ArrowGroup[];
  ArrowFeatures?: Feature[];
  highlightLayer?: { getSource: () => { removeFeature: (feature: Feature) => void, addFeature: (feature: Feature) => void } | null };
  olmap: OLMap;
  CF: MapStyleFactory;
}

/**
 * 功能：按目标像素间距计算折线上的箭头落点。
 * 副作用：无。
 * @param {import('../../../core/index.ts').Coord2D[]} nodes
 * @param {number} resolution
 * @returns {Array<[number, number, number]>}
 */
export function buildArrowMarkPoints(nodes: Coord2D[], resolution: number): ArrowMarkPoint[] {
  if (!Array.isArray(nodes) || nodes.length < 2) return [];
  if (!Number.isFinite(resolution) || resolution <= 0) return [];

  let totalDistance = 0;
  for (let i = 1; i < nodes.length; i++) {
    const previousNode = nodes[i - 1]!;
    const node = nodes[i]!;
    totalDistance += Math.hypot(
      node[0] - previousNode[0],
      node[1] - previousNode[1],
    );
  }
  if (totalDistance <= 0) return [];

  const targetSpacing = 30 * resolution;
  const markCnt = Math.max(1, Math.floor(totalDistance / targetSpacing));
  const targetDistances = Array.from(
    { length: markCnt },
    (_, index) => ((index + 1) * totalDistance) / (markCnt + 1),
  );

  const markPoints: ArrowMarkPoint[] = [];
  let currentDistance = 0;
  let targetIndex = 0;

  for (let i = 1; i < nodes.length; i++) {
    const previousNode = nodes[i - 1]!;
    const node = nodes[i]!;
    const dx = node[0] - previousNode[0];
    const dy = node[1] - previousNode[1];
    const segmentDistance = Math.hypot(dx, dy);

    if (segmentDistance <= 0) continue;

    while (
      targetIndex < targetDistances.length
      && currentDistance + segmentDistance >= targetDistances[targetIndex]!
    ) {
      const targetDistance = targetDistances[targetIndex]!;
      const distanceIntoSegment = targetDistance - currentDistance;
      const ratio = distanceIntoSegment / segmentDistance;
      const x = previousNode[0] + dx * ratio;
      const y = previousNode[1] + dy * ratio;
      markPoints.push([x, y, Math.atan2(dx, dy)]);
      targetIndex += 1;
    }

    currentDistance += segmentDistance;
  }

  return markPoints;
}

/**
 * 功能：重绘当前高亮路径上的方向箭头。
 * 副作用：修改高亮图层 source。
 * @param {{
 *   ArrowLineGroups: import('../ports.ts').ArrowGroup[],
 *   ArrowFeatures: import('ol/Feature').default[],
 *   highlightLayer: import('ol/layer/Vector').default,
 *   olmap: import('ol/Map').default,
 *   CF: import('../styles/styleFactory.ts').MapStyleFactory,
 * }} mapRuntime
 * @returns {void}
 */
export function drawArrowOverlay(mapRuntime: ArrowOverlayRuntime): void {
  const arrowGroups = mapRuntime.ArrowLineGroups;
  if (!mapRuntime.highlightLayer) return;

  const arrowFeatures = mapRuntime.ArrowFeatures || [];
  arrowFeatures.forEach((arrowFeature) => {
    mapRuntime.highlightLayer?.getSource()?.removeFeature(arrowFeature);
  });
  mapRuntime.ArrowFeatures = [];
  if (arrowGroups.length === 0) return;

  const size = mapRuntime.olmap.getSize();
  if (!size) return;
  const extent = mapRuntime.olmap.getView().calculateExtent(size);
  const resolution = mapRuntime.olmap.getView().getResolution() ?? 1;

  arrowGroups.forEach((group) => {
    buildArrowMarkPoints(group.nodes, resolution).forEach(([x, y, angle]) => {
      const isVisible = extent[0]! <= x && x <= extent[2]! && extent[1]! <= y && y <= extent[3]!;
      if (!isVisible) return;

      const feature = new Feature({
        geometry: new Point([x, y]),
      });
      feature.setStyle(mapRuntime.CF.arrowStyle(angle));
      mapRuntime.highlightLayer?.getSource()?.addFeature(feature);
      mapRuntime.ArrowFeatures?.push(feature);
    });
  });
}
